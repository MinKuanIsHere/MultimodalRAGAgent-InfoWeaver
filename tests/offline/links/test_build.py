"""Choosing among the links that were found, and the whole way from a library to the stored links."""
import io
import json
import os
import subprocess
import sys
import wave

import numpy as np
import pytest
from PIL import Image, ImageDraw

from infoweaver.core.models import Link, LinkEnd, UnitDraft
from infoweaver.offline.links import pictures, sound
from infoweaver.offline.links.build import PER_FILE, build, choose


def link(a, b, strength, kind="same_name"):
    return Link(type=kind, ends=tuple(LinkEnd(source_id=s, unit_id=f"{s}-1", evidence="x") for s in (a, b)),
                reason="r", strength=strength)


def test_one_link_for_two_files_the_strongest():
    chosen = choose([link("a", "b", 0.5), link("b", "a", 0.9, "same_picture"), link("a", "b", 0.7)])
    assert [item.type for item in chosen] == ["same_picture"]


def test_no_file_gets_more_than_the_limit_and_the_strongest_stay():
    chosen = choose([link("hub", f"f{i:02}", i / 100) for i in range(PER_FILE + 5)])
    assert len(chosen) == PER_FILE
    assert min(item.strength for item in chosen) == 0.05


def test_the_order_of_the_input_does_not_matter():
    links = [link("a", "b", 0.5), link("a", "c", 0.5), link("b", "c", 0.5)]
    assert choose(links) == choose(links[::-1])


# --- a small library

