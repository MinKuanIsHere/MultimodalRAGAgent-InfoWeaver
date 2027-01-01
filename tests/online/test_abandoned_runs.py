import asyncio
from datetime import UTC, datetime, timedelta

import pytest

from infoweaver.online import provider
from infoweaver.online.interface import ReadArgs, ToolError


def later(minutes):
    return datetime.now(UTC) + timedelta(minutes=minutes)


def test_a_run_without_calls_for_30_minutes_fails_with_a_reason(tools, core, library, begin, events):
    async def go():
        run_id = await begin()
        await tools.read(ReadArgs(run_id=run_id, unit_id=library.units[0].id))
        tools.end_abandoned_runs(later(29))
        assert core.store.run(run_id).status == "running"
        tools.end_abandoned_runs(later(31))
        with pytest.raises(ToolError, match="has ended"):
            await tools.read(ReadArgs(run_id=run_id, unit_id=library.units[0].id))
        return run_id
    run_id = asyncio.run(go())
    run = core.store.run(run_id)
    assert run.status == "failed" and "no tool was called for 30 minutes" in run.answer
    assert len(events(run_id, "tool.called")) == 3 and run.finished_at


def test_a_call_restarts_the_clock(tools, core, library, begin):
    """Only the run that stayed quiet ends, although both started long ago."""
    async def go():
        quiet, active = await begin(), await begin()
        with core.db.write() as db:
            db.execute("UPDATE events SET ts = '2020-01-01T00:00:00.000Z'")
        await tools.read(ReadArgs(run_id=active, unit_id=library.units[0].id))
        tools.end_abandoned_runs()
        return core.store.run(quiet).status, core.store.run(active).status
    assert asyncio.run(go()) == ("failed", "running")


def test_ended_runs_are_left_alone(tools, core, begin):
    async def go():
        run_id = await begin()
        return core.store.finish_run(run_id, "insufficient", "Not in the files.")
    run = asyncio.run(go())
    tools.end_abandoned_runs(later(60))
    assert core.store.run(run.id) == run


def test_the_service_checks_by_itself_and_survives_an_error(tools, core, begin, monkeypatch):
    monkeypatch.setattr(provider, "SWEEP_EVERY", 0.01)
    check, calls = tools.end_abandoned_runs, []

    def flaky():
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("database is busy")
        check(later(31))
    monkeypatch.setattr(tools, "end_abandoned_runs", flaky)

    async def go():
        run_id = await begin()
        async with tools.lifespan():
            await asyncio.sleep(0.2)
        return core.store.run(run_id).status
    assert asyncio.run(go()) == "failed"
