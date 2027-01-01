"""Finds the same recording in two files by pairs of loud tones and the time between them.

The pairs survive compression, noise and a change of volume. Two files share a recording when
many pairs occur in both with one constant shift in time.
"""
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..frames import INPUT

RATE = 8000
WINDOW, HOP = 1024, 256  # Samples: 128 ms, every 32 ms.
NEXT = 5  # Tones that each tone is paired with...
REACH = 60  # ...within this many steps, about two seconds.
SECOND = RATE / HOP
AROUND = 7  # Steps before and after a tone in which it has to be the loudest.
BLOCK = 2000  # Steps worked on at a time, about a minute.

# By chance a few pairs agree on a shift. A real match has several in every second, for some seconds.
MIN_PAIRS = 20
MIN_SECONDS = 3.0


@dataclass(frozen=True)
class SoundMatch:
    offset: float  # Seconds into the second file at which the first one starts.
    start: float  # The shared part, in seconds of the first file.
    end: float
    pairs: int

    @property
    def seconds(self) -> float:
        return self.end - self.start


def read(path: Path) -> np.ndarray:
    """The sound as mono samples. Empty if the file has none."""
    result = subprocess.run([*INPUT, "-i", str(path), "-map", "0:a:0", "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-"],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    return np.frombuffer(result.stdout[:len(result.stdout) // 2 * 2], np.int16)


def _levels(samples: np.ndarray, first: int, last: int) -> np.ndarray:
    """How loud every tone is, one row per step."""
    frames = np.lib.stride_tricks.sliding_window_view(samples, WINDOW)[first * HOP:last * HOP:HOP]
    return np.log1p(np.abs(np.fft.rfft(frames * np.hanning(WINDOW).astype(np.float32), axis=1)).astype(np.float32))


def _loudest(levels: np.ndarray, limit: float) -> tuple[np.ndarray, np.ndarray]:
    """Steps and tones that are the loudest of their surroundings: 7 steps and about 110 Hz to each side."""
    times, tones = np.nonzero(levels > limit)
    padded = np.pad(levels, ((AROUND, AROUND), (14, 14)), constant_values=-1)
    for steps_away, tones_away in [(i, 0) for i in range(-AROUND, AROUND + 1)] + [(0, i) for i in range(-14, 15)]:
        # Few places are left after the first comparisons, so the rest costs little.
        loudest = levels[times, tones] >= padded[times + AROUND + steps_away, tones + 14 + tones_away]
        times, tones = times[loudest], tones[loudest]
    return times, tones


def fingerprint(samples: np.ndarray) -> np.ndarray:
    """Rows of (pair of tones, time step), sorted."""
    steps = (len(samples) - WINDOW) // HOP + 1
    if steps < 3:
        return np.zeros((0, 2), np.int64)
    # Long recordings are read in blocks. Only the median needs all levels at once, and it may use up their memory.
    blocks = [(first, min(first + BLOCK, steps)) for first in range(0, steps, BLOCK)]
    levels = np.empty((steps, WINDOW // 2 + 1), np.float32)
    for first, last in blocks:
        levels[first:last] = _levels(samples, first, last)
    limit = max(float(np.median(levels, overwrite_input=True)) + 1.5, 4.0)
    del levels
    found = []
    for first, last in blocks:
        start = max(0, first - AROUND)
        times, tones = _loudest(_levels(samples, start, min(last + AROUND, steps)), limit)
        times += start
        own = (times >= first) & (times < last)
        found.append((times[own], tones[own]))
    times, tones = (np.concatenate(part) for part in zip(*found))
    rows = []
    for ahead in range(1, NEXT + 1):
        gap = times[ahead:] - times[:-ahead]
        near = (gap > 0) & (gap <= REACH)
        rows.append(np.stack([(tones[:-ahead][near] * 1024 + tones[ahead:][near]) * 64 + gap[near],
                              times[:-ahead][near]], 1))
    found = np.concatenate(rows) if rows else np.zeros((0, 2), np.int64)
    return found[np.lexsort((found[:, 1], found[:, 0]))]


def compare(a: np.ndarray, b: np.ndarray) -> SoundMatch | None:
    first, last = np.searchsorted(b[:, 0], a[:, 0], "left"), np.searchsorted(b[:, 0], a[:, 0], "right")
    counts = last - first
    if not counts.sum():
        return None
    rows = np.repeat(np.arange(len(a)), counts)
    others = np.arange(counts.sum()) - np.repeat(np.cumsum(counts) - counts, counts) + np.repeat(first, counts)
    shifts = b[others, 1] - a[rows, 1]
    values, votes = np.unique(shifts, return_counts=True)
    shift = values[votes.argmax()]
    agree = np.abs(shifts - shift) <= 1
    times = np.unique(a[rows[agree], 1])
    start, end = (float(value) for value in np.percentile(times, [2, 98]) / SECOND)
    if agree.sum() < MIN_PAIRS or end - start < MIN_SECONDS or agree.sum() < 2 * (end - start):
        return None
    return SoundMatch(round(float(shift / SECOND), 1), round(start, 1), round(end, 1), int(agree.sum()))
