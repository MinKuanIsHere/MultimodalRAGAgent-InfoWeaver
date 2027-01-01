import os
import socket
import time
from dataclasses import replace
from urllib.parse import quote

import pytest
from starlette.testclient import TestClient
from test_api import LineIngestor, bare_app, ingest, serving, until, write

from infoweaver.core.paths import inside, locate

MB = 1024 * 1024


@pytest.fixture
def app(settings):
    return bare_app(replace(settings, max_upload_mb=1), ingestor=lambda core: LineIngestor())


@pytest.fixture
def client(app):
    with TestClient(app, base_url="http://127.0.0.1") as client:
        yield client


def put(client, name, content, **kw):
    return client.put(f"/api/uploads/{quote(name, safe='')}", content=content, **kw)


def upload(client, name, content):
    """Upload, wait for the import and return the job."""
    response = put(client, name, content)
    assert response.status_code == 202, response.text
    path = f"/api/jobs/{response.json()['id']}"
    return until(lambda: (job := client.get(path).json())["status"] == "finished" and job)


def sources(client):
    return {s["path"]: s for s in client.get("/api/sources").json()}


def stored(settings):
    return sorted(p.name for p in settings.uploads_dir.iterdir())


def raw(client, path):
    return client.get(f"/api/sources/{sources(client)[path]['id']}/raw")


def test_health_tells_what_can_be_uploaded(client):
    assert client.get("/api/health").json()["upload"] == {"max_bytes": MB, "suffixes": [".md", ".txt"]}


@pytest.mark.parametrize("name", ["notes.txt", "會議 紀錄.TXT", "100% a?b#c.txt"])
def test_upload_is_stored_imported_and_readable(client, settings, name):
    job = upload(client, name, "one\ntwo")
    assert (job["total"], job["done"]) == (1, 1)
    source = sources(client)[f"uploads/{name}"]
    assert (source["status"], source["units"], source["size"]) == ("indexed", 2, 7)
    assert raw(client, f"uploads/{name}").text == "one\ntwo"
    assert stored(settings) == [name]
    assert list(settings.data_dir.iterdir()) == []


def test_same_name_with_other_content_gets_a_new_name(client):
    for content in ("one", "two", "three"):
        upload(client, "a.txt", content)
    assert {path: raw(client, path).text for path in sources(client)} == {
        "uploads/a.txt": "one", "uploads/a (2).txt": "two", "uploads/a (3).txt": "three"}


def test_same_name_and_content_imports_the_existing_file_again(client, settings):
    upload(client, "a.txt", "one")
    upload(client, "a.txt", "two")
    before = sources(client)
    job = upload(client, "a.txt", "two")
    after = sources(client)
    assert after["uploads/a (2).txt"].pop("import")["job_id"] == job["id"]
    before["uploads/a (2).txt"].pop("import")
    assert after == before
    assert stored(settings) == ["a (2).txt", "a.txt"]
    assert len(client.get("/api/jobs").json()) == 3


def test_a_decomposed_name_is_the_same_name(client, settings):
    upload(client, "caf\u00e9.txt", "one")
    upload(client, "cafe\u0301.txt", "one")
    assert stored(settings) == ["caf\u00e9.txt"]


@pytest.mark.parametrize("name", [
    "..", ".", "../a.txt", "sub/a.txt", "/etc/a.txt", "..\\a.txt", "C:\\a.txt", ".hidden.txt", " .txt", "a\0.txt",
    "a\n.txt", "a\x7f.txt", "a\u202etxt.txt", "\u5b57" * 90 + ".txt"])
def test_unsafe_names_are_rejected(client, settings, name):
    # Percent-encoded dots keep the client from resolving the path itself.
    response = client.put(f"/api/uploads/{quote(name, safe='').replace('.', '%2E')}", content="one")
    # The router itself does not match a line break.
    assert response.status_code == (404 if "\n" in name else 400), response.text
    assert stored(settings) == [] and sources(client) == {}


def test_a_long_chinese_name_still_fits_after_renaming(client, settings):
    name = "\u5b57" * 78 + ".txt"
    upload(client, name, "one")
    upload(client, name, "two")
    assert len(stored(settings)) == 2


@pytest.mark.parametrize("name", ["a.exe", "a", "a.txt.html"])
def test_unsupported_types_are_rejected(client, settings, name):
    response = put(client, name, "one")
    assert response.status_code == 415 and ".md .txt" in response.json()["detail"]
    assert stored(settings) == [] and sources(client) == {}


def test_empty_files_are_rejected(client, settings):
    assert put(client, "a.txt", b"").status_code == 400
    assert stored(settings) == [] and sources(client) == {}


