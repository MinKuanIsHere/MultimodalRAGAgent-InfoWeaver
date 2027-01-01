"""The import record of each source, built from hand-written events."""
import json

import pytest

from infoweaver.core.store import INTERRUPTED

UNKNOWN = dict.fromkeys(
    ("model_calls", "failed_calls", "cached", "input_tokens", "output_tokens", "unreported_calls"))


class Log:
    """Writes events at chosen times, given in milliseconds."""

    def __init__(self, core, job="job1", total=2):
        self.core, self.stream = core, f"job:{job}"
        self.add(0, "job.started", {"id": job, "total": total})

    def add(self, at, kind, payload):
        ts = f"2026-01-01T00:00:{at // 1000:02}.{at % 1000:03}Z"
        with self.core.db.write() as db:
            db.execute("INSERT INTO events (stream, ts, type, payload) VALUES (?, ?, ?, ?)",
                       (self.stream, ts, kind, json.dumps(payload)))

    def start(self, at, source="a"):
        self.add(at, "source.started", {"source_id": source, "path": source})

    def stage(self, at, name, ms, source="a"):
        self.add(at, "source.stage", {"source_id": source, "stage": name, "ms": ms, "detail": None})

    def call(self, at, source="a", tokens=(10, 1), error=None):
        label = {"source_id": source} if source else {}
        self.add(at, "model.called", {"purpose": "p", "model": "m", "ms": 1, "input_tokens": tokens[0],
                                      "output_tokens": tokens[1], "error": error, **label})

    def finish(self, at, source="a", status="indexed", error=None, **extra):
        self.add(at, "source.finished", {"source_id": source, "status": status, "units": 1, "assets": 0,
                                         "error": error, **extra})


def record(core, source="a"):
    found = core.imports.latest().get(source)
    return found and found.model_dump()


def counts(core, source="a"):
    return {name: record(core, source)[name] for name in UNKNOWN}


def test_a_source_without_an_import_has_no_record(core):
    assert core.imports.latest() == {}


def test_all_fields_of_a_finished_import(core):
    log = Log(core)
    log.start(1000)
    log.stage(1200, "parse", 150)
    log.call(1800)
    log.stage(1900, "describe", 690)
    log.finish(2500, status="partial", cached=3)
    assert record(core) == {
        "job_id": "job1", "status": "partial", "started_at": "2026-01-01T00:00:01.000Z",
        "finished_at": "2026-01-01T00:00:02.500Z", "ms": 1500,
        "stages": {"parse": 150, "describe": 690, "index": None}, "model_calls": 1, "failed_calls": 0, "cached": 3,
        "input_tokens": 10, "output_tokens": 1, "unreported_calls": 0}


def test_parts_of_a_stage_that_overlap_are_counted_once(core):
    log = Log(core)
    log.start(0)
    log.stage(3000, "describe", 2000)
    log.stage(4000, "describe", 2500)
    log.stage(9000, "describe", 1000)
    log.finish(9000, cached=0)
    assert record(core)["stages"]["describe"] == 4000


def test_simultaneous_sources_do_not_mix(core):
    log = Log(core)
    log.start(0, "a")
    log.start(0, "b")
    log.call(1, "a", (5, 1))
    log.call(2, "b", (100, 20))
    log.call(3, "a", (7, 1))
    log.finish(4, "b", cached=0)
    log.finish(5, "a", cached=1)
    assert [counts(core, s)["input_tokens"] for s in "ab"] == [12, 100]
    assert [counts(core, s)["model_calls"] for s in "ab"] == [2, 1]


def test_failed_calls_and_missing_usage(core):
    log = Log(core)
    log.start(0)
    log.call(1, tokens=(None, None), error="HTTP 503")
    log.call(2, tokens=(4, 2), error="refused")
    log.call(3, tokens=(6, None))
    log.finish(4, cached=0)
    assert counts(core) == {"model_calls": 3, "failed_calls": 2, "cached": 0, "input_tokens": 10,
                            "output_tokens": 2, "unreported_calls": 1}


