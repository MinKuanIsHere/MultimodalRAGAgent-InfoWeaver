import asyncio
import json
import os
import threading
import time
from contextlib import asynccontextmanager, contextmanager

import httpx
import pytest
import uvicorn
from starlette.responses import PlainTextResponse
from starlette.testclient import TestClient

from infoweaver.api.app import create_app
from infoweaver.core.models import Locator, UnitDraft
from infoweaver.offline.interface import IngestResult
from infoweaver.online.interface import ReadResult, SearchResult, StartResult, SubmitResult, ToolError


class LineIngestor:
    """One unit per line. A line saying "boom" raises, "wait" blocks."""
    suffixes = (".md", ".txt")

    async def ingest(self, ctx):
        with ctx.stage("parse") as stage:
            lines = (await asyncio.to_thread(ctx.path.read_text)).splitlines()
            stage.detail = f"{len(lines)} lines"
        if "boom" in lines:
            raise RuntimeError("cannot parse")
        if "wait" in lines:
            await asyncio.sleep(60)
        return IngestResult([UnitDraft(kind="text", text=line, origin="extracted") for line in lines], "lines")


class EchoOnline:
    def __init__(self, core):
        self.core, self.mcp, self.alive = core, PlainTextResponse("mcp here"), False

    @asynccontextmanager
    async def lifespan(self):
        self.alive = True
        yield
        self.alive = False

    async def start(self, args):
        return StartResult(run_id=self.core.store.start_run(args.question, args.agent).id, limits={"tool_calls": 3})

    async def search(self, args):
        return SearchResult(hits=[])

    async def read(self, args):
        raise ToolError("no such unit", 404)

    async def view(self, args):
        raise AssertionError

    async def submit(self, args):
        return SubmitResult(accepted=True)

    async def run_agent(self, run):
        if run.question == "crash":
            raise RuntimeError("agent broke")
        if run.question != "forget":
            self.core.store.finish_run(run.id, "answered", "done")


async def no_links(settings):
    await asyncio.Event().wait()


def bare_app(settings, ingestor=lambda core: None, online=lambda core: None, build_links=no_links):
    """An app that does not use the real providers unless a test passes its own."""
    return create_app(settings, ingestor=ingestor, online=online, build_links=build_links)


@pytest.fixture
def client(settings):
    with TestClient(bare_app(settings), base_url="http://127.0.0.1") as client:
        yield client


@pytest.fixture
def full(settings):
    app = bare_app(settings, ingestor=lambda core: LineIngestor(), online=EchoOnline)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        yield client


def until(check, timeout=5):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if value := check():
            return value
        time.sleep(0.01)
    raise AssertionError("timed out")


def write(settings, files):
    for path, content in files.items():
        target = settings.data_dir / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)


def ingest(client, path=""):
    response = client.post("/api/ingest", json={"path": path})
    assert response.status_code == 202, response.text
    job_id = response.json()["id"]
    return until(lambda: (job := client.get(f"/api/jobs/{job_id}").json())["status"] in ("finished", "failed") and job)


@pytest.mark.parametrize("key, url, models", [("", "", False), ("test-key", "", False),
                                              ("", "http://model.test/v1", True)])
def test_health_tells_whether_a_model_service_is_configured(settings, key, url, models):
    from dataclasses import replace
    with TestClient(bare_app(replace(settings, api_key=key, base_url=url)), base_url="http://127.0.0.1") as client:
        assert client.get("/api/health").json() == {
            "status": "ok", "models": models, "offline": False, "online": False, "upload": None,
            "links": True}


def test_missing_providers_answer_501(client):
    bodies = {"start": {"question": "q"}, "search": {"run_id": "r", "query": "q"},
              "read": {"run_id": "r", "unit_id": "u"}, "view": {"run_id": "r", "unit_id": "u"},
              "submit": {"run_id": "r", "answer": "a"}}
    for name, body in bodies.items():
        assert client.post(f"/api/tools/{name}", json=body).status_code == 501
    assert client.post("/api/ingest", json={"path": ""}).status_code == 501
    assert client.post("/api/runs", json={"question": "q"}).status_code == 501
    assert client.post("/mcp", json={}, follow_redirects=False).status_code == 501
    assert client.get("/api/runs").json() == []


