"""The MCP server and the HTTP API, on a real local server."""
import asyncio
import base64
import json
import threading
import time

import httpx
import pytest
import uvicorn
from mcp import Client
from online_helpers import png, text

from infoweaver.api.app import create_app
from infoweaver.core.models import Locator
from infoweaver.online import provider
from infoweaver.online.guide import GUIDE


@pytest.fixture
def server(settings):
    app = create_app(settings, ingestor=lambda core: None, online=provider.create)
    store = app.state.core.store
    source = store.add_source("manual.pdf", "application/pdf", 1)
    page = store.save_asset(source.id, "page", png(), ".png", 100, 50, Locator(page=1))
    units = store.save_units(source.id, [
        text("The red kettle holds two litres.", asset_id=page.id, locator=Locator(page=1)), text("Unrelated.")])
    running = uvicorn.Server(uvicorn.Config(app, port=0, log_level="error", timeout_graceful_shutdown=1))
    thread = threading.Thread(target=running.run)
    thread.start()
    while not running.started:
        time.sleep(0.01)
    port = running.servers[0].sockets[0].getsockname()[1]
    yield f"http://127.0.0.1:{port}", app.state.core, units
    running.should_exit = True
    thread.join()


def steps(run_id, unit):
    return [("search", {"run_id": run_id, "query": "red kettle"}), ("read", {"run_id": run_id, "unit_id": unit.id}),
            ("view", {"run_id": run_id, "unit_id": unit.id, "region": [10, 10, 500, 20]}),
            ("submit", {"run_id": run_id, "answer": "Two litres.", "citations": [unit.id]})]


def test_mcp_and_http_give_the_same_results(server):
    url, core, (unit, _) = server

    async def over_mcp():
        results = []
        async with Client(f"{url}/mcp") as client:
            names = [tool.name for tool in (await client.list_tools()).tools]
            started = await client.call_tool("start", {"question": "q", "agent": "codex"})
            run_id = json.loads(started.content[0].text)["run_id"]
            for name, arguments in steps(run_id, unit):
                result = await client.call_tool(name, arguments)
                assert not result.is_error, result.content
                value = json.loads(result.content[0].text)
                if name == "view":
                    value["data"] = result.content[1].data
                    assert result.content[1].mime_type == value["media_type"]
                results.append(value)
        return names, run_id, results

    names, run_id, by_mcp = asyncio.run(over_mcp())
    assert names == ["start", "search", "read", "view", "submit"]
    with httpx.Client(base_url=url) as http:
        other = http.post("/api/tools/start", json={"question": "q", "agent": "codex"}).json()["run_id"]
        by_http = [http.post(f"/api/tools/{name}", json=arguments).json() for name, arguments in steps(other, unit)]
    assert by_mcp == by_http
    assert by_mcp[2]["region"] == [10, 10, 90, 20] and base64.b64decode(by_mcp[2]["data"]).startswith(b"\x89PNG")
    first, second = core.store.run(run_id), core.store.run(other)
    assert first.status == second.status == "answered" and first.citations == second.citations

    def trace(run):
        return [(e.type, e.payload.get("tool"), e.payload.get("unit_ids"), e.payload.get("summary"))
                for e in core.events.list(f"run:{run}")]
    assert trace(run_id) == trace(other)


def test_mcp_clients_receive_the_whole_guide(server):
    async def main():
        async with Client(f"{server[0]}/mcp") as client:
            return client.instructions
    assert asyncio.run(main()).startswith(GUIDE)


def test_tool_errors_reach_the_mcp_client_as_text(server):
    url, core, (unit, _) = server

    async def go():
        async with Client(f"{url}/mcp") as client:
            started = await client.call_tool("start", {"question": "q"})
            run_id = json.loads(started.content[0].text)["run_id"]
            return run_id, await client.call_tool("view", {"run_id": run_id, "unit_id": unit.id,
                                                           "region": [0.1, 0.1, 0.5, 0.5]})
    run_id, result = asyncio.run(go())
    assert result.is_error and "not normalized" in result.content[0].text
    assert "not normalized" in core.events.list(f"run:{run_id}")[-1].payload["error"]


def test_a_run_continues_after_the_client_reconnects(server):
    url, core, (unit, _) = server

    async def session(calls):
        async with Client(f"{url}/mcp") as client:
            return [await client.call_tool(name, arguments) for name, arguments in calls]

    [started] = asyncio.run(session([("start", {"question": "q"})]))
    run_id = json.loads(started.content[0].text)["run_id"]
    _, read, _, submit = steps(run_id, unit)
    asyncio.run(session([read]))
    saved = core.events.list(f"run:{run_id}")
    [result] = asyncio.run(session([submit]))
    assert json.loads(result.content[0].text)["accepted"]
    assert core.events.list(f"run:{run_id}")[:len(saved)] == saved


def test_the_http_api_explains_a_malformed_region(server):
    url, core, (unit, _) = server
    run = core.store.start_run("q", "other")
    response = httpx.post(f"{url}/api/tools/view", json={"run_id": run.id, "unit_id": unit.id,
                                                         "region": [0.1, 0.1, 0.5, 0.5]})
    assert response.status_code == 422 and "not normalized" in response.text


def test_other_hosts_and_origins_cannot_use_mcp(server):
    url, _, _ = server
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    accept = {"Accept": "application/json, text/event-stream"}
    assert httpx.post(f"{url}/mcp", json=body, headers={**accept, "Host": "attacker.example"}).status_code == 400
    assert httpx.post(f"{url}/mcp", json=body, headers={**accept, "Origin": "http://attacker.example"}
                      ).status_code == 403
