import json
from pathlib import Path

from starlette.testclient import TestClient

from infoweaver.api.app import create_app
from infoweaver.api.seed import seed
from infoweaver.core import Settings
from infoweaver.core.models import Asset, Event, Job, Run, Source, Unit

FIXTURE = Path(__file__).parents[1] / "fixtures" / "seed_run_export.json"


def without_video_bytes(export):
    """The encoded video depends on the ffmpeg build."""
    for source in export["sources"]:
        if source["media_type"].startswith("video/"):
            source["sha256"] = source["size"] = None
    return export


def test_seed_fills_every_get_route_and_matches_the_fixture(tmp_path):
    seed(tmp_path)
    settings = Settings(data_dir=tmp_path / "data", state_dir=tmp_path / "state")
    app = create_app(settings, ingestor=lambda core: None, online=lambda core: None)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        def get(path):
            response = client.get(f"/api/{path}")
            assert response.status_code == 200, path
            return response

        listed = get("sources").json()
        assert all(s["import"]["status"] == s["status"] and s["import"]["ms"] > 0 for s in listed)
        assert [get(f"sources/{s['id']}").json() for s in listed] == listed
        sources = [Source(**{k: v for k, v in s.items() if k != "import"}) for s in listed]
        assert {s.status for s in sources} == {"indexed", "failed"}
        kinds = set()
        for source in sources:
            assert len(get(f"sources/{source.id}/raw").content) == source.size
            units = [Unit(**u) for u in get(f"sources/{source.id}/units").json()]
            assert source.units == len(units)
            assert all(u.id in get(f"sources/{source.id}/markdown").text for u in units)
            kinds |= {u.kind for u in units}
            for unit in units:
                if unit.asset_id:
                    assert get(f"assets/{unit.asset_id}").content.startswith(b"\x89PNG")
        assert {"text", "table", "image", "frame", "transcript"} <= kinds

        [run] = [Run(**r) for r in get("runs").json()]
        assert Run(**get(f"runs/{run.id}").json()) == run and run.status == "answered"
        export = get(f"runs/{run.id}/export").json()
        events = [Event(**e) for e in export["events"]]
        assert [events[0].type, events[-1].type] == ["run.started", "run.finished"]
        assert events[-1].payload == run.model_dump()
        delivered = {i for e in events if e.payload.get("tool") in ("read", "view") for i in e.payload.get("unit_ids", [])}
        assert set(run.citations) <= delivered
        assert set(run.citations) <= {Unit(**u).id for u in export["units"]}
        for asset in export["assets"]:
            assert asset.pop("data_url").startswith("data:image/png;base64,")
            Asset(**asset)
        [job] = [Job(**j) for j in get("jobs").json()]
        assert Job(**get("jobs/seedjob").json()) == job and job.status == "finished"
        full = get(f"runs/{run.id}/export").json()
    assert without_video_bytes(full) == without_video_bytes(json.loads(FIXTURE.read_text()))


def test_seed_can_run_again(tmp_path):
    seed(tmp_path)
    first = seed(tmp_path)
    assert without_video_bytes(first) == without_video_bytes(json.loads(FIXTURE.read_text()))