def test_jobs_are_listed_newest_first(full, settings):
    assert full.get("/api/jobs").json() == []
    write(settings, {"a.txt": "one"})
    first, second = ingest(full), ingest(full)
    assert full.get("/api/jobs").json() == [second, first]
    events = full.app.state.core.events.list(f"job:{first['id']}")
    assert events[0].payload["created_at"] == events[-1].payload["created_at"] == first["created_at"]


def test_ingest_isolates_a_failing_file(full, settings):
    write(settings, {"a.txt": "one\ntwo", "sub/b.txt": "boom", "c.txt": "", ".hidden": "x"})
    job = ingest(full)
    assert (job["status"], job["total"], job["done"], job["failed"]) == ("finished", 3, 1, 2)
    a, c, b = full.get("/api/sources").json()
    assert (a["path"], a["status"], a["parser"], len(a["sha256"])) == ("a.txt", "indexed", "lines", 64)
    assert b["status"] == "failed" and "cannot parse" in b["error"]
    assert c["status"] == "failed" and "no content" in c["error"]
    assert [u["text"] for u in full.get(f"/api/sources/{a['id']}/units").json()] == ["one", "two"]


def test_ingest_emits_events_for_each_file(full, settings):
    write(settings, {"a.txt": "one"})
    job = ingest(full, "a.txt")
    events = full.app.state.core.events.list(f"job:{job['id']}")
    assert [e.type for e in events] == ["job.started", "source.started", "source.stage", "source.finished",
                                        "job.finished"]
    assert events[1].payload["path"] == "a.txt"
    assert events[2].payload["detail"] == "1 lines"
    assert events[3].payload["units"] == 1


def test_sources_tell_how_their_last_import_went(full, settings):
    write(settings, {"a.txt": "one", "b.txt": "boom"})
    unimported = full.app.state.core.store.add_source("c.txt", "text/plain", 1)
    job = ingest(full)
    a, b, c = full.get("/api/sources").json()
    assert set(a["import"]) == {
        "job_id", "status", "started_at", "finished_at", "ms", "stages", "model_calls", "failed_calls", "cached",
        "input_tokens", "output_tokens", "unreported_calls"}
    assert (a["import"]["job_id"], a["import"]["status"], a["import"]["model_calls"]) == (job["id"], "indexed", 0)
    assert set(a["import"]["stages"]) == {"parse", "describe", "index"} and a["import"]["stages"]["index"] is None
    assert b["import"]["status"] == "failed" and b["import"]["cached"] == 0
    assert (c["id"], c["import"]) == (unimported.id, None)
    for source in (a, b, c):
        assert full.get(f"/api/sources/{source['id']}").json() == source


def test_failed_reimport_keeps_the_previous_units(full, settings):
    write(settings, {"a.txt": "one"})
    ingest(full)
    write(settings, {"a.txt": "boom"})
    ingest(full)
    [source] = full.get("/api/sources").json()
    assert (source["status"], source["units"]) == ("failed", 1)
    assert [u["text"] for u in full.get(f"/api/sources/{source['id']}/units").json()] == ["one"]


def test_shutdown_during_import_does_not_leave_a_file_in_parsing(settings):
    write(settings, {"a.txt": "wait"})
    app = bare_app(settings, ingestor=lambda core: LineIngestor())
    with TestClient(app, base_url="http://127.0.0.1") as client:
        job_id = client.post("/api/ingest", json={"path": ""}).json()["id"]
        until(lambda: client.get("/api/sources").json()[0]["status"] == "parsing")
    with TestClient(bare_app(settings), base_url="http://127.0.0.1") as client:
        assert client.get("/api/sources").json()[0]["status"] == "failed"
        assert client.get(f"/api/jobs/{job_id}").json()["status"] == "failed"


@pytest.mark.parametrize("path, status", [
    ("..", 400), ("../state", 400), ("/etc/passwd", 400), ("sub/../../state", 400), ("link", 400), ("a\0b", 400),
    ("missing.txt", 404)])
def test_ingest_rejects_paths_outside_the_data_directory(full, settings, path, status):
    os.symlink(settings.state_dir, settings.data_dir / "link")
    assert full.post("/api/ingest", json={"path": path}).status_code == status
    assert full.get("/api/sources").json() == []


def test_directory_scan_skips_links_that_leave_the_data_directory(full, settings):
    write(settings, {"a.txt": "one"})
    (settings.state_dir / "secret.txt").write_text("secret")
    os.symlink(settings.state_dir / "secret.txt", settings.data_dir / "link.txt")
    assert ingest(full)["total"] == 1


