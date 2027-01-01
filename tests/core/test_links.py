"""Storing links, telling whether they are outdated, and upgrading a library that has no table for them."""
import sqlite3

import pytest

from infoweaver.core import Core
from infoweaver.core.db import SCHEMA
from infoweaver.core.models import Link, LinkEnd, UnitDraft


def add(core, path, *texts):
    source = core.store.add_source(path, "text/plain", 1)
    units = core.store.save_units(source.id, [UnitDraft(kind="text", text=value, origin="extracted") for value in texts])
    core.store.set_source(source.id, status="indexed")
    return units


def link(a, b, strength=0.5, kind="same_name", directed=False):
    return Link(type=kind, directed=directed, reason="Both name the harbour.", strength=strength,
                ends=tuple(LinkEnd(source_id=unit.source_id, unit_id=unit.id, evidence=unit.text) for unit in (a, b)))


def finish_job(core):
    job = core.store.create_job([])
    core.store.finish_job(job.id, "finished")
    return job.id


@pytest.fixture
def units(core):
    return [add(core, f"{name}.txt", f"{name} one", f"{name} two") for name in "abc"]


def test_links_are_returned_as_they_were_stored_strongest_first(core, units):
    (a, _), (b, _), (c, _) = units
    weak, strong = link(a, b, 0.4), link(c, a, 1.0, "mentions", directed=True)
    core.store.save_links([weak, strong])
    assert core.store.links() == [strong, weak]
    assert core.store.links(b.source_id) == [weak] and core.store.links(c.source_id) == [strong]


def test_the_id_of_a_link_stays_when_only_its_evidence_changes(units):
    (a, other), (b, _), _ = units
    assert link(a, b).id == link(other, b, 0.9).id
    assert len({link(a, b).id, link(a, b, kind="same_day").id, link(a, units[2][0]).id}) == 3


def test_storing_replaces_all_links(core, units):
    (a, _), (b, _), (c, _) = units
    core.store.save_links([link(a, b)])
    core.store.save_links([link(b, c)])
    assert core.store.links() == [link(b, c)]


def test_a_failure_while_storing_keeps_the_last_links(core, units):
    (a, _), (b, _), (c, _) = units
    core.store.save_links([link(a, b)])
    with pytest.raises(sqlite3.IntegrityError):
        core.store.save_links([link(b, c), link(b, c)])
    assert core.store.links() == [link(a, b)]


def test_a_link_to_a_replaced_unit_is_left_out(core, units):
    (a, kept), (b, _), (c, _) = units
    core.store.save_links([link(a, b), link(kept, c)])
    add(core, "a.txt", "changed", kept.text)
    assert core.store.links() == core.store.links(a.source_id) == [link(kept, c)]
    assert core.store.links(b.source_id) == []


# --- outdated links

def test_links_are_outdated_until_they_were_made_for_the_last_job(core):
    store = core.store
    assert store.job_to_link() is None
    first = finish_job(core)
    assert store.job_to_link() == first
    store.record_links(first, files=3, links=2, ms=5)
    assert store.job_to_link() is None
    second = finish_job(core)
    store.record_links(first, files=3, links=2, ms=5)  # Was still being made when the second job ended.
    assert store.job_to_link() == second


def test_a_failure_leaves_the_links_outdated_and_is_visible_in_the_job(core):
    job_id = finish_job(core)
    core.store.record_links(job_id, ms=7, error="No memory.")
    assert core.store.job_to_link() == job_id
    event = core.events.list(f"job:{job_id}")[-1]
    assert (event.type, event.payload) == ("links.finished", {"files": None, "links": None, "ms": 7, "error": "No memory."})
    assert core.store.job(job_id).status == "finished"


# --- upgrading from version 2

@pytest.fixture
def old_library(core, settings, units):
    """The same database as version 2 left it. Returns its path and a function that reads all rows."""
    finish_job(core)
    core.store.start_run("q", "other")
    core.store.finish_run(core.store.runs()[0].id, "insufficient", "No.")
    core.close()
    path = settings.state_dir / "infoweaver.db"
    db = sqlite3.connect(path)
    db.executescript("DROP TABLE links; PRAGMA user_version = 2;")
    db.close()

    def rows():
        db = sqlite3.connect(path)
        tables = [name for name, in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'") if name != "links"]
        found = {name: db.execute(f'SELECT rowid, * FROM "{name}"').fetchall() for name in tables
                 if name not in ("units_fts_config", "units_fts_idx")}
        version = db.execute("PRAGMA user_version").fetchone()[0]
        db.close()
        return version, found
    return path, rows


def test_an_upgrade_adds_the_table_and_changes_no_row(old_library, settings):
    _, rows = old_library
    version, before = rows()
    assert version == 2 and before["units"] and before["units_fts"] and before["events"] and before["runs"]
    core = Core(settings)
    assert core.store.links() == [] and core.store.job_to_link()
    core.close()
    assert rows() == (3, before)
    assert SCHEMA.count("CREATE TABLE links") == 1


def test_a_failed_upgrade_changes_nothing(old_library, settings):
    path, rows = old_library
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE links (something TEXT)")
    before = rows()
    with pytest.raises(RuntimeError, match="could not be upgraded.*nothing was changed"):
        Core(settings)
    assert rows() == before and before[0] == 2
    assert [name for _, name, *_ in db.execute("PRAGMA table_info(links)")] == ["something"]
    db.close()
