"""Fictional sample data, so the web page can be developed against the real API: `make seed`.

Ids and times are fixed, so the exported fixture only changes when this file does.
"""
import json
import struct
import subprocess
import sys
import tempfile
import zlib
from datetime import datetime, timedelta
from hashlib import sha256
from pathlib import Path
from typing import Any

import numpy as np
from fastapi.encoders import jsonable_encoder

from ..core import Core, Settings
from ..core.models import Locator, Run, Source, UnitDraft
from .export import export_run

GUIDE = """# 紙燈籠步道手冊

## 電池
每盞紙燈籠使用 4 顆 AA 電池，可以點亮約 6 小時。

## 停電處理
停電時改用藍色備用燈籠。備用燈籠使用 2 顆 AA 電池，並掛在步道入口。

## 燈籠種類
| 種類 | 顏色 | 電池 |
|---|---|---|
| 一般 | 橘色 | 4 顆 |
| 備用 | 藍色 | 2 顆 |
"""
QUESTION = "停電時要換上哪一種燈籠？需要幾顆電池？影片裡示範的是同一種嗎？"
ANSWER = "停電時改用藍色備用燈籠，需要 2 顆 AA 電池。影片 2 到 4 秒掛上的也是藍色燈籠，和手冊一致。"
START = datetime.fromisoformat("2026-01-15T10:00:00+00:00")
NIGHT, WOOD, ORANGE, BLUE = (24, 28, 48), (120, 84, 56), (240, 140, 40), (60, 130, 230)


def picture(*lanterns: tuple[int, tuple[int, int, int]]) -> bytes:
    """A 320x180 PNG of lanterns hanging from a beam, given as (x, colour)."""
    pixels = np.full((180, 320, 3), NIGHT, np.uint8)
    pixels[30:38] = WOOD
    for x, colour in lanterns:
        pixels[38:60, x + 23:x + 25] = WOOD
        pixels[60:130, x:x + 48] = colour
    raw = b"".join(b"\0" + row.tobytes() for row in pixels)

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 320, 180, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def video(frames: list[bytes], target: Path) -> None:
    """Show each frame for two seconds."""
    with tempfile.TemporaryDirectory() as folder:
        for i, frame in enumerate(frames):
            (Path(folder) / f"{i}.png").write_bytes(frame)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-framerate", "1/2", "-i", f"{folder}/%d.png", "-r", "10",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(target)], check=True)


def seed(root: Path) -> dict[str, Any]:
    """Create `root`/data and `root`/state from scratch and return the export of the sample run."""
    data, state = root / "data", root / "state"
    for folder in (data, state):
        folder.mkdir(parents=True, exist_ok=True)
    for old in state.glob("infoweaver.db*"):
        old.unlink()

    poster = picture((40, ORANGE), (136, ORANGE), (232, ORANGE))
    frames = [picture(), picture((136, BLUE)), picture((40, BLUE), (136, BLUE), (232, BLUE))]
    (data / "guide.md").write_text(GUIDE)
    (data / "poster.png").write_bytes(poster)
    (data / "damaged.pdf").write_bytes(b"not really a pdf")
    video(frames, data / "hanging.mp4")

    core = Core(Settings(data_dir=data, state_dir=state))
    try:
        return _fill(core, poster, frames)
    finally:
        core.close()


