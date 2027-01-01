import pytest
from pydantic import ValidationError

from infoweaver.core.models import Asset, Event, Job, Locator, Run, Source, Unit

SAMPLES = [
    Source(id="s1", path="a/b.md", media_type="text/markdown", sha256="00", size=3, status="indexed", parser="p"),
    Unit(id="s1-1", source_id="s1", seq=1, kind="frame", text="文字", origin="vlm", asset_id="a1",
         locator=Locator(t_start=1.5, t_end=2.0, region=(0, 1, 2, 3))),
    Asset(id="a1", source_id="s1", kind="frame", path="assets/a1.png", width=4, height=3, locator=Locator(t_start=1.5)),
    Job(id="j1", status="running", total=2, done=1, failed=0, created_at="2026-01-01T00:00:00Z"),
    Run(id="r1", question="q", agent="codex", status="answered", answer="a", citations=["s1-1"],
        started_at="2026-01-01T00:00:00Z", finished_at="2026-01-01T00:00:01Z", usage={"tool_calls": 2}),
    Event(seq=1, stream="run:r1", ts="2026-01-01T00:00:00Z", type="tool.called",
          payload={"call_id": "c", "tool": "read", "args": {}}),
]


@pytest.mark.parametrize("item", SAMPLES, ids=lambda i: type(i).__name__)
def test_json_round_trip(item):
    assert type(item).model_validate_json(item.model_dump_json()) == item


def test_fields_match_the_architecture_contract():
    fields = {type(i).__name__: set(type(i).model_fields) for i in SAMPLES}
    assert fields == {
        "Source": {"id", "path", "media_type", "sha256", "size", "status", "error", "parser", "units"},
        "Unit": {"id", "source_id", "seq", "kind", "text", "locator", "asset_id", "origin"},
        "Asset": {"id", "source_id", "kind", "path", "width", "height", "locator"},
        "Job": {"id", "status", "total", "done", "failed", "created_at"},
        "Run": {"id", "question", "agent", "status", "answer", "citations", "started_at", "finished_at", "usage"},
        "Event": {"seq", "stream", "ts", "type", "payload"},
    }


def test_locator_omits_missing_fields():
    assert SAMPLES[1].model_dump()["locator"] == {"t_start": 1.5, "t_end": 2.0, "region": (0, 1, 2, 3)}
    assert Locator().model_dump() == {}


def test_unknown_values_and_fields_are_rejected():
    with pytest.raises(ValidationError):
        Locator(pgae=1)
    with pytest.raises(ValidationError):
        Job(id="j", status="nope", total=0, done=0, failed=0, created_at="2026-01-01T00:00:00Z")
