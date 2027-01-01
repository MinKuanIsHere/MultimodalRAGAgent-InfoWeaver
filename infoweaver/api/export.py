"""Views built from stored data: the replay export of a run and the Markdown of a source."""
import base64
import mimetypes
from typing import Any

from ..core import Core
from ..core.models import Run
from ..core.paths import inside


def export_run(core: Core, run: Run) -> dict[str, Any]:
    """A run with its events and all evidence it cited or was given. Images are embedded, so it replays offline."""
    events = core.events.list(f"run:{run.id}")
    results = [event.payload for event in events if event.type == "tool.returned"]

    def collect(ids, find):
        return [item for item in map(find, dict.fromkeys(ids)) if item]

    units = collect([*run.citations, *(i for r in results for i in r.get("unit_ids") or [])], core.store.unit)
    assets = collect([*(u.asset_id for u in units if u.asset_id),
                      *(i for r in results for i in r.get("asset_ids") or [])], core.store.asset)
    sources = collect([item.source_id for item in [*units, *assets]], core.store.source)
    images = []
    for asset in assets:
        path = inside(core.settings.state_dir, asset.path)
        data = base64.b64encode(path.read_bytes()).decode()
        images.append({**asset.model_dump(), "data_url": f"data:{mimetypes.guess_type(path)[0]};base64,{data}"})
    return {"run": run, "events": events, "units": units, "sources": sources, "assets": images}


def source_markdown(core: Core, source_id: str) -> str:
    """All units in reading order. A comment before each one gives its id and locator."""
    parts = []
    for unit in core.store.units(source_id):
        image = f"![{unit.kind}](/api/assets/{unit.asset_id})\n\n" if unit.asset_id else ""
        # "--" would end the comment early.
        where = unit.locator.model_dump_json().replace("--", "- -")
        parts.append(f"<!-- {unit.id} {where} -->\n{image}{unit.text}\n")
    return "\n".join(parts)
