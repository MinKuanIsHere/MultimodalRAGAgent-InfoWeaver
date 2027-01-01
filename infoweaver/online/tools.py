"""The five tools. The API, the MCP server and the built-in agent all call this class.

The event log is the only record of a run: the number of calls used and the units
delivered are read from it, so they survive a dropped connection.
"""
import asyncio
import base64
import re
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError

from ..core import Core
from ..core.llm import ModelError
from ..core.models import Asset, Locator, Model, Unit
from ..core.paths import inside
from . import pictures, ranking
from .interface import (ReadArgs, ReadResult, RejectedCitation, RelatedFile, SearchArgs, SearchHit, SearchResult,
                        StartArgs, StartResult, SubmitArgs, SubmitResult, ToolError, ViewArgs, ViewResult)

COUNTED = ("search", "read", "view")
MAX_SUBMITS = 5
POOL = 50  # Candidates taken from each ranking.
EMBED_TIMEOUT = 30  # seconds
READ_CHARS = 12_000  # The requested unit is always returned in full.
UNIT_ID = re.compile(r"\b[a-z0-9]{12}-\d+\b")

ARGS: dict[str, type[Model]] = {"start": StartArgs, "search": SearchArgs, "read": ReadArgs, "view": ViewArgs,
                                "submit": SubmitArgs}
DESCRIPTIONS = {
    "start": "Begin a run for one question. Returns the run_id that every other tool needs, and the call limits.",
    "search": "Find evidence units by keywords and by meaning. Summaries are excerpts: read a unit before relying on "
              "it. A hit with an asset_id has a picture you can view.",
    "read": "Return the full text of one unit, with its place in the source, and optionally the units around it.",
    "view": "Show a picture, page or video frame itself. By default you get the whole image. "
            "The units in unit_ids can then be cited, without reading them as well. "
            "The tool does not measure or judge anything.",
    "submit": "End the run with the final answer. Every unit cited, in `citations` or as [unit id] in the answer, "
              "must have been returned by read or view in this run. If any is rejected, the reasons are listed: "
              "correct them and submit again.",
}
# Added to the description of `read` when files are linked.
RELATED = (" `related` lists other files that are tied to this one, for example because both hold the same recording or "
           "one names the other, with the reason. Use it when the question may need more than one file. The related files "
           "have not been delivered: read or view the `unit_id` given there before you cite it.")


@dataclass
class Done:
    """What a tool produced: the result for the agent and the facts for the event log."""
    result: Any
    summary: str
    unit_ids: list[str] = field(default_factory=list)
    asset_ids: list[str] = field(default_factory=list)
    related: list[RelatedFile] = field(default_factory=list)  # Recorded as shown, because links change later.
    close: tuple | None = None  # Arguments of `finish_run`, when this call ends the run.


