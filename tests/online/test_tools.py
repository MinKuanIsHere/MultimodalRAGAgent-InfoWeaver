import asyncio
import base64
import io
from dataclasses import replace

import pytest
from online_helpers import png, text
from PIL import Image

from infoweaver.online import tools as module
from infoweaver.online.interface import ReadArgs, SearchArgs, StartArgs, SubmitArgs, ToolError, ViewArgs
from infoweaver.online.provider import create


def image(result):
    return Image.open(io.BytesIO(base64.b64decode(result.data)))


def limited(core, calls):
    core.settings = replace(core.settings, max_tool_calls=calls)
    return create(core)


# --- start and events

def test_start_returns_both_limits(tools, core):
    result = asyncio.run(tools.start(StartArgs(question="q", agent="codex")))
    assert result.limits == {"tool_calls": 30, "submits": 5}
    assert core.store.run(result.run_id).agent == "codex"


def test_every_call_is_recorded_with_its_result(tools, library, begin, events):
    async def go():
        run_id = await begin()
        await tools.read(ReadArgs(run_id=run_id, unit_id=library.units[0].id))
        with pytest.raises(ToolError):
            await tools.read(ReadArgs(run_id=run_id, unit_id="missing"))
        return run_id
    run_id = asyncio.run(go())
    called, returned = events(run_id, "tool.called"), events(run_id)
    assert [c["tool"] for c in called] == ["start", "read", "read"]
    assert [c["call_id"] for c in called] == [r["call_id"] for r in returned]
    assert called[1]["args"] == {"unit_id": library.units[0].id, "before": 0, "after": 0}
    assert returned[1]["unit_ids"] == [library.units[0].id] and returned[1]["error"] is None
    assert returned[2]["unit_ids"] == [] and "no unit missing" in returned[2]["error"]


def test_invalid_arguments_are_recorded_too(tools, begin, events):
    async def go():
        run_id = await begin()
        with pytest.raises(ToolError, match="limit"):
            await tools.dispatch("search", {"run_id": run_id, "query": "q", "limit": 0})
        return run_id
    run_id = asyncio.run(go())
    assert events(run_id, "tool.called")[-1]["args"] == {"query": "q", "limit": 0}
    assert "Invalid arguments for search" in events(run_id)[-1]["error"]


def test_a_cancelled_call_is_recorded(tools, core, begin, events, monkeypatch):
    async def go():
        run_id = await begin()
        monkeypatch.setattr(core.store, "search_text", lambda *a, **k: [])

        async def hang(*args):
            await asyncio.sleep(60)
        monkeypatch.setattr(tools, "_search_vector", hang)
        task = asyncio.create_task(tools.search(SearchArgs(run_id=run_id, query="q")))
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        return run_id
    last = events(asyncio.run(go()))[-1]
    assert last["summary"] == "Cancelled" and "cancelled" in last["error"]


# --- search

def test_search_merges_both_rankings(tools, library, begin):
    async def go():
        return await tools.search(SearchArgs(run_id=await begin(), query="five minutes"))
    result = asyncio.run(go())
    # The words match unit 2. The vector [1, 0] ranks units 1, 3, 2. Only unit 2 is in both.
    first, second, third = library.units
    assert [hit.id for hit in result.hits] == [second.id, first.id, third.id]
    assert result.notice is None and "notice" not in result.model_dump()
    assert result.hits[0].path == "manual.pdf" and result.hits[0].asset_id == library.page.id


def test_search_returns_no_more_than_the_limit(tools, library, begin):
    async def go():
        return await tools.search(SearchArgs(run_id=await begin(), query="five minutes", limit=1))
    assert len(asyncio.run(go()).hits) == 1


@pytest.mark.parametrize("case, reason", [("no service", "no model service"),("error", "vector search failed"),
                                          ("dimension", "different dimension"), ("slow", "did not answer in time"),
                                          ("empty index", "no vectors")])
def test_search_without_vectors_still_works_and_says_so(core, library, play, events, monkeypatch, case, reason):
    model = play({"content": "x"}, vector={"error": None, "slow": "slow", "dimension": [1, 0, 0]}.get(case, [1, 0]))
    if case == "no service":
        core.settings = replace(core.settings, base_url="")
    if case == "slow":
        monkeypatch.setattr(module, "EMBED_TIMEOUT", 0.05)
    if case == "empty index":
        core.store.save_units(library.source.id, [text("The red kettle holds two litres.")])
    tools = create(core)

    async def go():
        run_id = (await tools.start(StartArgs(question="q"))).run_id
        return run_id, await tools.search(SearchArgs(run_id=run_id, query="kettle"))
    run_id, result = asyncio.run(go())
    assert [hit.summary for hit in result.hits] == ["The red kettle holds two litres."]
    assert "degraded" in result.notice and reason in result.notice
    assert events(run_id)[-1]["summary"] == "Found 1 unit (keywords only)"
    assert model.embeddings == (case in ("error", "dimension", "slow"))


