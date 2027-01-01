"""Recordings are compared by their loudest tones, so a part of a recording is found in the whole one."""
import numpy as np

from infoweaver.offline.links import sound
from infoweaver.offline.links.sound import RATE, compare, fingerprint


def tune(seed: int, seconds: float) -> np.ndarray:
    """Random notes of a fifth of a second."""
    random = np.random.default_rng(seed)
    time = np.arange(int(RATE * 0.2)) / RATE
    notes = [sum(np.sin(2 * np.pi * f * time) for f in random.uniform(200, 3500, 3)) * np.hanning(len(time))
             for _ in range(int(seconds * 5))]
    return (np.concatenate(notes) * 6000).astype(np.int16)


def test_a_part_is_found_with_its_place():
    whole = tune(1, 30)
    part = (whole[RATE * 12:RATE * 20] * 0.5 + np.random.default_rng(0).normal(0, 150, RATE * 8)).astype(np.int16)
    match = compare(fingerprint(part), fingerprint(whole))
    assert match is not None and abs(match.offset - 12) < 0.2
    assert match.seconds > 6


def test_the_size_of_the_blocks_does_not_matter(monkeypatch):
    samples = tune(1, 30)
    whole = fingerprint(samples)
    monkeypatch.setattr(sound, "BLOCK", 100)
    assert len(whole) > 100 and np.array_equal(fingerprint(samples), whole)


def test_other_recordings_do_not_match():
    assert compare(fingerprint(tune(1, 30)), fingerprint(tune(2, 30))) is None


def test_silence_matches_nothing():
    silence = np.zeros(RATE * 10, np.int16)
    assert compare(fingerprint(silence), fingerprint(silence)) is None


def test_very_short_sound_is_accepted():
    assert compare(fingerprint(np.zeros(10, np.int16)), fingerprint(tune(1, 5))) is None