def test_raw_and_assets_only_serve_registered_files(client, settings):
    write(settings, {"a.txt": "0123456789", "other.txt": "x"})
    store = client.app.state.core.store
    source = store.add_source("a.txt", "text/plain", 10)
    asset = store.save_asset(source.id, "image", b"\x89PNG", ".png", 1, 1)
    assert client.get(f"/api/sources/{source.id}/raw").text == "0123456789"
    part = client.get(f"/api/sources/{source.id}/raw", headers={"Range": "bytes=2-4"})
    assert (part.status_code, part.text) == (206, "234")
    image = client.get(f"/api/assets/{asset.id}")
    assert (image.content, image.headers["content-type"]) == (b"\x89PNG", "image/png")
    for path in ("sources/other.txt/raw", "sources/..%2f..%2fetc%2fpasswd/raw", "assets/..%2finfoweaver.db"):
        assert client.get(f"/api/{path}").status_code == 404


def test_registered_path_that_now_leaves_the_directory_is_not_served(client, settings):
    (settings.state_dir / "secret.txt").write_text("secret")
    os.symlink(settings.state_dir / "secret.txt", settings.data_dir / "a.txt")
    store = client.app.state.core.store
    for path in ("a.txt", "../state/secret.txt"):
        source = store.add_source(path, "text/plain", 1)
        assert client.get(f"/api/sources/{source.id}/raw").status_code == 404


def test_active_content_is_served_as_plain_text(client, settings):
    write(settings, {"a.html": "<script>1</script>"})
    source = client.app.state.core.store.add_source("a.html", "text/html", 1)
    response = client.get(f"/api/sources/{source.id}/raw")
    assert response.headers["content-type"].startswith("text/plain")
    assert response.headers["x-content-type-options"] == "nosniff"


def test_other_hosts_are_rejected(client):
    assert client.get("/api/health", headers={"Host": "attacker.example"}).status_code == 400


def test_markdown_links_every_unit_to_its_place(client):
    store = client.app.state.core.store
    source = store.add_source("a.pdf", "application/pdf", 1)
    asset = store.save_asset(source.id, "page", b"\x89PNG", ".png", 1, 1)
    store.save_units(source.id, [
        UnitDraft(kind="text", text="Hello", origin="extracted", locator=Locator(page=1)),
        UnitDraft(kind="page", text="A page", origin="vlm", locator=Locator(page=2), asset_id=asset.id)])
    response = client.get(f"/api/sources/{source.id}/markdown")
    assert response.headers["content-type"].startswith("text/markdown")
    assert response.text == (f'<!-- {source.id}-1 {{"page":1}} -->\nHello\n\n'
                             f'<!-- {source.id}-2 {{"page":2}} -->\n![page](/api/assets/{asset.id})\n\nA page\n')


@pytest.mark.parametrize("path", ["sources/x", "sources/x/units", "sources/x/markdown", "sources/x/raw", "assets/x",
                                  "jobs/x", "runs/x", "runs/x/export", "events?stream=run:x"])
def test_unknown_ids_answer_404(client, path):
    assert client.get(f"/api/{path}").status_code == 404


def test_tools_validate_arguments_and_report_errors(full):
    run_id = full.post("/api/tools/start", json={"question": "q", "agent": "codex"}).json()["run_id"]
    assert full.get(f"/api/runs/{run_id}").json()["agent"] == "codex"
    assert full.post("/api/tools/search", json={"run_id": run_id, "query": "q"}).json() == {"hits": []}
    assert full.post("/api/tools/search", json={"run_id": run_id, "query": "q", "limit": 0}).status_code == 422
    error = full.post("/api/tools/read", json={"run_id": run_id, "unit_id": "x"})
    assert (error.status_code, error.json()) == (404, {"detail": "no such unit"})
    assert full.post("/api/tools/other", json={}).status_code in (404, 405)


def test_mcp_is_served_with_and_without_a_trailing_slash(full):
    for path in ("/mcp", "/mcp/"):
        assert full.post(path, follow_redirects=False).text == "mcp here"


@pytest.mark.parametrize("question, status", [("fine", "answered"), ("crash", "failed"), ("forget", "failed")])
def test_builtin_run_always_ends(full, question, status):
    run = full.post("/api/runs", json={"question": question})
    assert run.status_code == 202 and run.json()["status"] == "running"
    path = f"/api/runs/{run.json()['id']}"
    done = until(lambda: (r := full.get(path).json())["status"] != "running" and r)
    assert done["status"] == status


