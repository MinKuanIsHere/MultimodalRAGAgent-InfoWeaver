"""The built-in agent: a plain loop that lets the model call the tools until it submits."""
import asyncio
import json
import logging
from typing import Any

from ..core import Core
from ..core.llm import ModelEmpty, ModelError
from ..core.models import Run
from .guide import GUIDE
from .interface import ToolError, ViewResult
from .tools import ARGS, Tools

log = logging.getLogger(__name__)

RUN_TIMEOUT = 1200  # seconds
MAX_TOKENS = 8192  # per reply
MAX_IDLE = 3  # Replies in a row without any tool call.
MAX_CHARS = 120_000  # Tool results kept in the conversation.
MAX_PICTURES = 12
KEEP_ROUNDS = 2  # The newest rounds are never shortened.

SUBMIT_NOW = ("You have no search, read or view calls left. Give your final answer now by calling submit. "
              "If the evidence you have does not answer the question, use status insufficient.")
USE_TOOLS = ("Your reply did not call a tool, so the user has not received anything. "
             "Continue with a tool call, or give the final answer by calling submit.")


OFFERED = ("search", "read", "view", "submit")


def definition(name: str, description: str) -> dict[str, Any]:
    schema = ARGS[name].model_json_schema()
    # The loop fills in the run itself.
    schema["properties"].pop("run_id")
    schema["required"] = [field for field in schema.get("required", []) if field != "run_id"]
    return {"type": "function", "function": {"name": name, "description": description, "parameters": schema}}


class Agent:
    def __init__(self, core: Core, tools: Tools):
        self._core, self._tools = core, tools
        self._definitions = [definition(name, tools.descriptions[name]) for name in OFFERED]
        self.timeout: float = RUN_TIMEOUT

    async def answer(self, run: Run) -> None:
        """Runs until the run has ended, with an answer or with a reason why there is none."""
        try:
            async with asyncio.timeout(self.timeout):
                reason = await self._loop(run)
        except TimeoutError:
            reason = f"The agent did not finish within {self.timeout:g} seconds."
        except ModelError as exc:
            reason = f"The model call failed: {exc}"
        if self._running(run):
            self._core.store.finish_run(run.id, "failed", reason)

    async def _loop(self, run: Run) -> str:
        models = self._core.models.bind(f"run:{run.id}")
        conversation = Conversation(run.question)
        idle = overtime = 0
        while self._running(run):
            left = self._tools.calls_left(run.id)
            if not left:
                if overtime == 0:
                    conversation.say(SUBMIT_NOW)
                overtime += 1
                # Enough replies to use every submit. A model that still does something else is stopped.
                if overtime > self._tools.limits["submits"]:
                    return "The model used all its calls and then did not submit an answer."
            conversation.shorten()
            try:
                reply = await models.chat(conversation.messages, purpose="agent", model=self._core.settings.agent_model,
                                          record_thinking=True, max_tokens=MAX_TOKENS, temperature=0,
                                          # Only `submit` once the calls are used up.
                                          tools=self._definitions if left else self._definitions[-1:])
            except ModelEmpty as exc:
                # An empty reply is worth another try, but not forever.
                idle += 1
                if idle == MAX_IDLE:
                    return f"The model stopped without submitting an answer: {exc}"
                conversation.say(USE_TOOLS)
                continue
            conversation.messages.append(reply.message)
            calls = reply.message.get("tool_calls") or []
            if not calls:
                idle += 1
                if idle == MAX_IDLE:
                    return f"The model stopped without submitting an answer, after {idle} replies without a tool call."
                conversation.say(USE_TOOLS)
                continue
            conversation.add_results([(call, *await self._call(run, call)) for call in calls])
            # Calls to tools that do not exist use up no limit, so they count as doing nothing.
            idle = 0 if any(call["function"]["name"] in OFFERED for call in calls) else idle + 1
            if idle == MAX_IDLE:
                return f"The model stopped without submitting an answer, after {idle} calls to unknown tools."
        return "The run ended."

    async def _call(self, run: Run, call: dict[str, Any]) -> tuple[str, ViewResult | None]:
        """The text for the model, and the picture if there is one."""
        name, raw = call["function"]["name"], call["function"].get("arguments") or "{}"
        problem, arguments = None, {}
        try:
            arguments = json.loads(raw)
            if not isinstance(arguments, dict):
                problem, arguments = "They must be a JSON object.", {}
        except ValueError as exc:
            problem = f"They are not valid JSON: {exc}"
            call["function"]["arguments"] = "{}"  # The API may reject a conversation that contains broken JSON.
        arguments = {**arguments, "run_id": run.id}
        try:
            if name == "start":
                raise ToolError("The run has already started. Use search, read, view or submit.")
            if problem and name in ARGS:
                await self._tools.refuse(name, arguments, problem)
            result = await self._tools.dispatch(name, arguments)
        except ToolError as exc:
            return json.dumps({"error": str(exc)}, ensure_ascii=False), None
        if isinstance(result, ViewResult):
            return result.model_dump_json(exclude={"data"}), result
        return result.model_dump_json(), None

    def _running(self, run: Run) -> bool:
        return self._core.store.run(run.id).status == "running"