def photo(seed):
    random = np.random.default_rng(seed)
    image = Image.new("RGB", (800, 600), "white")
    draw = ImageDraw.Draw(image)
    for _ in range(200):
        x, y, w, h = (int(n) for n in random.integers([0, 0, 8, 8], [780, 580, 90, 90]))
        draw.polygon([(x, y), (x + w, y + h // 3), (x + w // 2, y + h)], fill=tuple(int(c) for c in random.integers(0, 255, 3)))
    out = io.BytesIO()
    image.save(out, "PNG")
    return out.getvalue()


@pytest.fixture
def add(core):
    def write(path, *texts, picture=None, sound=None):
        """Store a file with its units. Calling it again with the same path is a new import of the file."""
        store, target = core.store, core.settings.data_dir / path
        target.write_bytes(picture or sound or b"x")
        kind = "image/png" if picture else "audio/wav" if sound else "text/plain"
        source = store.add_source(path, kind, 1)
        asset = store.save_asset(source.id, "image", picture, ".png", 800, 600).id if picture else None
        store.save_units(source.id, [UnitDraft(kind="image" if picture else "text", text=value, asset_id=asset,
                                               origin="vlm" if picture else "extracted") for value in texts])
        return store.set_source(source.id, status="indexed", sha256=str(hash((picture, sound, texts))))
    return write


@pytest.fixture
def links(core):
    def make():
        """The links after another build, as {(type, path, path)}."""
        report = build(core.store, core.settings, workers=1)
        stored = core.store.links()
        assert report["links"] == len(stored) and len({item.id for item in stored}) == len(stored)
        current = {unit.id for source in core.store.sources() for unit in core.store.units(source.id)}
        assert all(end.unit_id in current for item in stored for end in item.ends)
        return {(item.type, *sorted(core.store.source(end.source_id).path for end in item.ends)) for item in stored}
    return make


def test_a_library_gets_the_same_links_every_time_and_keeps_its_tables(core, add, links):
    add("one.png", "A picture.", picture=photo(1))
    add("two.png", "A picture.", picture=photo(1))
    add("three.png", "A picture.", picture=photo(2))
    add("note.txt", "Use three.png and ask keeper@example.com.")
    before = [tuple(row) for row in core.db.read("SELECT * FROM units ORDER BY rid")]
    assert links() == {("same_picture", "one.png", "two.png"), ("mentions", "note.txt", "three.png")}
    first = core.store.links()
    [reason] = [item.reason for item in first if item.type == "same_picture"]
    assert "reduced grey copies" in reason and "can still differ" in reason and "view both" in reason
    links()
    assert core.store.links() == first
    (core.settings.state_dir / "link-cache/pictures.json").write_text("damaged")
    links()
    assert core.store.links() == first
    assert [tuple(row) for row in core.db.read("SELECT * FROM units ORDER BY rid")] == before


def test_links_follow_new_changed_and_repeated_imports(add, links):
    add("note.txt", "See lamp.png.")
    add("lamp.png", "A lamp.", picture=photo(1))
    assert links() == {("mentions", "lamp.png", "note.txt")}
    add("copy.png", "A lamp.", picture=photo(1))
    assert links() == {("mentions", "lamp.png", "note.txt"), ("same_picture", "copy.png", "lamp.png")}
    add("note.txt", "See copy.png.")
    add("copy.png", "A lamp.", picture=photo(1))
    assert links() == {("mentions", "copy.png", "note.txt"), ("same_picture", "copy.png", "lamp.png")}
    add("copy.png", "Another lamp.", picture=photo(2))
    assert links() == {("mentions", "copy.png", "note.txt")}
    add("note.txt", "Nothing.")
    assert links() == set()


def test_a_new_picture_is_only_compared_with_the_others(add, links, monkeypatch):
    for seed in (1, 2, 3):
        add(f"{seed}.png", "x", picture=photo(seed))
    links()
    compared = []
    real = pictures.compare
    monkeypatch.setattr(pictures, "compare", lambda a, b: compared.append(1) or real(a, b))
    links()
    add("note.txt", "No picture.")
    links()
    assert compared == []
    add("0.png", "x", picture=photo(3))
    assert links() == {("same_picture", "0.png", "3.png")} and len(compared) == 3


def wav(seed):
    random = np.random.default_rng(seed)
    time = np.arange(sound.RATE // 5) / sound.RATE
    notes = [sum(np.sin(2 * np.pi * f * time) for f in random.uniform(200, 3500, 3)) * np.hanning(len(time))
             for _ in range(60)]
    out = io.BytesIO()
    with wave.open(out, "wb") as file:
        file.setnchannels(1), file.setsampwidth(2), file.setframerate(sound.RATE)
        file.writeframes((np.concatenate(notes) * 6000).astype(np.int16).tobytes())
    return out.getvalue()


def test_a_recording_is_only_listened_to_once(add, links, monkeypatch):
    heard = []
    real = sound.read
    monkeypatch.setattr(sound, "read", lambda path: heard.append(path.name) or real(path))
    add("a.wav", "x", sound=wav(1))
    add("b.wav", "x", sound=wav(1))
    assert links() == {("same_audio", "a.wav", "b.wav")}
    add("c.wav", "x", sound=wav(2))
    assert links() == {("same_audio", "a.wav", "b.wav")}
    add("b.wav", "x", sound=wav(3))
    assert links() == set()
    assert heard == ["a.wav", "b.wav", "c.wav", "b.wav"]


def test_a_damaged_or_missing_original_does_not_stop_the_others(core, add, links):
    add("note.txt", "See lamp.png and song.wav.")
    add("lamp.png", "A lamp.", picture=photo(1))
    add("song.wav", "A song.", sound=b"not a sound")
    (core.settings.data_dir / "lamp.png").unlink()
    assert links() == {("mentions", "lamp.png", "note.txt"), ("mentions", "note.txt", "song.wav")}


def test_a_failed_build_keeps_the_last_links(core, add, links):
    add("note.txt", "See lamp.png.")
    asset = add("lamp.png", "A lamp.", picture=photo(1)).id
    links()
    last = core.store.links()
    add("lamp.png", "A lamp.", picture=photo(2))
    for path in (core.settings.state_dir / "assets" / asset).iterdir():
        path.write_bytes(b"damaged")
    with pytest.raises(OSError):
        build(core.store, core.settings, workers=1)
    assert [tuple(row) for row in core.db.read("SELECT id FROM links")] == [(item.id,) for item in last]


# --- the program

def run(settings, *arguments):
    environment = {**os.environ, "DATA_DIR": str(settings.data_dir), "STATE_DIR": str(settings.state_dir)}
    return subprocess.run([sys.executable, "-W", "error", "-m", "infoweaver.offline.links", *arguments], env=environment,
                          capture_output=True, text=True)


def test_the_program_gives_the_same_links_with_several_processes(core, add, links):
    for name, seed in (("one", 1), ("two", 1), ("three", 2), ("four", 3)):
        add(f"{name}.png", "x", picture=photo(seed))
    add("a.wav", "x", sound=wav(1))
    add("b.wav", "x", sound=wav(1))
    add("note.txt", "See three.png.")
    job = core.store.create_job([])
    core.store.finish_job(job.id, "finished")

    done = run(core.settings, "--service")
    assert done.returncode == 0, done.stderr
    report, made = json.loads(done.stdout), core.store.links()
    assert (report["files"], report["links"]) == (7, 3)
    assert core.store.job_to_link() == job.id
    assert run(core.settings).returncode == 0
    assert core.store.job_to_link() is None
    links()
    assert core.store.links() == made
