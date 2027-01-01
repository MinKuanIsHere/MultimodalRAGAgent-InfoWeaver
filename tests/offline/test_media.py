import httpx
import numpy as np
import pytest
from samples import make_media

from infoweaver.offline import audio, frames


def test_silent_video_is_indexed_by_its_frames(core, ingest, models, tmp_path):
    video = "[0:v]drawbox=x=100:y=80:w=300:h=150:color=white:t=fill[v]"
    data = make_media(tmp_path / "a.mp4", "color=navy:s=640x360:r=10:d=3", video=video)
    source = ingest({"a.mp4": data})
    unit, = core.store.units(source.id)
    assert (source.status, unit.kind, models.count("transcriptions")) == ("indexed", "frame", 0)
    asset = core.store.asset(unit.asset_id)
    assert (asset.width, asset.height) == (640, 360) and 0 <= unit.locator.t_start <= 3


def test_speech_has_times_and_sits_between_the_frames(core, ingest, tmp_path):
    data = make_media(tmp_path / "a.mp4", "testsrc=s=320x180:r=10:d=5", "sine=f=300:d=5", video="[0:v]null[v]", audio="1:a")
    source = ingest({"a.mp4": data})
    transcript, = [u for u in core.store.units(source.id) if u.kind == "transcript"]
    assert transcript.text == "The harbour opens at nine. Bring a lantern."
    assert (transcript.locator.t_start, transcript.locator.t_end, transcript.origin) == (0, 4, "asr")


def test_recording_without_speech_is_not_a_failure(core, ingest, models, tmp_path):
    source = ingest({"a.wav": make_media(tmp_path / "a.wav", "anullsrc=r=16000", audio="0:a", args=("-t", "2"))})
    assert (source.status, source.units, models.count("transcriptions")) == ("indexed", 1, 0)
    assert "No speech" in core.store.units(source.id)[0].text


def test_failed_transcript_keeps_the_frames(core, ingest, models, tmp_path):
    models.reply = lambda path, body: httpx.Response(400, text="bad audio") if "transcriptions" in path else None
    data = make_media(tmp_path / "a.mp4", "testsrc=s=320x180:r=10:d=3", "sine=f=300:d=3", video="[0:v]null[v]", audio="1:a")
    source = ingest({"a.mp4": data})
    assert source.status == "partial" and "No transcript" in source.error and source.units


def test_damaged_video_fails(ingest):
    source = ingest({"a.mp4": b"\0\0\0\x18ftypmp42 broken"})
    assert source.status == "failed" and "cannot be read as video" in source.error


# --- choosing frames


def card(seed: int) -> np.ndarray:
    """A picture of large random tiles."""
    tiles = np.random.default_rng(seed).integers(0, 256, (9, 16), np.uint8)
    return np.kron(tiles, np.ones((10, 10), np.uint8))


def noise(count: int, seed: int = 0):
    generator = np.random.default_rng(seed)
    return [generator.integers(0, 256, (90, 160), np.uint8) for _ in range(count)]


def test_brief_title_and_last_card_are_kept():
    title, end = card(1), card(2)
    chosen, seconds = frames.choose(iter([*noise(20), *[title] * 5, *noise(20, 1), *[end] * 5]))
    assert seconds == 10
    for wanted in (title, end):
        assert any(np.array_equal(frame.thumb, wanted) for frame in chosen)
    assert np.array_equal(chosen[-1].thumb, end)


def test_title_over_a_moving_background_is_kept():
    def shot(title):
        images = noise(10, 3)
        if title:
            for image in images:
                image[60:80, 20:100] = card(4)[60:80, 20:100]
        return images

    chosen, _ = frames.choose(iter([*shot(False), *shot(True), *shot(False)]))
    assert any(np.array_equal(f.thumb[60:80, 20:100], card(4)[60:80, 20:100]) for f in chosen)


def test_repeated_pictures_are_kept_once():
    a, b = card(5), card(6)
    chosen, _ = frames.choose(iter(([a] * 10 + [b] * 10) * 5))
    assert len(chosen) == 2


def test_content_that_fades_in_is_taken_when_it_is_clear():
    end = card(7).astype(float)
    fade = [(128 + (end - 128) * i / 12).astype(np.uint8) for i in range(13)]
    chosen, _ = frames.choose(iter(fade + [fade[-1]] * 10))
    assert any(np.abs(f.thumb.astype(int) - fade[-1]).mean() < 5 for f in chosen)


def test_number_of_frames_is_limited():
    slides = [image for seed in range(100) for image in [card(seed)] * 5]
    chosen, seconds = frames.choose(iter(slides))
    assert len(chosen) == frames.limit(seconds) == 28 and frames.limit(100_000) == 120
    assert np.array_equal(chosen[-1].thumb, slides[-1])


def test_grabbed_frame_matches_the_chosen_one(tmp_path):
    path = tmp_path / "a.mp4"
    boxes = ("[0:v]drawbox=x=0:y=0:w=300:h=360:color=yellow:t=fill:enable='lt(t,1.5)',"
             "drawbox=x=400:y=100:w=200:h=200:color=white:t=fill[v]")
    make_media(path, "color=navy:s=640x360:r=25:d=3", video=boxes)
    chosen, _ = frames.choose(frames.samples(path))
    assert len(chosen) == 2
    first = frames.grab(path, chosen[0])
    assert first.size == (640, 360) and first.getpixel((100, 100))[0] > 200


# --- audio


def test_long_audio_is_cut_in_the_pause(tmp_path):
    path = tmp_path / "long.wav"
    make_media(path, "sine=f=300:r=16000:d=330", audio="0:a", args=("-af", "volume=0:enable='between(t,285,287)'"))
    first, second = audio.extract(path, tmp_path)
    assert 285 <= first[1] <= 287 and first[1] == second[0] and round(second[1]) == 330


def test_words_stretched_over_music_are_not_speech():
    kept = audio.speech([(0, 3, "Good morning."), (3, 30, "Thank you."), (30, 32, "*"), (32, 33, "go"), (33, 34, "go"),
                         (34, 35, "go"), (35, 36, "go")])
    assert [text for _, _, text in kept] == ["Good morning.", "go", "go"]


@pytest.mark.parametrize("count", [1, 40, 400])
def test_passages_keep_all_words_and_order(count):
    segments = [(i * 3.0, i * 3.0 + 3, f"Sentence number {i}.") for i in range(count)]
    units = audio.units(segments)
    assert " ".join(u.text for u in units) == " ".join(text for _, _, text in segments)
    assert all(u.locator.t_end - u.locator.t_start <= 70 for u in units)
