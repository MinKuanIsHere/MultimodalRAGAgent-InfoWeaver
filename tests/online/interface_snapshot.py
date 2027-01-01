"""Prints what an agent sees of the tools: descriptions, schemas, and results on a small made-up library.

    docker run … -v <older checkout>/infoweaver:/app/infoweaver:ro … python -m tests.online.interface_snapshot

`tests/online/interface_without_links.json` was made this way from the last version without links, so this file only
uses what that version has too. A test compares the tools with `LINKS=off` with it.
"""
import asyncio
import json
import tempfile
from pathlib import Path

from mcp.types import CallToolRequestParams

from infoweaver.core import Core
from infoweaver.core.config import Settings
from infoweaver.core.models import Locator, UnitDraft
from infoweaver.online import agent, mcp_server
from infoweaver.online.tools import Tools


def _text(text: str, page: int) -> UnitDraft:
    return UnitDraft(kind="text", text=text, origin="extracted", locator=Locator(page=page, heading="Kettles"))


async def _snapshot(core: Core, prepare) -> dict:
    store = core.store
    manual = store.add_source("manual.pdf", "application/pdf", 1)
    units = store.save_units(manual.id, [_text("The red kettle holds two litres.", 1), _text("Pour after five minutes.", 1),
                                         _text("x" * 7000, 2), _text("y" * 7000, 3)])
    other = store.add_source("notes.txt", "text/plain", 1)
    notes = store.save_units(other.id, [UnitDraft(kind="text", text="The red kettle is in manual.pdf.", origin="extracted")])
    prepare(core, units, notes)
    tools = Tools(core)
    server = mcp_server.create_server(tools)
    listed = await _handler(server, "tools/list")(None, None)
    run_id = (await tools.dispatch("start", {"question": "How large is the red kettle?"})).run_id
    results = []
    first = units[0].id
    for name, arguments in (
            ("search", {"query": "kettle"}), ("read", {"unit_id": first}), ("read", {"unit_id": first, "after": 3}),
            ("read", {"unit_id": units[3].id, "before": 2}), ("read", {"unit_id": "missing"}),
            ("read", {"unit_id": first, "related": 1}), ("read", {"unit_id": first, "after": 50}),
            ("view", {"unit_id": first}), ("measure", {}),
            ("submit", {"answer": f"Two litres [{units[3].id}] [nope00000000-1].", "citations": [first]}),
            ("submit", {"answer": f"Two litres [{first}]."})):
        called = await _handler(server, "tools/call")(None, CallToolRequestParams(
            name=name, arguments={**arguments, "run_id": run_id}))
        results.append({"tool": name, "arguments": arguments, "error": bool(called.is_error),
                        "text": [part.text for part in called.content]})
    events = [{key: value for key, value in event.payload.items() if key not in ("ms", "call_id")}
              for event in core.events.list(f"run:{run_id}") if event.type.startswith("tool.")]
    return json.loads(json.dumps({
        "instructions": server.instructions, "listed": [tool.model_dump(mode="json") for tool in listed.tools],
        "offered": _offered(tools), "results": results, "events": events}).replace(run_id, "RUN"))


def _handler(server, method: str):
    return server.get_request_handler(method).handler


def _offered(tools: Tools) -> list:
    """The definitions that the built-in agent gives to the model."""
    if hasattr(agent, "ALL_TOOLS"):
        return agent.ALL_TOOLS
    return [agent.definition(name, tools.descriptions[name]) for name in agent.OFFERED]


def snapshot(prepare=lambda core, units, notes: None, **settings) -> dict:
    with tempfile.TemporaryDirectory() as folder:
        for name in ("data", "state"):
            (Path(folder) / name).mkdir()
        core = Core(Settings(data_dir=Path(folder) / "data", state_dir=Path(folder) / "state", **settings))
        try:
            return asyncio.run(_snapshot(core, prepare))
        finally:
            core.close()


if __name__ == "__main__":
    print(json.dumps(snapshot(), indent=1, ensure_ascii=False, sort_keys=True))
