"""Audio of a file: extraction, cutting at quiet moments, and grouping recognised speech into units."""
import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..core.models import Locator, UnitDraft
from .frames import INPUT
from .text import LIMIT, split

RATE = 16000
CHUNK = 300  # Seconds of audio per request.
SEARCH = 30  # The cut is made at the quietest moment of the last seconds of a chunk.
WINDOW = RATE // 2
SILENCE = 0.003  # Full scale is 1. Below this level, about -50 dB, there is nothing to recognise.

PASSAGE = 45.0  # Seconds, and characters, after which a transcript unit ends with the next segment.
PASSAGE_CHARS = 900
LONG_SEGMENT, SPARSE = 8.0, 1.5  # Seconds, and characters per second.

Segment = tuple[float, float, str]  # start, end, text


@dataclass(frozen=True)
class Media:
    duration: float
    video: bool
    audio: bool


def probe(path: Path) -> Media:
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-protocol_whitelist", "file", "-of", "json", "-show_entries",
         "stream=codec_type:stream_disposition=attached_pic:format=duration", str(path)], capture_output=True)
    try:
        info = json.loads(result.stdout)
        # Cover art of a music file is stored as a video stream.
        kinds = {s["codec_type"] for s in info["streams"] if not s.get("disposition", {}).get("attached_pic")}
        media = Media(float(info["format"].get("duration", 0)), "video" in kinds, "audio" in kinds)
    except (ValueError, KeyError):
        media = None
    if media is None or not (media.video or media.audio):
        raise ValueError("The file cannot be read as video or audio.")
    return media


def extract(source: Path, out: Path) -> list[tuple[float, float, Path]]:
    """The audio as mono files of at most `CHUNK` seconds, with start and end. Silent parts are left out."""
    raw = out / "audio.raw"
    subprocess.run([*INPUT, "-i", str(source), "-map", "0:a:0", "-ac", "1", "-ar", str(RATE), "-f", "s16le", str(raw)],
                   check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not raw.exists() or raw.stat().st_size < 2:
        raise ValueError("The audio track cannot be decoded.")
    samples = np.memmap(raw, np.int16, "r")
    chunks, start = [], 0
    while start < len(samples):
        end = min(start + CHUNK * RATE, len(samples))
        if end < len(samples):
            tail = _levels(samples[end - SEARCH * RATE:end])
            end += int(tail.argmin()) * WINDOW + WINDOW // 2 - SEARCH * RATE
        if _levels(samples[start:end]).max() > SILENCE:
            target = out / f"audio-{start}.mp3"
            subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "s16le", "-ar", str(RATE), "-ac", "1",
                            "-i", "pipe:0", "-b:a", "48k", str(target)], input=samples[start:end].tobytes(), check=True)
            chunks.append((start / RATE, end / RATE, target))
        start = end
    del samples
    raw.unlink()
    return chunks


def _levels(samples: np.ndarray) -> np.ndarray:
    """Loudness (RMS) of each half second."""
    if len(samples) < WINDOW:
        samples = np.pad(samples, (0, WINDOW - len(samples)))
    windows = samples[:len(samples) // WINDOW * WINDOW].reshape(-1, WINDOW)
    return np.array([np.sqrt(np.mean((window / 32768.0) ** 2)) for window in windows])


def speech(segments: list[Segment]) -> list[Segment]:
    """Segments that can be speech.

    Over music and noise the recogniser reports a few words stretched over a long time, or
    the same words again and again.
    """
    kept: list[Segment] = []
    for start, end, text in segments:
        sparse = end - start >= LONG_SEGMENT and len(text) < SPARSE * (end - start)
        repeated = len(kept) >= 2 and text == kept[-1][2] == kept[-2][2]
        if any(char.isalnum() for char in text) and not sparse and not repeated:
            kept.append((start, end, text))
    return kept


def units(segments: list[Segment]) -> list[UnitDraft]:
    """Passages of about `PASSAGE` seconds that end with a sentence where possible."""
    result: list[UnitDraft] = []
    current: list[Segment] = []

    def flush() -> None:
        for piece in split(" ".join(text for _, _, text in current), LIMIT):
            result.append(UnitDraft(kind="transcript", text=piece, origin="asr", locator=Locator(
                t_start=round(current[0][0], 2), t_end=round(current[-1][1], 2))))
        current.clear()

    for segment in segments:
        if current and segment[0] - current[-1][1] > 5:
            flush()
        current.append(segment)
        length = segment[1] - current[0][0]
        size = sum(len(text) + 1 for _, _, text in current)
        ends = segment[2].rstrip()[-1:] in tuple(".!?。！？")
        if (length >= PASSAGE or size >= PASSAGE_CHARS) and (ends or length >= 1.5 * PASSAGE
                                                            or size >= 1.5 * PASSAGE_CHARS):
            flush()
    if current:
        flush()
    return result
