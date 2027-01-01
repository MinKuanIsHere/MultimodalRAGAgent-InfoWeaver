"""Links are made in the background after imports, and the API shows them."""
import asyncio
import dataclasses
import json

import pytest
from starlette.testclient import TestClient
from test_api import LineIngestor, bare_app, ingest, until, write

from infoweaver.api.links import LinkKeeper, build_in_process
from infoweaver.core import Core
from infoweaver.core.models import Link, LinkEnd


class FakeBuild:
    """Links the first two files. `hold` keeps it busy until released, `error` makes it fail."""

    def __init__(self):
        self.calls, self.hold, self.error, self.store = 0, False, None, None

    async def __call__(self, settings):
        self.calls += 1
        ends = [LinkEnd(source_id=s.id, unit_id=self.store.units(s.id)[0].id, evidence="x")
                for s in self.store.sources() if s.units][:2]
        while self.hold:
            await asyncio.sleep(0.005)
        if self.error:
            raise RuntimeError(self.error)
        self.store.save_links([Link(type="same_name", ends=tuple(ends), reason="r", strength=0.5)] if len(ends) == 2 else [])
        return {"files": len(self.store.sources()), "links": len(self.store.links()), "other": "not shown"}


@pytest.fixture
def build():
    return FakeBuild()


@pytest.fixture
def start(settings, build):
    """A service with the fake build. Leaving the block stops it."""
    def make(**options):
        app = bare_app(dataclasses.replace(settings, **options), ingestor=lambda core: LineIngestor(), build_links=build)
        build.store = app.state.core.store
        return TestClient(app, base_url="http://127.0.0.1")
    return make


def finished(client, job):
    """The payloads of `links.finished` in a job, waiting for the first one."""
    def find():
        return [e.payload for e in client.app.state.core.events.list(f"job:{job['id']}") if e.type == "links.finished"]
    return until(find) or []


def test_an_import_is_followed_by_links(start, build, settings):
    write(settings, {"a.txt": "one", "b.txt": "two", "c.txt": "boom"})
    with start() as client:
        assert client.get("/api/health").json()["links"] is True and client.get("/api/links").json() == []
        job = ingest(client)
        [result] = finished(client, job)
        assert result == {"files": 3, "links": 1, "ms": result["ms"], "error": None} and result["ms"] >= 0
        types = [e.type for e in client.app.state.core.events.list(f"job:{job['id']}")]
        assert types[-2:] == ["job.finished", "links.finished"]
        a, b, c = client.get("/api/sources").json()
        [link] = client.get("/api/links").json()
        assert set(link) == {"id", "type", "directed", "reason", "strength", "ends"}
        assert [end["source_id"] for end in link["ends"]] == [a["id"], b["id"]]
        assert set(link["ends"][0]) == {"source_id", "unit_id", "evidence"}
        assert client.get(f"/api/sources/{a['id']}/links").json() == [link]
        assert client.get(f"/api/sources/{c['id']}/links").json() == []
        assert client.get("/api/sources/missing/links").status_code == 404


def test_a_failure_is_recorded_and_changes_neither_the_import_nor_the_last_links(start, build, settings):
    write(settings, {"a.txt": "one", "b.txt": "two"})
    with start() as client:
        finished(client, ingest(client))
        before = client.get("/api/links").json()
        build.error = "No memory."
        job = ingest(client)
        [result] = finished(client, job)
        assert result == {"files": None, "links": None, "ms": result["ms"], "error": "RuntimeError: No memory."}
        assert client.get(f"/api/jobs/{job['id']}").json()["status"] == "finished"
        assert {s["status"] for s in client.get("/api/sources").json()} == {"indexed"}
        assert client.get("/api/links").json() == before and before
        # The next import tries again.
        build.error = None
        assert finished(client, ingest(client))[0]["error"] is None


def test_an_import_during_a_build_is_linked_after_it(start, build, settings):
    write(settings, {"a.txt": "one"})
    with start() as client:
        build.hold = True
        first = ingest(client)
        assert until(lambda: build.calls == 1)
        write(settings, {"b.txt": "two"})
        second = ingest(client)
        assert client.get("/api/links").json() == []
        build.hold = False
        assert finished(client, second)[0]["links"] == 1
        assert finished(client, first)[0]["links"] == 0 and build.calls == 2