@pytest.mark.parametrize("arguments, message", [({"query": "  "}, "empty"),
                                                ({"query": "q", "source_id": "nope"}, "no source nope")])
def test_search_refuses_what_cannot_work(tools, library, begin, arguments, message):
    async def go():
        await tools.search(SearchArgs(run_id=await begin(), **arguments))
    with pytest.raises(ToolError, match=message):
        asyncio.run(go())


# --- read

@pytest.fixture
def long_source(core):
    source = core.store.add_source("long.txt", "text/plain", 1)
    return core.store.save_units(source.id, [text(str(i) * 4000) for i in range(7)])


def read(tools, begin, unit_id, **options):
    async def go():
        return await tools.read(ReadArgs(run_id=await begin(), unit_id=unit_id, **options))
    return asyncio.run(go())


def test_read_returns_the_full_unit(tools, begin, long_source):
    result = read(tools, begin, long_source[3].id)
    assert [len(unit.text) for unit in result.units] == [4000]
    assert not result.truncated and result.how_to_continue is None


def test_read_with_neighbours_keeps_the_reading_order(tools, begin, library):
    result = read(tools, begin, library.units[1].id, before=5, after=5)
    assert result.units == library.units and not result.truncated


def test_a_read_that_is_too_long_says_what_to_read_next(tools, begin, long_source, events):
    result = read(tools, begin, long_source[3].id, before=3, after=3)
    assert result.units == long_source[2:5]
    assert result.truncated
    assert f"2 units before (read {long_source[1].id} next, with before=1)" in result.how_to_continue
    assert f"2 units after (read {long_source[5].id} next, with after=1)" in result.how_to_continue


def test_only_units_that_were_returned_count_as_delivered(tools, begin, long_source):
    async def go():
        run_id = await begin()
        await tools.read(ReadArgs(run_id=run_id, unit_id=long_source[3].id, before=3, after=3))
        return await tools.submit(SubmitArgs(run_id=run_id, answer="a", citations=[u.id for u in long_source]))
    result = asyncio.run(go())
    assert [r.unit_id for r in result.rejected] == [long_source[i].id for i in (0, 1, 5, 6)]


# --- view

def view(tools, begin, **options):
    async def go():
        return await tools.dispatch("view", {"run_id": await begin(), **options})
    return asyncio.run(go())


def test_view_shows_the_whole_original_by_default(tools, begin, library):
    result = view(tools, begin, unit_id=library.units[0].id)
    assert base64.b64decode(result.data) == png()
    assert (result.width, result.height, result.region, result.scale) == (100, 50, (0, 0, 100, 50), 1.0)
    assert result.unit_ids == [library.units[0].id, library.units[1].id]


@pytest.mark.parametrize("region, shown", [
    ([10, 5, 20, 30], (10, 5, 20, 30)), ([-10, -10, 30, 30], (0, 0, 20, 20)), ([90, 40, 500, 500], (90, 40, 10, 10)),
    ([0, 0, 1000, 1000], (0, 0, 100, 50)), ([99, 49, 1, 1], (99, 49, 1, 1)), ([10.0, 5.0, 20.0, 30.0], (10, 5, 20, 30))])
def test_region_is_clipped_to_the_image(tools, begin, library, region, shown):
    result = view(tools, begin, asset_id=library.page.id, region=region)
    assert result.region == shown and image(result).size == shown[2:]


@pytest.mark.parametrize("region", [[100, 0, 10, 10], [0, 50, 10, 10], [-10, 0, 10, 10], [500, 500, 10, 10],
                                    [0.1, 0.1, 0.5, 0.5], [0, 0, 0, 10], [0, 0, 10, -1], [1, 2, 3], "0,0,10,10",
                                    [True, 0, 10, 10], ["a", 0, 1, 1]])
def test_a_region_that_cannot_be_shown_is_an_error_that_explains_the_unit(tools, begin, library, region):
    with pytest.raises(ToolError) as error:
        view(tools, begin, asset_id=library.page.id, region=region)
    assert "not normalized 0-1 or 0-1000" in str(error.value)
    assert "100 x 50 pixels, so x is 0-99 and y is 0-49" in str(error.value)


def test_a_crop_delivers_only_the_units_it_shows(tools, begin, library):
    assert view(tools, begin, asset_id=library.page.id, region=[50, 0, 50, 50]).unit_ids == [library.units[1].id]