def _fill(core: Core, poster: bytes, frames: list[bytes]) -> dict[str, Any]:
    store = core.store
    clock = START

    def emit(stream: str, kind: str, payload: dict[str, Any], ms: int = 40) -> None:
        nonlocal clock
        clock += timedelta(milliseconds=ms)
        with core.db.write() as db:
            db.execute("INSERT INTO events (stream, ts, type, payload) VALUES (?, ?, ?, ?)",
                       (stream, _iso(clock), kind, json.dumps(payload, ensure_ascii=False)))

    def add(name: str, media_type: str) -> Source:
        content = (core.settings.data_dir / name).read_bytes()
        source = store.add_source(name, media_type, len(content))
        return store.set_source(source.id, status="parsing", sha256=sha256(content).hexdigest())

    def text(value: str, heading: str, kind: str = "text") -> UnitDraft:
        return UnitDraft(kind=kind, text=value, origin="extracted", locator=Locator(heading=heading))

    guide, image, clip, damaged = (add("guide.md", "text/markdown"), add("poster.png", "image/png"),
                                   add("hanging.mp4", "video/mp4"), add("damaged.pdf", "application/pdf"))
    _, power, _ = store.save_units(guide.id, [
        text("每盞紙燈籠使用 4 顆 AA 電池，可以點亮約 6 小時。", "電池"),
        text("停電時改用藍色備用燈籠。備用燈籠使用 2 顆 AA 電池，並掛在步道入口。", "停電處理"),
        text(GUIDE[GUIDE.index("| 種類"):].strip(), "燈籠種類", "table")])
    asset = store.save_asset(image.id, "image", poster, ".png", 320, 180)
    store.save_units(image.id, [UnitDraft(kind="image", text="夜晚的木架上掛著三盞橘色燈籠。", origin="vlm",
                                          asset_id=asset.id)])
    captions = ["空的木架，還沒有燈籠。", "木架中央掛上一盞藍色燈籠。", "木架上掛著三盞藍色燈籠。"]
    drafts = []
    for i, (frame, caption) in enumerate(zip(frames, captions)):
        where = Locator(t_start=i * 2, t_end=i * 2 + 2)
        shot = store.save_asset(clip.id, "frame", frame, ".png", 320, 180, where)
        drafts.append(UnitDraft(kind="frame", text=caption, origin="vlm", locator=where, asset_id=shot.id))
    drafts.append(UnitDraft(kind="transcript", text="停電了，我們把備用燈籠掛上去。", origin="asr",
                            locator=Locator(t_start=0, t_end=4)))
    clip_units = store.save_units(clip.id, drafts)
    hung = clip_units[1]

    created = _iso(START)
    job = {"id": "seedjob", "status": "running", "total": 4, "done": 0, "failed": 0, "created_at": created}
    emit("job:seedjob", "job.started", job)
    with core.db.write() as db:
        db.execute("INSERT INTO jobs VALUES ('seedjob', 'finished', ?)", (created,))
        for source, parser, error in ((guide, "markdown", None), (image, "image", None), (clip, "video", None),
                                      (damaged, None, "The file is not a valid PDF.")):
            status = "failed" if error else "indexed"
            units = store.units(source.id)
            emit("job:seedjob", "source.started", {"source_id": source.id, "path": source.path})
            emit("job:seedjob", "source.stage", {"source_id": source.id, "stage": "parse", "ms": 120, "detail": None}, 120)
            emit("job:seedjob", "source.finished", {
                "source_id": source.id, "status": status, "units": len(units),
                "assets": len({u.asset_id for u in units if u.asset_id}), "error": error})
            store.set_source(source.id, status=status, error=error, parser=parser)
            db.execute("INSERT INTO job_sources VALUES ('seedjob', ?, ?)", (source.id, not error))
    emit("job:seedjob", "job.finished", store.job("seedjob").model_dump())

    run = Run(id="seedrun", question=QUESTION, agent="builtin", status="running", started_at=_iso(clock))
    stream = f"run:{run.id}"
    emit(stream, "run.started", run.model_dump(), 0)
    calls = [
        ("search", {"query": "停電 備用燈籠 電池", "limit": 8}, 35, "Found 3 units",
         [power.id, hung.id, clip_units[3].id], []),
        ("read", {"unit_id": power.id, "before": 0, "after": 0}, 8, "guide.md, 停電處理", [power.id], []),
        ("view", {"unit_id": hung.id}, 22, "hanging.mp4, 0:02–0:04 · 320×180", [hung.id], [hung.asset_id]),
        ("submit", {"answer": ANSWER, "citations": [power.id, hung.id], "status": "answered"}, 6,
         "Accepted 2 citations", [power.id, hung.id], []),
    ]
    thoughts = [
        "問題有三個部分：燈籠的種類、電池數量，還有影片裡的燈籠。先搜尋停電和備用燈籠。",
        "手冊的「停電處理」最相關。搜尋結果只是摘錄，要讀完整內容才能引用。",
        None,  # A model does not always say what it thinks.
        "手冊寫藍色備用燈籠和 2 顆 AA 電池。\n影片 0:02 到 0:04 的畫面也是藍色燈籠，兩者一致，可以回答。"]
    for i, (thinking, (tool, args, ms, summary, unit_ids, asset_ids)) in enumerate(zip(thoughts, calls, strict=True), 1):
        emit(stream, "model.called", {"purpose": "agent", "model": "sample-model", "ms": 900,
                                      "input_tokens": 400 * i, "output_tokens": 60, "error": None,
                                      "thinking": thinking, "thinking_truncated": False}, 900)
        emit(stream, "tool.called", {"call_id": f"call{i}", "tool": tool, "args": args})
        emit(stream, "tool.returned", {"call_id": f"call{i}", "tool": tool, "ms": ms, "summary": summary,
                                       "unit_ids": unit_ids, "asset_ids": asset_ids, "error": None}, ms)
    run = run.model_copy(update={
        "status": "answered", "answer": ANSWER, "citations": [power.id, hung.id], "finished_at": _iso(clock),
        "usage": {"tool_calls": 4, "model_calls": 4, "input_tokens": 4000, "output_tokens": 240}})
    with core.db.write() as db:
        db.execute("INSERT INTO runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", (
            run.id, run.question, run.agent, run.status, run.answer, json.dumps(run.citations), run.started_at,
            run.finished_at, json.dumps(run.usage)))
    emit(stream, "run.finished", run.model_dump(), 0)
    return jsonable_encoder(export_run(core, run))


def _iso(moment: datetime) -> str:
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


if __name__ == "__main__":
    export = seed(Path(sys.argv[1]))
    Path(sys.argv[2]).write_text(json.dumps(export, ensure_ascii=False, indent=2) + "\n")