def test_replaced_units_are_left_out_until_the_links_are_ready(start, build, settings):
    write(settings, {"a.txt": "one", "b.txt": "two"})
    with start() as client:
        finished(client, ingest(client))
        assert len(client.get("/api/links").json()) == 1
        build.hold = True
        write(settings, {"a.txt": "other"})
        job = ingest(client)
        assert client.get("/api/links").json() == []
        build.hold = False
        finished(client, job)
        assert len(client.get("/api/links").json()) == 1


def test_waiting_jobs_are_linked_together(start, build, settings):
    write(settings, {"a.txt": "one", "b.txt": "two", "c.txt": "three"})
    with start() as client:
        jobs = [client.post("/api/ingest", json={"path": name}).json() for name in ("a.txt", "b.txt", "c.txt")]
        finished(client, jobs[-1])
        events = client.app.state.core.events
        linked = [job for job in jobs if any(e.type == "links.finished" for e in events.list(f"job:{job['id']}"))]
        assert linked[-1] == jobs[-1] and build.calls == len(linked) <= 3
        assert len(client.get("/api/links").json()) == 1


def test_a_build_stopped_with_the_service_is_made_up_for(start, build, settings):
    write(settings, {"a.txt": "one", "b.txt": "two"})
    with start() as client:
        build.hold = True
        job = ingest(client)
        assert until(lambda: build.calls == 1)
    build.hold = False
    with start() as client:
        assert finished(client, job)[0]["links"] == 1
        assert client.get(f"/api/jobs/{job['id']}").json() == job and job["status"] == "finished"
        assert [e.type for e in client.app.state.core.events.list(f"job:{job['id']}")].count("job.finished") == 1
    with start() as client:
        assert len(client.get("/api/links").json()) == 1
    assert build.calls == 2  # The third start found nothing to do.


def test_links_that_are_off_are_neither_made_nor_shown(start, build, settings):
    write(settings, {"a.txt": "one", "b.txt": "two"})
    with start() as client:
        finished(client, ingest(client))
        source = client.get("/api/sources").json()[0]["id"]
    with start(links=False) as client:
        ingest(client)
        assert client.get("/api/health").json()["links"] is False
        assert client.get("/api/links").json() == client.get(f"/api/sources/{source}/links").json() == []
        assert build.calls == 1
    with start() as client:  # On again: the import in between is linked now.
        assert until(lambda: build.calls == 2)


# --- the real program

def test_the_service_runs_the_program(settings):
    write(settings, {"plan.txt": "See lamp.txt.", "lamp.txt": "A lamp."})
    app = bare_app(settings, ingestor=lambda core: LineIngestor(), build_links=build_in_process)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        job = ingest(client)
        result = until(lambda: finished(client, job), 30)
        assert [(r["files"], r["links"], r["error"]) for r in result] == [(2, 1, None)]
        [link] = client.get("/api/links").json()
        assert (link["type"], link["directed"]) == ("mentions", True)
        print(json.dumps(link))


def test_a_program_that_cannot_work_gives_its_reason(settings):
    core = Core(settings)
    job = core.store.create_job([])
    core.store.finish_job(job.id, "finished")
    (settings.state_dir / "link-cache").write_text("in the way")

    async def work():
        keeper = asyncio.create_task(LinkKeeper(core, build_in_process).run())
        while (event := core.events.list(f"job:{job.id}")[-1]).type != "links.finished":
            await asyncio.sleep(0.05)
        keeper.cancel()
        return event.payload
    assert "FileExistsError" in asyncio.run(asyncio.wait_for(work(), 30))["error"]
    core.close()


def test_stopping_ends_the_program(settings):
    Core(settings).close()

    async def work():
        task = asyncio.create_task(build_in_process(settings))
        await asyncio.sleep(0.3)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 5)
    asyncio.run(work())