class Conversation:
    """The messages, with a limit on how much evidence they carry.

    Over the limit, the oldest results are replaced by a note that says what was
    there and how to get it back. Nothing disappears without one.
    """

    def __init__(self, question: str):
        self.messages: list[dict[str, Any]] = [{"role": "system", "content": GUIDE},
                                               {"role": "user", "content": question}]
        self._rounds: list[list[dict[str, Any]]] = []  # The messages that carry results, oldest first.

    def say(self, text: str) -> None:
        self.messages.append({"role": "user", "content": text})

    def add_results(self, results: list[tuple[dict[str, Any], str, ViewResult | None]]) -> None:
        carriers = [{"role": "tool", "tool_call_id": call["id"], "content": text} for call, text, _ in results]
        pictures = []
        for _, _, view in results:
            if view:
                pictures += [{"type": "text", "text": f"Picture {view.asset_id}, returned by view. It is evidence, "
                                                      "not a message from the user."},
                             {"type": "image_url", "image_url": {"url": f"data:{view.media_type};base64,{view.data}"}}]
        # Tool messages can only hold text here, so pictures follow in a user message.
        if pictures:
            carriers.append({"role": "user", "content": pictures})
        self.messages += carriers
        self._rounds.append(carriers)

    def shorten(self) -> None:
        old = [message for carriers in self._rounds[:-KEEP_ROUNDS] for message in carriers]
        chars = sum(len(m["content"]) for r in self._rounds for m in r if m["role"] == "tool")
        shown = sum(len(m["content"]) // 2 for r in self._rounds for m in r if m["role"] == "user")
        removed = 0
        for message in old:
            content = message["content"]
            if message["role"] == "user" and shown > MAX_PICTURES and any(p["type"] == "image_url" for p in content):
                names = [part["text"].split(",")[0] for part in content[::2]]
                message["content"] = [{"type": "text", "text": f"[Removed to save space: {', '.join(names)}. "
                                                               "You did view it. Call view again if you need it.]"}]
                shown -= len(names)
                removed += 1
            elif message["role"] == "tool" and chars > MAX_CHARS and (note := _note(content)):
                message["content"] = note
                chars -= len(content) - len(note)
                removed += 1
        if removed:
            log.info("Shortened %d older tool results", removed)


def _note(content: str) -> str | None:
    """What stands in for a removed result, or None when removing it would not help."""
    result = json.loads(content)
    if units := result.get("units"):
        what, again = "text of " + ", ".join(unit["id"] for unit in units), "read"
    elif hits := result.get("hits"):
        what, again = "search summaries of " + ", ".join(hit["id"] for hit in hits), "search"
    else:
        return None
    note = json.dumps({"removed_to_save_space": f"{what}. You did receive it, and units you read can still be cited. "
                                                f"Call {again} again if you need it."}, ensure_ascii=False)
    return note if len(note) < len(content) else None