def test_a_large_picture_is_reduced_and_says_by_how_much(tools, begin, core, library):
    big = core.store.save_asset(library.source.id, "image", png(5000, 1000), ".png", 5000, 1000)
    result = view(tools, begin, asset_id=big.id)
    assert image(result).size == (2000, 400)
    assert (result.width, result.height, result.region, result.scale) == (5000, 1000, (0, 0, 5000, 1000), 0.4)
    part = view(tools, begin, asset_id=big.id, region=[4000, 0, 1000, 1000])
    assert image(part).size == (1000, 1000) and part.scale == 1


def test_formats_the_models_cannot_read_are_converted(tools, begin, core, library):
    buffer = io.BytesIO()
    Image.new("P", (20, 10)).save(buffer, "GIF")
    gif = core.store.save_asset(library.source.id, "image", buffer.getvalue(), ".gif", 20, 10)
    result = view(tools, begin, asset_id=gif.id)
    assert result.media_type == "image/png" and image(result).format == "PNG"


def test_view_explains_what_is_missing(tools, begin, core, library):
    broken = core.store.save_asset(library.source.id, "image", b"not a picture", ".png", 1, 1)
    for options, message in (({}, "asset_id or unit_id"), ({"unit_id": library.units[2].id}, "has no picture"),
                             ({"asset_id": "nope"}, "no picture nope"), ({"asset_id": broken.id}, "cannot be opened"),
                             ({"asset_id": broken.id, "unit_id": library.units[0].id}, "only one id")):
        with pytest.raises(ToolError, match=message):
            view(tools, begin, **options)


# --- submit

def test_submit_accepts_only_what_was_delivered(tools, begin, core, library):
    read_unit, seen_only, other = library.units

    async def go():
        run_id = await begin()
        await tools.search(SearchArgs(run_id=run_id, query="kettle tea"))
        await tools.read(ReadArgs(run_id=run_id, unit_id=read_unit.id))
        rejected = await tools.submit(SubmitArgs(run_id=run_id, answer="Two litres.",
                                                 citations=[read_unit.id, seen_only.id, "made-up"]))
        assert core.store.run(run_id).status == "running"
        accepted = await tools.submit(SubmitArgs(run_id=run_id, answer="Two litres.", citations=[read_unit.id]))
        return run_id, rejected, accepted
    run_id, rejected, accepted = asyncio.run(go())
    assert not rejected.accepted and rejected.notice == "4 submits left."
    assert [(r.unit_id, r.reason.split(".")[0]) for r in rejected.rejected] == [
        (seen_only.id, "This unit was not returned by read or view in this run"), ("made-up", "There is no such unit")]
    assert accepted.model_dump() == {"accepted": True, "rejected": []}
    run = core.store.run(run_id)
    assert (run.status, run.answer, run.citations) == ("answered", "Two litres.", [read_unit.id])


def test_a_viewed_unit_can_be_cited(tools, begin, core, library):
    async def go():
        run_id = await begin()
        await tools.view(ViewArgs(run_id=run_id, asset_id=library.page.id))
        return await tools.submit(SubmitArgs(run_id=run_id, answer="a", citations=[library.units[1].id]))
    assert asyncio.run(go()).accepted


def test_evidence_from_another_run_does_not_count(tools, begin, library):
    async def go():
        first, second = await begin(), await begin()
        await tools.read(ReadArgs(run_id=first, unit_id=library.units[0].id))
        return await tools.submit(SubmitArgs(run_id=second, answer="a", citations=[library.units[0].id]))
    assert not asyncio.run(go()).accepted


def test_ids_written_in_the_answer_are_checked_as_well(tools, begin, core, library):
    good, bad, _ = library.units

    async def go():
        run_id = await begin()
        await tools.read(ReadArgs(run_id=run_id, unit_id=good.id))
        refused = await tools.submit(SubmitArgs(run_id=run_id, answer=f"One [{good.id}], two [{bad.id}].",
                                                citations=[good.id]))
        await tools.submit(SubmitArgs(run_id=run_id, answer=f"One [{good.id}]."))
        return refused, core.store.run(run_id)
    refused, run = asyncio.run(go())
    assert [r.unit_id for r in refused.rejected] == [bad.id]
    assert run.status == "answered" and run.citations == [good.id]


def test_answered_needs_a_citation_but_insufficient_does_not(tools, begin, core):
    async def go():
        run_id = await begin()
        with pytest.raises(ToolError, match="at least one citation"):
            await tools.submit(SubmitArgs(run_id=run_id, answer="Trust me."))
        await tools.submit(SubmitArgs(run_id=run_id, answer="The files do not say.", status="insufficient"))
        return core.store.run(run_id)
    run = asyncio.run(go())
    assert (run.status, run.citations) == ("insufficient", [])