def test_export_contains_everything_needed_for_replay(client):
    store, events = client.app.state.core.store, client.app.state.core.events
    source = store.add_source("a.png", "image/png", 1)
    asset = store.save_asset(source.id, "image", b"\x89PNG", ".png", 2, 1)
    cited, seen, _ = store.save_units(source.id, [
        UnitDraft(kind="image", text=t, origin="vlm", asset_id=asset.id) for t in ("cited", "seen", "unused")])
    run = store.start_run("q", "other")
    events.emit(f"run:{run.id}", "tool.returned", {"call_id": "1", "tool": "view", "ms": 1, "summary": "",
                                                   "unit_ids": [seen.id], "asset_ids": [asset.id], "error": None})
    store.finish_run(run.id, "answered", "a", [cited.id])
    export = client.get(f"/api/runs/{run.id}/export").json()
    assert set(export) == {"run", "events", "units", "sources", "assets"}
    assert export["run"]["citations"] == [cited.id]
    assert [e["type"] for e in export["events"]] == ["run.started", "tool.returned", "run.finished"]
    assert [u["id"] for u in export["units"]] == [cited.id, seen.id]
    assert [s["id"] for s in export["sources"]] == [source.id]
    [image] = export["assets"]
    assert image["id"] == asset.id and image["data_url"] == "data:image/png;base64,iVBORw=="


def test_model_calls_with_and_without_thinking_are_exported_as_they_are(client):
    """Runs from before the field existed have no `thinking`, and get none."""
    store, events = client.app.state.core.store, client.app.state.core.events
    run = store.start_run("q", "builtin")
    old = {"purpose": "agent", "model": "m", "ms": 1, "input_tokens": 2, "output_tokens": 3, "error": None}
    new = {**old, "thinking": "Search first.", "thinking_truncated": False}
    for payload in (old, new):
        events.emit(f"run:{run.id}", "model.called", payload)
    store.finish_run(run.id, "answered", "a")
    export = client.get(f"/api/runs/{run.id}/export").json()
    assert [e["payload"] for e in export["events"] if e["type"] == "model.called"] == [old, new]
    assert export["run"]["usage"] == {"tool_calls": 0, "model_calls": 2, "input_tokens": 4, "output_tokens": 6}


@contextmanager
def serving(app):
    """A real server, because the test client cannot drop a connection halfway."""
    server = uvicorn.Server(uvicorn.Config(app, port=0, log_level="error", timeout_graceful_shutdown=1))
    thread = threading.Thread(target=server.run)
    thread.start()
    until(lambda: server.started)
    port = server.servers[0].sockets[0].getsockname()[1]
    try:
        with httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=5) as client:
            yield client
    finally:
        server.should_exit = True
        thread.join()


@pytest.fixture
def live(settings):
    app = bare_app(settings)
    with serving(app) as client:
        yield client, app.state.core


def read_events(client, stream, n, headers=None):
    """Read `n` events, then drop the connection."""
    got, current = [], {}
    with client.stream("GET", f"/api/events?stream={stream}", headers=headers or {}) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        for line in response.iter_lines():
            if line and not line.startswith(":"):
                name, _, value = line.partition(": ")
                current[name] = value
            elif current:
                got.append(current)
                current = {}
                if len(got) == n:
                    return got


def test_event_stream_resumes_after_a_dropped_connection(live):
    client, core = live
    run = core.store.start_run("問題", "other")
    stream = f"run:{run.id}"

    def emit(n):
        for i in range(n):
            core.events.emit(stream, "tool.called", {"call_id": str(i), "tool": "read", "args": {}})

    emit(4)
    first = read_events(client, stream, 2)
    emit(3)
    later = threading.Timer(0.2, core.store.finish_run, (run.id, "answered", "a"))
    later.start()
    rest = read_events(client, stream, 7, {"Last-Event-ID": first[-1]["id"]})
    later.join()
    assert [json.loads(e["data"]) for e in first + rest] == [e.model_dump() for e in core.events.list(stream)]
    assert [int(e["id"]) for e in first + rest] == [e.seq for e in core.events.list(stream)]
    assert set(first[0]) == {"id", "data"}


def test_invalid_event_id_and_stream_are_rejected(live):
    client, core = live
    run = core.store.start_run("q", "other")
    assert client.get(f"/api/events?stream=run:{run.id}", headers={"Last-Event-ID": "x"}).status_code == 422
    assert client.get("/api/events?stream=nonsense").status_code == 422