class Tools:
    def __init__(self, core: Core):
        self._core, self._store = core, core.store
        self.limits = {"tool_calls": core.settings.max_tool_calls, "submits": MAX_SUBMITS}
        self.descriptions = DESCRIPTIONS | ({"read": DESCRIPTIONS["read"] + RELATED} if core.settings.links else {})

    # --- calling

    async def dispatch(self, name: str, arguments: dict[str, Any]) -> Model:
        """Call a tool with unchecked arguments. Mistakes are recorded in the run too."""
        if name not in ARGS:
            raise ToolError(f"There is no tool called {name}. The tools are: {', '.join(ARGS)}.", 404)
        try:
            args = ARGS[name].model_validate(arguments)
        except ValidationError as exc:
            message = " ".join(f"{'.'.join(map(str, e['loc'])) or 'arguments'}: "
                               f"{e['msg'].removeprefix('Value error, ')}." for e in exc.errors())
            if name == "view" and any(e["loc"][:1] == ("region",) for e in exc.errors()):
                message += self._range_hint(arguments)
            return await self.refuse(name, arguments, message)
        return await getattr(self, name)(args)

    async def refuse(self, name: str, arguments: dict[str, Any], problem: str) -> None:
        """Record a call whose arguments cannot be used, and raise the reason."""
        error = ToolError(f"Invalid arguments for {name}. {problem}", 422)
        run_id = arguments.get("run_id")
        if name == "start" or not isinstance(run_id, str):
            raise error

        async def work():
            raise error
        await self._record(name, run_id, {k: v for k, v in arguments.items() if k != "run_id"}, work)

    async def _run(self, tool: str, args: Any, work: Callable[[], Awaitable[Done]]) -> Any:
        return await self._record(tool, args.run_id,
                                  args.model_dump(mode="json", exclude={"run_id"}, exclude_none=True), work)

    async def _record(self, tool: str, run_id: str, shown: dict[str, Any], work: Callable[[], Awaitable[Done]]) -> Any:
        """Check the run and its limits, do the work, and write both events whatever happens."""
        run = self._store.run(run_id)
        if run is None:
            raise ToolError(f"There is no run {run_id}. Call start first and use the run_id it returns.", 404)
        stream, call_id, started = f"run:{run_id}", secrets.token_hex(4), time.monotonic()
        # Counting and recording in one transaction keeps parallel calls within the limit.
        with self._core.db.write():
            used = self._used(run_id)
            self._core.events.emit(stream, "tool.called", {"call_id": call_id, "tool": tool, "args": shown})

        def returned(summary: str, unit_ids=(), asset_ids=(), error: str | None = None, related=()) -> None:
            self._core.events.emit(stream, "tool.returned", {
                "call_id": call_id, "tool": tool, "ms": round((time.monotonic() - started) * 1000),
                "summary": summary, "unit_ids": list(unit_ids), "asset_ids": list(asset_ids), "error": error,
                **({"related": [item.model_dump() for item in related]} if related else {})})

        try:
            self._check(tool, run_id, used)
            done = await work()
            with self._core.db.write():
                self._check(tool, run_id, used)  # Another call may have ended the run meanwhile.
                notice = self._limit_notice(tool, used)
                if notice and done.close is None:
                    done.result = done.result.model_copy(
                        update={"notice": " ".join(filter(None, (done.result.notice, notice)))})
                returned(done.summary, done.unit_ids, done.asset_ids, related=done.related)
                if done.close:
                    self._store.finish_run(run_id, *done.close)
                elif tool == "submit":
                    self._close_after_last_submit(run_id, used)
            return done.result
        except asyncio.CancelledError:
            returned("Cancelled", error="The call was cancelled.")
            raise
        except Exception as exc:
            message = str(exc) if isinstance(exc, ToolError) else f"{type(exc).__name__}: {exc}"
            # Raising inside the transaction would undo it, so the call is recorded first.
            with self._core.db.write():
                returned("Failed", error=message)
                ended = tool == "submit" and self._close_after_last_submit(run_id, used)
            if ended and isinstance(exc, ToolError):
                raise ToolError(f"{message} That was the last submit, so the run has ended as failed.",
                                exc.status) from exc
            raise

    # --- limits

    def _used(self, run_id: str) -> dict[str, int]:
        tools = [e.payload["tool"] for e in self._core.events.list(f"run:{run_id}") if e.type == "tool.called"]
        return {"tool_calls": sum(tool in COUNTED for tool in tools), "submits": tools.count("submit")}

    def calls_left(self, run_id: str) -> int:
        return max(0, self.limits["tool_calls"] - self._used(run_id)["tool_calls"])

    def _check(self, tool: str, run_id: str, used: dict[str, int]) -> None:
        status = self._store.run(run_id).status
        if status != "running":
            raise ToolError(f"Run {run_id} has ended ({status}). Call start to begin a new one.", 409)
        if tool in COUNTED and used["tool_calls"] >= self.limits["tool_calls"]:
            raise ToolError(f"All {self.limits['tool_calls']} calls of this run are used. Call submit now with what "
                            "you have, or with status insufficient.", 429)

    def _limit_notice(self, tool: str, used: dict[str, int]) -> str | None:
        if tool == "submit":
            left = self.limits["submits"] - used["submits"] - 1
            return (f"{left} submits left." if left else
                    "That was the last submit, so the run has ended as failed.")
        left = self.limits["tool_calls"] - used["tool_calls"] - 1
        if left == 0:
            return "No calls left. Call submit now."
        # The last fifth of the calls, but at least the last three.
        if left <= max(3, self.limits["tool_calls"] // 5):
            return f"Only {left} calls left before you must submit. Prepare the answer."
        return None

    def _close_after_last_submit(self, run_id: str, used: dict[str, int]) -> bool:
        if used["submits"] + 1 < self.limits["submits"] or self._store.run(run_id).status != "running":
            return False
        self._store.finish_run(run_id, "failed", f"No answer was accepted after {self.limits['submits']} submits.")
        return True

    def _delivered(self, run_id: str) -> set[str]:
        return {unit_id for e in self._core.events.list(f"run:{run_id}")
                if e.type == "tool.returned" and e.payload["tool"] in ("read", "view") and not e.payload["error"]
                for unit_id in e.payload["unit_ids"]}

    # --- the tools

    async def start(self, args: StartArgs) -> StartResult:
        run = self._store.start_run(args.question, args.agent)
        call = {"call_id": secrets.token_hex(4), "tool": "start"}
        with self._core.db.write():
            self._core.events.emit(f"run:{run.id}", "tool.called", {**call, "args": args.model_dump()})
            self._core.events.emit(f"run:{run.id}", "tool.returned", {
                **call, "ms": 0, "summary": f"Up to {_count(self.limits['tool_calls'], 'call')}", "unit_ids": [],
                "asset_ids": [], "error": None})
        return StartResult(run_id=run.id, limits=self.limits)

    async def search(self, args: SearchArgs) -> SearchResult:
        async def work() -> Done:
            if not args.query.strip():
                raise ToolError("The query is empty.")
            if args.source_id and self._store.source(args.source_id) is None:
                raise ToolError(f"There is no source {args.source_id}. Use a source_id from a search hit.", 404)
            options = {"limit": max(POOL, args.limit), "kinds": args.kinds, "source_id": args.source_id}
            by_text = await asyncio.to_thread(self._store.search_text, args.query, **options)
            by_vector, problem = await self._search_vector(args, options)
            units = {unit.id: unit for unit, _ in [*by_text, *by_vector]}
            order = ranking.merge([[unit.id for unit, _ in hits] for hits in (by_text, by_vector)])[:args.limit]
            hits = [self._hit(units[unit_id], args.query) for unit_id in order]
            notice = (f"Search is degraded: only keywords were matched, not meaning, because {problem}. "
                      "Try other words for the same thing.") if problem else None
            summary = f"Found {_count(len(hits), 'unit')}" + (" (keywords only)" if problem else "")
            return Done(SearchResult(hits=hits, notice=notice), summary, order)
        return await self._run("search", args, work)

    async def _search_vector(self, args: SearchArgs, options: dict[str, Any]) -> tuple[list, str | None]:
        """The hits, or why there are none."""
        if not self._core.settings.models_ready:
            return [], "no model service is configured"
        if not self._core.db.read("SELECT 1 FROM vectors LIMIT 1"):
            return [], "the library has no vectors"
        try:
            async with asyncio.timeout(EMBED_TIMEOUT):
                [vector] = await self._core.models.bind(f"run:{args.run_id}").embed([args.query], purpose="search")
            return await asyncio.to_thread(self._store.search_vector, vector, **options), None
        except TimeoutError:
            return [], "the embedding model did not answer in time"
        except (ModelError, ValueError) as exc:
            return [], f"vector search failed ({exc})"

    def _hit(self, unit: Unit, query: str) -> SearchHit:
        return SearchHit(id=unit.id, kind=unit.kind, source_id=unit.source_id, path=self._path(unit.source_id),
                         locator=unit.locator, summary=ranking.excerpt(unit.text, query), asset_id=unit.asset_id)

    async def read(self, args: ReadArgs) -> ReadResult:
        async def work() -> Done:
            target = self._unit(args.unit_id)
            around = self._store.neighbors(target.id, args.before, args.after)
            at = next(i for i, unit in enumerate(around) if unit.id == target.id)
            first, last, room = at, at, READ_CHARS - len(target.text)
            # Grow outwards. A side stops at the first unit that does not fit, so there are no gaps.
            earlier, later = at > 0, at < len(around) - 1
            while earlier or later:
                if later:
                    later = len(around[last + 1].text) <= room
                    if later:
                        last += 1
                        room -= len(around[last].text)
                        later = last < len(around) - 1
                if earlier:
                    earlier = len(around[first - 1].text) <= room
                    if earlier:
                        first -= 1
                        room -= len(around[first].text)
                        earlier = first > 0
            units = around[first:last + 1]
            left_out = []
            if first:
                left_out.append(f"{first} units before (read {around[first - 1].id} next, with before={first - 1})")
            if rest := len(around) - 1 - last:
                left_out.append(f"{rest} units after (read {around[last + 1].id} next, with after={rest - 1})")
            how = (f"The result is limited to {READ_CHARS} characters. Not returned: {' and '.join(left_out)}."
                   if left_out else None)
            summary = self._place(target) + (f" · {_count(len(units), 'unit')}" if len(units) > 1 else "") + (
                " · truncated" if left_out else "")
            related = self._related(target.source_id) if self._core.settings.links else []
            return Done(ReadResult(units=units, truncated=bool(left_out), how_to_continue=how, related=related), summary,
                        [unit.id for unit in units], related=related)
        return await self._run("read", args, work)

    def _related(self, source_id: str) -> list[RelatedFile]:
        """The files linked to this one, strongest first."""
        found = []
        for link in self._store.links(source_id):
            side = [end.source_id for end in link.ends].index(source_id)
            other = link.ends[1 - side]
            direction = ("to_related", "from_related")[side] if link.directed else None
            found.append((-link.strength, link.type, other.source_id, RelatedFile(
                path=self._path(other.source_id), unit_id=other.unit_id, type=link.type, direction=direction,
                reason=link.reason)))
        return [item for *_, item in sorted(found, key=lambda item: item[:3])]

    async def view(self, args: ViewArgs) -> ViewResult:
        async def work() -> Done:
            asset, unit = self._picture(args.asset_id, args.unit_id)
            path = inside(self._core.settings.state_dir, asset.path)
            try:
                picture = await asyncio.to_thread(pictures.render, path, args.region)
            except OSError as exc:
                raise ToolError(f"The picture {asset.id} cannot be opened ({type(exc).__name__}).", 500) from exc
            units = {u.id: u for u in self._store.units(asset.source_id) if u.asset_id == asset.id}
            if unit:
                units[unit.id] = unit
            # A crop only delivers the units it shows.
            shown = [u.id for u in units.values() if _overlap(u.locator.region, picture.region)]
            whole = picture.region == (0, 0, picture.width, picture.height)
            summary = f"{self._place(asset)} · {picture.width}×{picture.height}" + (
                "" if whole else f" · region {', '.join(map(str, picture.region))}") + (
                "" if picture.scale == 1 else f" · scaled {picture.scale:.2g}×")
            result = ViewResult(asset_id=asset.id, unit_ids=shown, media_type=picture.media_type,
                                data=base64.b64encode(picture.data).decode(), width=picture.width,
                                height=picture.height, region=picture.region, scale=picture.scale)
            return Done(result, summary, shown, [asset.id])
        return await self._run("view", args, work)

    async def submit(self, args: SubmitArgs) -> SubmitResult:
        async def work() -> Done:
            if not args.answer.strip():
                raise ToolError("The answer is empty.")
            # Ids written in the answer are citations too, so none of them escapes the check.
            cited = list(dict.fromkeys([*args.citations, *UNIT_ID.findall(args.answer)]))
            if args.status == "answered" and not cited:
                raise ToolError("An answered question needs at least one citation. Cite the units that support it, "
                                "or use status insufficient.")
            delivered = self._delivered(args.run_id)
            rejected = [RejectedCitation(unit_id=unit_id, reason=(
                "This unit was not returned by read or view in this run. Read it first. If you cannot, remove it "
                "together with every statement that depends on it, and if the rest does not answer the question, "
                "use status insufficient."
                if self._store.unit(unit_id) else "There is no such unit.")) for unit_id in cited
                if unit_id not in delivered]
            if rejected:
                return Done(SubmitResult(accepted=False, rejected=rejected),
                            f"Rejected {_count(len(rejected), 'citation')}")
            return Done(SubmitResult(accepted=True), f"Accepted {_count(len(cited), 'citation')}", cited,
                        close=(args.status, args.answer, cited))
        return await self._run("submit", args, work)

    # --- looking things up

    def _unit(self, unit_id: str) -> Unit:
        unit = self._store.unit(unit_id)
        if unit is None:
            raise ToolError(f"There is no unit {unit_id}. Use an id from a search hit.", 404)
        return unit

    def _picture(self, asset_id: str | None, unit_id: str | None) -> tuple[Asset, Unit | None]:
        if not asset_id and not unit_id:
            raise ToolError("Give asset_id or unit_id.")
        unit = self._unit(unit_id) if unit_id else None
        if unit and not unit.asset_id:
            raise ToolError(f"Unit {unit.id} has no picture. Use read for its text.")
        if unit and asset_id and asset_id != unit.asset_id:
            raise ToolError(f"Unit {unit.id} belongs to picture {unit.asset_id}, not {asset_id}. Give only one id.")
        asset = self._store.asset(unit.asset_id if unit else asset_id)
        if asset is None:
            raise ToolError(f"There is no picture {asset_id}. Use an asset_id from a search hit.", 404)
        return asset, unit

    def _range_hint(self, arguments: dict[str, Any]) -> str:
        """The valid region for the picture a malformed call asked for, if it can be found."""
        ids = [value if isinstance(value := arguments.get(name), str) else None for name in ("asset_id", "unit_id")]
        try:
            asset, _ = self._picture(*ids)
            return " " + pictures.valid_range(*pictures.size(inside(self._core.settings.state_dir, asset.path)))
        except (ToolError, OSError):
            return ""

    def _path(self, source_id: str) -> str:
        return self._store.source(source_id).path

    def _place(self, item: Unit | Asset) -> str:
        name = self._path(item.source_id).rpartition("/")[2]
        return ", ".join([name, *_where(item.locator)])


def _count(number: int, noun: str) -> str:
    return f"{number} {noun}" + ("" if number == 1 else "s")


def _clock(seconds: float) -> str:
    minutes, second = divmod(int(seconds), 60)
    hours, minute = divmod(minutes, 60)
    return f"{hours}:{minute:02}:{second:02}" if hours else f"{minute}:{second:02}"


def _where(locator: Locator) -> list[str]:
    parts = []
    if locator.page is not None:
        parts.append(f"page {locator.page}")
    if locator.t_start is not None:
        times = [_clock(t) for t in (locator.t_start, locator.t_end) if t is not None]
        parts.append("–".join(dict.fromkeys(times)))  # One time when both fall in the same second.
    return parts + ([locator.heading] if locator.heading else [])


def _overlap(unit: tuple | None, shown: tuple) -> bool:
    if unit is None:
        return True
    return (unit[0] < shown[0] + shown[2] and shown[0] < unit[0] + unit[2]
            and unit[1] < shown[1] + shown[3] and shown[1] < unit[1] + unit[3])