def test_the_run_fails_after_the_last_submit(tools, begin, core, events):
    async def go():
        run_id = await begin()
        for _ in range(4):
            await tools.submit(SubmitArgs(run_id=run_id, answer="a", citations=["made-up"]))
        last = await tools.submit(SubmitArgs(run_id=run_id, answer="a", citations=["made-up"]))
        with pytest.raises(ToolError, match="has ended"):
            await tools.submit(SubmitArgs(run_id=run_id, answer="a", status="insufficient"))
        return core.store.run(run_id), last
    run, last = asyncio.run(go())
    assert run.status == "failed" and "5 submits" in run.answer
    assert "ended as failed" in last.notice


def test_a_last_submit_that_is_an_error_also_ends_the_run(tools, begin, core, events):
    async def go():
        run_id = await begin()
        for i in range(5):
            with pytest.raises(ToolError, match="ended as failed" if i == 4 else "empty"):
                await tools.submit(SubmitArgs(run_id=run_id, answer=" "))
        return run_id
    run_id = asyncio.run(go())
    assert core.store.run(run_id).status == "failed"
    assert len([p for p in events(run_id) if p["tool"] == "submit"]) == 5


# --- limits and ended runs

def test_calls_are_limited_but_the_answer_can_still_be_submitted(core, library, events, play):
    play({"content": "x"})
    tools = limited(core, 5)
    unit_id = library.units[0].id

    async def go():
        run_id = (await tools.start(StartArgs(question="q"))).run_id
        notices = []
        for i in range(5):
            if i == 2:  # Failed calls count too.
                with pytest.raises(ToolError):
                    await tools.read(ReadArgs(run_id=run_id, unit_id="nope"))
                continue
            notices.append((await tools.read(ReadArgs(run_id=run_id, unit_id=unit_id))).notice)
        with pytest.raises(ToolError, match="All 5 calls"):
            await tools.search(SearchArgs(run_id=run_id, query="q"))
        return run_id, notices, await tools.submit(SubmitArgs(run_id=run_id, answer="a", citations=[unit_id]))
    run_id, notices, submitted = asyncio.run(go())
    assert notices[0] is None
    assert notices[1:] == ["Only 3 calls left before you must submit. Prepare the answer.",
                           "Only 1 calls left before you must submit. Prepare the answer.",
                           "No calls left. Call submit now."]
    assert submitted.accepted
    assert "All 5 calls" in events(run_id)[-2]["error"]


def test_parallel_calls_cannot_pass_the_limit(core, library, play):
    play({"content": "x"})
    tools = limited(core, 3)

    async def go():
        run_id = (await tools.start(StartArgs(question="q"))).run_id
        return await asyncio.gather(*(tools.search(SearchArgs(run_id=run_id, query="tea")) for _ in range(8)),
                                    return_exceptions=True)
    results = asyncio.run(go())
    assert sum(isinstance(r, ToolError) and r.status == 429 for r in results) == 5


def test_an_ended_run_cannot_be_used(tools, begin, core, library, events):
    async def go():
        run_id = await begin()
        core.store.finish_run(run_id, "failed", "stopped")
        for args in (SearchArgs(run_id=run_id, query="q"), ReadArgs(run_id=run_id, unit_id=library.units[0].id),
                     ViewArgs(run_id=run_id, asset_id=library.page.id), SubmitArgs(run_id=run_id, answer="a")):
            name = type(args).__name__.removesuffix("Args").lower()
            with pytest.raises(ToolError, match="has ended") as error:
                await getattr(tools, name)(args)
            assert error.value.status == 409
        return run_id
    run_id = asyncio.run(go())
    assert core.store.run(run_id).answer == "stopped"
    assert all("has ended" in payload["error"] for payload in events(run_id)[1:])


def test_an_unknown_run_is_refused(tools):
    with pytest.raises(ToolError, match="Call start first") as error:
        asyncio.run(tools.read(ReadArgs(run_id="nope", unit_id="x")))
    assert error.value.status == 404


def test_only_one_of_two_parallel_submits_wins(tools, begin, core):
    async def go():
        run_id = await begin()
        args = SubmitArgs(run_id=run_id, answer="a", status="insufficient")
        return await asyncio.gather(tools.submit(args), tools.submit(args), return_exceptions=True)
    results = asyncio.run(go())
    assert sorted(type(r).__name__ for r in results) == ["SubmitResult", "ToolError"]
