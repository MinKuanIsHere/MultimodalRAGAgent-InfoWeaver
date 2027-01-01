"""The summaries in the event log. The web page shows them as they are, so their format is fixed."""
import asyncio
from dataclasses import replace

import pytest
from online_helpers import png, text

from infoweaver.core.models import Locator
from infoweaver.online.interface import ReadArgs, StartArgs, SubmitArgs, ToolError
from infoweaver.online.provider import create


@pytest.fixture
def summary(tools, begin, events):
    """The summary of one call, whether it works or not."""
    def of(name, **arguments):
        async def go():
            run_id = await begin()
            try:
                await tools.dispatch(name, {"run_id": run_id, **arguments})
            except ToolError:
                pass
            return run_id
        return events(asyncio.run(go()))[-1]["summary"]
    return of


@pytest.fixture
def place(core):
    """Store one unit per locator for a file in a folder, and return their ids."""
    def of(*locators, size=10):
        source = core.store.add_source("some folder/guide.pdf", "application/pdf", 1)
        units = core.store.save_units(source.id, [text(str(i) * size, locator=w) for i, w in enumerate(locators)])
        return [unit.id for unit in units]
    return of


@pytest.mark.parametrize("calls, expected", [(30, "Up to 30 calls"), (1, "Up to 1 call")])
def test_start(core, events, calls, expected):
    core.settings = replace(core.settings, max_tool_calls=calls)
    run_id = asyncio.run(create(core).start(StartArgs(question="q"))).run_id
    assert events(run_id)[0]["summary"] == expected


def test_search(summary, library):
    assert summary("search", query="five minutes") == "Found 3 units"
    assert summary("search", query="five minutes", limit=1) == "Found 1 unit"


def test_degraded_search(core, summary, library):
    core.settings = replace(core.settings, base_url="")
    assert summary("search", query="kettle tea") == "Found 2 units (keywords only)"


@pytest.mark.parametrize("where, expected", [
    ({}, "guide.pdf"), ({"page": 3, "heading": "Temperature"}, "guide.pdf, page 3, Temperature"),
    ({"t_start": 7.4}, "guide.pdf, 0:07"), ({"t_start": 0, "t_end": 5}, "guide.pdf, 0:00–0:05"),
    ({"t_start": 12, "t_end": 19.9}, "guide.pdf, 0:12–0:19"), ({"t_start": 7.1, "t_end": 7.8}, "guide.pdf, 0:07"),
    ({"t_start": 3599, "t_end": 3725}, "guide.pdf, 59:59–1:02:05")])
def test_read_names_the_place(summary, place, where, expected):
    [unit_id] = place(Locator(**where))
    assert summary("read", unit_id=unit_id) == expected


@pytest.mark.parametrize("size, expected", [
    (10, "guide.pdf, page 3 · 4 units"), (4000, "guide.pdf, page 3 · 3 units · truncated"),
    (7000, "guide.pdf, page 3 · truncated")])
def test_read_counts_units_and_says_when_it_is_truncated(summary, place, size, expected):
    units = place(*(Locator(page=page) for page in range(1, 5)), size=size)
    assert summary("read", unit_id=units[2], before=2, after=1) == expected


@pytest.mark.parametrize("size, region, expected", [
    ((100, 50), None, "100×50"), ((2400, 1350), None, "2400×1350 · scaled 0.83×"),
    ((2400, 1350), [10, 20, 300, 200], "2400×1350 · region 10, 20, 300, 200"),
    ((2400, 1350), [0, 0, 2400, 1000], "2400×1350 · region 0, 0, 2400, 1000 · scaled 0.83×")])
def test_view(summary, core, size, region, expected):
    source = core.store.add_source("some folder/guide.pdf", "application/pdf", 1)
    asset = core.store.save_asset(source.id, "page", png(*size), ".png", *size, Locator(page=3))
    assert summary("view", asset_id=asset.id, region=region) == f"guide.pdf, page 3 · {expected}"


@pytest.mark.parametrize("number, expected", [(1, "Accepted 1 citation"), (3, "Accepted 3 citations")])
def test_submit(tools, begin, events, library, number, expected):
    ids = [unit.id for unit in library.units]

    async def go():
        run_id = await begin()
        for cited in (["x"], ["x", "y"]):
            await tools.submit(SubmitArgs(run_id=run_id, answer="a", citations=cited))
        await tools.read(ReadArgs(run_id=run_id, unit_id=ids[0], after=2))
        await tools.submit(SubmitArgs(run_id=run_id, answer="a", citations=ids[:number]))
        return [payload["summary"] for payload in events(run_id) if payload["tool"] == "submit"]
    assert asyncio.run(go()) == ["Rejected 1 citation", "Rejected 2 citations", expected]


def test_failed(summary):
    assert summary("read", unit_id="missing") == "Failed"