def test_size_limit(client, settings):
    assert put(client, "over.txt", b"x" * (MB + 1)).status_code == 413
    assert put(client, "chunked.txt", iter([b"x" * MB, b"x"])).status_code == 413
    assert stored(settings) == [] and sources(client) == {}
    assert put(client, "exact.txt", b"x" * MB).status_code == 202


def test_a_wrong_content_length_does_not_hide_the_real_size(app, settings):
    """Bytes are counted, so a server that lets extra data through still stops at the limit."""
    with TestClient(app, base_url="http://127.0.0.1") as client:
        response = put(client, "a.txt", iter([b"x" * MB, b"x" * MB]), headers={"Content-Length": "3"})
        assert response.status_code == 413
        assert stored(settings) == []


def test_a_dropped_connection_leaves_nothing_behind(app, settings):
    with serving(app) as client:
        with socket.create_connection((client.base_url.host, client.base_url.port)) as connection:
            connection.sendall(b"PUT /api/uploads/a.txt HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 900000\r\n\r\n"
                               + b"x" * 300000)
            until(lambda: stored(settings))
        until(lambda: not stored(settings))
        assert sources(client) == {} and client.get("/api/jobs").json() == []
        assert put(client, "a.txt", "one").status_code == 202


def test_a_partial_file_of_a_killed_service_is_removed_at_startup(app, settings):
    with TestClient(app, base_url="http://127.0.0.1") as client:
        upload(client, "a.txt", "one")
    (settings.uploads_dir / ".upload-left").write_text("part")
    with TestClient(bare_app(settings, ingestor=lambda core: LineIngestor()), base_url="http://127.0.0.1") as client:
        assert stored(settings) == ["a.txt"]
        assert raw(client, "uploads/a.txt").text == "one"


def test_other_websites_cannot_upload(client, settings):
    evil = {"Origin": "https://attacker.example"}
    preflight = client.options("/api/uploads/a.txt", headers={**evil, "Access-Control-Request-Method": "PUT"})
    assert preflight.status_code == 405
    assert not [name for name in preflight.headers if name.startswith("access-control-")]
    assert client.post("/api/uploads/a.txt", content="one", headers=evil).status_code == 405
    rebound = put(client, "a.txt", "one", headers={"Host": "attacker.example"})
    assert rebound.status_code == 400
    assert stored(settings) == [] and sources(client) == {}


def test_upload_needs_an_ingestor(settings):
    with TestClient(bare_app(settings), base_url="http://127.0.0.1") as client:
        assert put(client, "a.txt", "one").status_code == 501
        assert client.get("/api/health").json()["upload"] is None


def test_ingest_finds_uploaded_files_again(client):
    upload(client, "a.txt", "one")
    upload(client, "b.txt", "two")
    assert ingest(client, "uploads/a.txt")["total"] == 1
    assert ingest(client, "uploads")["total"] == 2
    assert set(sources(client)) == {"uploads/a.txt", "uploads/b.txt"}


def test_an_uploads_directory_in_the_data_directory_is_never_mistaken_for_uploads(client, settings):
    write(settings, {"uploads/a.txt": "from data", "plain.txt": "one", "sub/uploads/c.txt": "fine"})
    os.symlink(settings.data_dir / "uploads", settings.data_dir / "alias")
    for path in ("uploads/a.txt", "./uploads/a.txt", "sub/../uploads", "alias", "alias/a.txt"):
        assert client.post("/api/ingest", json={"path": path}).status_code == 404, path
    upload(client, "a.txt", "from upload")
    assert ingest(client)["total"] == 2
    assert set(sources(client)) == {"plain.txt", "sub/uploads/c.txt", "uploads/a.txt"}
    assert raw(client, "uploads/a.txt").text == "from upload"


@pytest.mark.parametrize("path", ["uploads/../../infoweaver.db", "uploads/link.txt", "/state/uploads/a.txt"])
def test_upload_paths_cannot_leave_the_directory(client, settings, path):
    os.symlink(settings.state_dir / "infoweaver.db", settings.uploads_dir / "link.txt")
    assert client.post("/api/ingest", json={"path": path}).status_code == 400
    assert sources(client) == {}
    with pytest.raises(ValueError):
        inside(*locate(settings, path))


def test_the_import_runs_while_another_upload_is_in_progress(app):
    with serving(app) as client:
        with socket.create_connection((client.base_url.host, client.base_url.port)) as slow:
            slow.sendall(b"PUT /api/uploads/slow.txt HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 6\r\n\r\none")
            time.sleep(0.1)
            assert upload(client, "fast.txt", "one")["done"] == 1
            slow.sendall(b"two")
            until(lambda: "uploads/slow.txt" in sources(client))