def test_tokens_are_unknown_when_no_call_reported_them(core):
    log = Log(core)
    log.start(0)
    log.call(1, tokens=(None, None))
    log.finish(2, cached=0)
    assert counts(core) == {"model_calls": 1, "failed_calls": 0, "cached": 0, "input_tokens": None,
                            "output_tokens": None, "unreported_calls": 1}


def test_no_model_calls_is_zero(core):
    log = Log(core)
    log.start(0)
    log.finish(1, cached=0)
    assert counts(core) == dict.fromkeys(UNKNOWN, 0)


def test_a_running_import_shows_the_last_finished_one(core):
    log = Log(core)
    log.start(0)
    log.call(1)
    log.finish(2, cached=0)
    before = record(core)
    again = Log(core, "job2")
    again.start(5000)
    again.stage(5001, "parse", 1)
    again.call(5002)
    assert record(core) == before
    again.finish(6000, status="failed", error="broken", cached=0)
    assert (record(core)["job_id"], record(core)["status"], record(core)["ms"]) == ("job2", "failed", 1000)


def test_an_interrupted_attempt_is_not_counted(core):
    log = Log(core)
    log.start(0)
    log.stage(1, "parse", 1)
    log.call(2)
    log.finish(9000, status="failed", error=INTERRUPTED)
    assert record(core) is None
    log.start(10000)
    log.call(10001)
    log.finish(11000, cached=0)
    assert record(core)["ms"] == 1000 and record(core)["stages"]["parse"] is None
    assert counts(core)["model_calls"] == 1


def test_an_interruption_keeps_the_last_finished_import(core):
    log = Log(core)
    log.start(0)
    log.finish(1, cached=0)
    before = record(core)
    log.start(2)
    log.finish(3, status="failed", error=INTERRUPTED)
    assert record(core) == before


def test_old_records_do_not_guess_the_calls(core):
    log = Log(core, total=2)
    for source in "ab":
        log.start(0, source)
    log.stage(1, "parse", 1)
    log.call(2, source=None)
    for source in "ab":
        log.finish(3, source)
    assert counts(core, "a") == counts(core, "b") == UNKNOWN
    assert record(core)["ms"] == 3 and record(core)["stages"]["parse"] == 1


def test_old_record_of_a_job_with_one_source_uses_the_calls_of_the_job(core):
    log = Log(core, total=1)
    log.start(0)
    log.call(1, source=None)
    log.call(2, source=None, tokens=(None, None), error="HTTP 503")
    log.finish(3)
    assert counts(core) == {"model_calls": 2, "failed_calls": 1, "cached": None, "input_tokens": 10,
                            "output_tokens": 1, "unreported_calls": 1}


def test_only_new_events_are_read_again(core, monkeypatch):
    log = Log(core)
    log.start(0)
    log.finish(1, cached=0)
    core.imports.latest()
    run = core.store.start_run("q", "other")
    parsed = []
    monkeypatch.setattr("infoweaver.core.imports.json.loads", lambda text: parsed.append(text) or json.JSONDecoder().decode(text))
    core.imports.latest()
    assert parsed == [], "events of runs are not needed"
    log.start(2)
    core.imports.latest()
    core.imports.latest()
    assert len(parsed) == 1
    core.store.finish_run(run.id, "failed")


@pytest.mark.parametrize("missing", ["job.started", "source.started"])
def test_incomplete_history_is_not_an_error(core, missing):
    log = Log(core)
    if missing == "job.started":
        with core.db.write() as db:
            db.execute("DELETE FROM events")
        log.start(0)
        log.call(1, source=None)
        log.finish(2)
        assert counts(core) == UNKNOWN
    else:
        log.stage(1, "parse", 1)
        log.call(1)
        log.finish(2, cached=0)
        assert record(core) is None
