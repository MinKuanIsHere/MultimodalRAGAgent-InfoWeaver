"""Related files in the result of `read`, and that nothing changes when links are off."""
import asyncio
import dataclasses
import json
from pathlib import Path

import pytest
from online_helpers import call, text

from infoweaver.core import Core
from infoweaver.core.models import Link, LinkEnd
from infoweaver.online.interface import ReadArgs, SubmitArgs
from infoweaver.online.tools import DESCRIPTIONS, Tools
from tests.online.interface_snapshot import snapshot

WITHOUT = json.loads((Path(__file__).parent / "interface_without_links.json").read_text())


def link(a, b, **options):
    return Link(ends=tuple(LinkEnd(source_id=unit.source_id, unit_id=unit.id, evidence="x") for unit in (a, b)), **options)


def add_links(core, units, notes):
    core.store.save_links([link(notes[0], units[0], type="mentions", directed=True, strength=1.0, reason="It is named.")])


def test_without_links_the_tools_are_word_for_word_as_before():
    assert snapshot(links=False) == WITHOUT
    assert snapshot(add_links, links=False) == WITHOUT


def test_links_change_only_the_description_and_the_results_of_read():
    with_links = snapshot(add_links)
    for part in ("listed", "offered"):
        for before, after in zip(WITHOUT[part], with_links[part], strict=True):
            old, new = (item.get("function", item) for item in (before, after))
            if new["name"] == "read":
                assert new["description"].startswith(old["description"]) and "`related`" in new["description"]
                new["description"] = old["description"]
            assert after == before
    for before, after in zip(WITHOUT["results"], with_links["results"], strict=True):
        if after["tool"] == "read" and not after["error"]:
            value = json.loads(after["text"][0])
            assert [item["path"] for item in value.pop("related")] == ["notes.txt"]
            assert value == json.loads(before["text"][0])
        else:
            assert after == before
    assert with_links["instructions"] == WITHOUT["instructions"]


@pytest.fixture
def files(core, library):
    """The manual of `library`, with two files that are linked to it."""
    [note, rest], [photo] = (core.store.save_units(core.store.add_source(path, "text/plain", 1).id, [text(t) for t in texts])
                             for path, texts in (("notes/note.txt", ["See manual.pdf.", "Bye."]), ("photo.png", ["A kettle."])))
    manual = library.units
    core.store.save_links([
        link(manual[1], photo, type="same_day", strength=0.4, reason="Both on a day."),
        link(note, manual[0], type="mentions", directed=True, strength=1.0, reason="“note.txt” names it.")])
    return manual, note, rest, photo


async def read(tools, run_id, unit):
    return json.loads((await tools.read(ReadArgs(run_id=run_id, unit_id=unit.id))).model_dump_json())


@pytest.fixture
def go():
    return asyncio.run


def test_read_lists_the_related_files_strongest_first_and_records_them(files, tools, begin, events, go):
    manual, note, rest, photo = files

    async def work():
        run_id = await begin()
        return run_id, await read(tools, run_id, manual[2]), await read(tools, run_id, rest)
    run_id, of_manual, of_note = go(work())
    assert of_manual["related"] == [
        {"path": "notes/note.txt", "unit_id": note.id, "type": "mentions", "direction": "from_related",
         "reason": "“note.txt” names it."},
        {"path": "photo.png", "unit_id": photo.id, "type": "same_day", "reason": "Both on a day."}]
    assert [(item["path"], item["direction"]) for item in of_note["related"]] == [("manual.pdf", "to_related")]
    _, first, second = events(run_id)
    assert (first["related"], second["related"]) == (of_manual["related"], of_note["related"])
    assert first["unit_ids"] == [manual[2].id]


def test_a_later_import_changes_neither_the_record_nor_shows_replaced_units(core, files, tools, begin, events, go):
    manual, note, _, photo = files

    async def work():
        run_id = await begin()
        before = await read(tools, run_id, manual[0])
        core.store.save_units(note.source_id, [text("Nothing.")])
        return run_id, before, await read(tools, run_id, manual[0])
    run_id, before, after = go(work())
    assert [item["path"] for item in after["related"]] == ["photo.png"]
    assert events(run_id)[1]["related"] == before["related"] and len(before["related"]) == 2


def test_related_is_left_out_when_there_is_none(core, files, tools, begin, events, go):
    [alone] = core.store.save_units(core.store.add_source("new.txt", "text/plain", 1).id, [text("New.")])

    async def work():
        run_id = await begin()
        return run_id, await read(tools, run_id, alone)
    run_id, result = go(work())
    assert set(result) == {"units", "truncated", "how_to_continue"} and "related" not in events(run_id)[-1]


def test_a_related_unit_cannot_be_cited_before_it_is_read(files, tools, begin, go):
    manual, note, _, _ = files

    async def work():
        run_id = await begin()
        answer = SubmitArgs(run_id=run_id, answer=f"Yes [{manual[0].id}] [{note.id}].")
        await read(tools, run_id, manual[0])
        refused = await tools.submit(answer)
        await read(tools, run_id, note)
        return refused, await tools.submit(answer)
    refused, accepted = go(work())
    assert not refused.accepted and [item.unit_id for item in refused.rejected] == [note.id]
    assert accepted.accepted


def test_the_built_in_agent_sees_and_records_related_files(core, files, tools, play, events, go):
    manual, note, _, _ = files
    model = play(call("read", unit_id=manual[0].id), call("submit", answer=f"Yes [{manual[0].id}]."))
    run = core.store.start_run("How large?", "builtin")
    go(tools.run_agent(run))
    assert core.store.run(run.id).status == "answered"
    shown = json.loads(model.requests[1]["messages"][-1]["content"])["related"]
    assert shown[0]["unit_id"] == note.id and events(run.id)[0]["related"] == shown
    [description] = [tool["function"]["description"] for tool in model.requests[0]["tools"] if tool["function"]["name"] == "read"]
    assert description.startswith(DESCRIPTIONS["read"]) and "`related`" in description


def test_links_that_are_off_are_not_recorded(settings, files, core):
    other = Core(dataclasses.replace(settings, links=False))
    tools = Tools(other)

    async def work():
        run_id = (await tools.dispatch("start", {"question": "q"})).run_id
        return run_id, await read(tools, run_id, files[0][0])
    run_id, result = asyncio.run(work())
    assert "related" not in result
    assert all("related" not in event.payload for event in other.events.list(f"run:{run_id}"))
    other.close()
