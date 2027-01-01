import sqlite3
from dataclasses import replace

import pytest

from infoweaver.core import Core
from infoweaver.core.models import Locator, UnitDraft


def text(value, page=None, **kw):
    return UnitDraft(kind="text", text=value, origin="extracted", locator=Locator(page=page), **kw)


def index(core, path, drafts):
    source = core.store.add_source(path, "text/plain", 1)
    return source, core.store.save_units(source.id, drafts)


def found(core, query, **kw):
    return [unit.text for unit, _ in core.store.search_text(query, **kw)]


def test_unit_id_is_source_id_and_seq(core):
    source, units = index(core, "a.txt", [text("one"), text("two")])
    assert [u.id for u in units] == [f"{source.id}-1", f"{source.id}-2"]
    assert source.id.isalnum() and source.id == source.id.lower()


def test_ids_are_the_same_in_a_new_database(core, settings, tmp_path):
    (tmp_path / "other").mkdir()
    other = Core(replace(settings, state_dir=tmp_path / "other"))
    try:
        assert index(core, "a.txt", [text("one")]) == index(other, "a.txt", [text("one")])
    finally:
        other.close()


def test_reimport_keeps_ids_of_unchanged_units_and_reading_order(core):
    source, before = index(core, "a.txt", [text("one"), text("two"), text("same"), text("same")])
    _, after = index(core, "a.txt", [text("one"), text("new"), text("two"), text("same"), text("same")])
    ids = {u.text: u.id for u in before}
    assert [u.id for u in after] == [ids["one"], f"{source.id}-5", ids["two"], before[2].id, before[3].id]
    assert core.store.units(source.id) == after


def test_replaced_unit_stays_readable_by_id_but_is_not_searchable(core):
    _, [old] = index(core, "a.txt", [text("obsolete wording")])
    index(core, "a.txt", [text("current wording")])
    assert core.store.unit(old.id) == old
    assert found(core, "obsolete") == []
    assert core.store.neighbors(old.id, 5, 5) == [old]


def test_source_counts_only_current_units(core):
    source, _ = index(core, "a.txt", [text("one"), text("two"), text("three")])
    index(core, "b.txt", [text("other")])
    index(core, "a.txt", [text("one"), text("new")])
    assert [(s.path, s.units) for s in core.store.sources()] == [("a.txt", 2), ("b.txt", 1)]
    assert core.store.source(source.id).units == 2
    assert core.store.add_source("empty.txt", "text/plain", 0).units == 0


def test_jobs_are_listed_newest_first(core):
    assert core.store.jobs() == []
    source = core.store.add_source("a.txt", "text/plain", 1)
    jobs = [core.store.create_job([source.id]) for _ in range(5)]
    assert core.store.jobs() == jobs[::-1]
    assert [j.created_at for j in jobs] == sorted(j.created_at for j in jobs)


def test_neighbors_follow_reading_order(core):
    _, units = index(core, "a.txt", [text(str(i)) for i in range(5)])
    assert core.store.neighbors(units[2].id, before=1, after=5) == units[1:]


def test_asset_id_depends_on_content(core):
    source = core.store.add_source("a.png", "image/png", 1)
    a = core.store.save_asset(source.id, "image", b"one", ".png", 10, 20)
    assert core.store.save_asset(source.id, "image", b"one", ".png", 10, 20) == a
    assert core.store.save_asset(source.id, "image", b"two", ".png", 10, 20).id != a.id
    assert core.store.asset(a.id) == a
    assert (core.settings.state_dir / a.path).read_bytes() == b"one"


def test_search_english_and_chinese(core):
    index(core, "a.txt", [text("The lantern needs four batteries."), text("燈籠需要四顆電池才能點亮。")])
    assert found(core, "LANTERN batteries")[0].startswith("The lantern")
    assert found(core, "需要四顆電池嗎") == ["燈籠需要四顆電池才能點亮。"]


@pytest.mark.parametrize("query", ["電池", "電", "電池壽命"])
def test_short_chinese_words_are_found(core, query):
    index(core, "a.txt", [text("更換電池的方法"), text("無關內容")])
    assert found(core, query) == ["更換電池的方法"]


def test_better_match_ranks_first(core):
    index(core, "a.txt", [text("river and nothing else of note"), text("river stone bridge")])
    assert found(core, "river stone bridge")[0] == "river stone bridge"


@pytest.mark.parametrize("query", ["", "   ", '"', "a* OR (", "NEAR(", "100%", "_"])
def test_query_syntax_is_never_interpreted(core, query):
    index(core, "a.txt", [text("plein wyrds")])
    assert found(core, query) == []


def test_search_filters_and_limit(core):
    a, _ = index(core, "a.txt", [text("shared word"), UnitDraft(kind="table", text="shared cell", origin="extracted")])
    index(core, "b.txt", [text("shared word again")])
    assert found(core, "shared", kinds=["table"]) == ["shared cell"]
    assert len(found(core, "shared", source_id=a.id)) == 2
    assert len(found(core, "shared", limit=1)) == 1


def test_vector_search_orders_by_cosine_similarity(core):
    index(core, "a.txt", [text("far", embedding=[0, 1]), text("near", embedding=[10, 1]),
                          text("mid", embedding=[1, 1]), text("none")])
    hits = core.store.search_vector([1, 0])
    assert [u.text for u, _ in hits] == ["near", "mid", "far"]
    assert hits[1][1] == pytest.approx(0.7071, abs=1e-3)
    assert [u.text for u, _ in core.store.search_vector([1, 0], limit=1)] == ["near"]


def test_vector_search_filters_and_rejects_wrong_dimension(core):
    index(core, "a.txt", [text("a", embedding=[1, 0])])
    b, _ = index(core, "b.txt", [text("b", embedding=[0, 1])])
    assert [u.text for u, _ in core.store.search_vector([1, 0], source_id=b.id)] == ["b"]
    assert core.store.search_vector([1, 0], kinds=["table"]) == []
    with pytest.raises(ValueError, match="dimension"):
        core.store.search_vector([1, 0, 0])


def test_finish_run_records_usage_from_events(core):
    run = core.store.start_run("q", "codex")
    stream = f"run:{run.id}"
    core.events.emit(stream, "tool.called", {"call_id": "1", "tool": "search", "args": {}})
    for tokens in (10, 5):
        core.events.emit(stream, "model.called", {"purpose": "agent", "model": "m", "ms": 1,
                                                  "input_tokens": tokens, "output_tokens": 1, "error": None})
    done = core.store.finish_run(run.id, "answered", "a", ["x-1"])
    assert done.usage == {"tool_calls": 1, "model_calls": 2, "input_tokens": 15, "output_tokens": 2}
    assert core.store.run(run.id) == done
    assert [e.type for e in core.events.list(stream)][::4] == ["run.started", "run.finished"]
    with pytest.raises(ValueError, match="not running"):
        core.store.finish_run(run.id, "failed")


def test_restart_fails_interrupted_work_and_keeps_the_rest(core, settings):
    done, units = index(core, "done.txt", [text("kept")])
    parsing = core.store.add_source("parsing.txt", "text/plain", 1)
    queued = core.store.add_source("queued.txt", "text/plain", 1)
    job = core.store.create_job([done.id, parsing.id, queued.id])
    core.store.finish_source(job.id, done.id, "indexed", units=1)
    core.store.set_source(parsing.id, status="parsing")
    run = core.store.start_run("q", "builtin")
    core.close()

    again = Core(settings)
    try:
        assert again.store.source(done.id).status == "indexed"
        assert again.store.units(done.id) == units
        for source_id in (parsing.id, queued.id):
            source = again.store.source(source_id)
            assert source.status == "failed" and "restart" in source.error
        saved = again.store.job(job.id)
        assert (saved.status, saved.total, saved.done, saved.failed) == ("failed", 3, 1, 2)
        assert again.store.run(run.id).status == "failed"
        types = [e.type for e in again.events.list(f"job:{job.id}")]
        assert types == ["source.finished"] * 3 + ["job.finished"]
    finally:
        again.close()


@pytest.mark.parametrize("version", [1, 999])
def test_uses_wal_and_refuses_another_schema_without_touching_the_data(core, settings, version):
    index(core, "a.txt", [text("kept")])
    db = sqlite3.connect(settings.state_dir / "infoweaver.db")
    assert db.execute("PRAGMA journal_mode").fetchone() == ("wal",)
    db.execute(f"PRAGMA user_version = {version}")
    with pytest.raises(RuntimeError, match=f"schema {version}.*STATE_DIR"):
        Core(settings)
    assert db.execute("SELECT text FROM units").fetchall() == [("kept",)]
    db.close()
