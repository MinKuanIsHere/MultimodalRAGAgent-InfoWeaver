"""Chooses the frames of a video that are worth keeping.

The video is sampled as small grey thumbnails, one at a time, so length does not matter.
Each thumbnail is divided into blocks. A block is settled when it has not changed for a
moment. Settled blocks that differ from the last chosen frame are new content that a viewer
had time to see: a slide, a title or an end card, even while something else keeps moving.
Shots without settled content are represented by their calmest moment.
"""
import io
import subprocess
from collections import deque
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

RATE = 5  # Samples per second.
WIDTH, HEIGHT, BLOCK = 160, 90, 10
STEADY = 2.5  # Mean grey difference (0-255) of a block that is not changing.
CHANGED = 12.0  # Mean grey difference of a block that shows something else.
SETTLE = 3  # Samples back that a settled block must still look the same: 0.6 seconds.
NEW_BLOCKS = 3  # Settled blocks that must differ to count as new content.
SAME_SHOT = 0.4  # Frames that differ in more than this share of blocks show different scenes.
ALMOST = 0.1  # Moving frames repeat each other below this share. Low, so new words on a sign count.

CUT = 0.6  # Share of blocks that change at once when the shot changes...
SAME_TONES = 0.85  # ...unless the frames share this much of their grey values: then texture is moving...
SAME_PATTERN = 0.7  # ...or correlate this much: then it is a fade.

IMPROVE = 2.0  # Seconds in which a chosen frame is replaced by a clearer one, for content that fades in.
REPEATED = 0.9  # Correlation of two frames that show the same picture, whatever their brightness.
MOVING_EVERY = 8.0  # Seconds between frames of a long shot that never settles.
PLAIN = 5.0  # Standard deviation of an empty frame, such as a fade to black.

# Each decoder thread holds several full frames, so one per processor core costs too much memory.
INPUT = ["ffmpeg", "-nostdin", "-loglevel", "error", "-protocol_whitelist", "file,pipe", "-threads", "4"]


@dataclass
class Frame:
    time: float
    thumb: np.ndarray
    settled: np.ndarray | None  # Which blocks hold settled content. None for a moving shot.
    until: float | None = None  # When the settled content was replaced.


def limit(duration: float) -> int:
    """Most frames to keep: 20 for a minute, never more than 120."""
    return min(120, 8 + int(duration / 5))


def samples(video: Path) -> Iterator[np.ndarray]:
    """Grey thumbnails at `RATE` per second."""
    command = [*INPUT, "-i", str(video), "-map", "0:V:0", "-vf", f"fps={RATE},scale={WIDTH}:{HEIGHT}:flags=area",
               "-pix_fmt", "gray", "-f", "rawvideo", "-"]
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
        try:
            while len(data := process.stdout.read(WIDTH * HEIGHT)) == WIDTH * HEIGHT:
                yield np.frombuffer(data, np.uint8).reshape(HEIGHT, WIDTH)
        finally:
            process.kill()


def difference(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Mean grey difference of every block."""
    delta = np.abs(a.astype(np.int16) - b)
    return delta.reshape(HEIGHT // BLOCK, BLOCK, WIDTH // BLOCK, BLOCK).mean((1, 3))


def _correlation(a: np.ndarray, b: np.ndarray) -> float:
    """How alike two pictures are apart from brightness and contrast. 0 if one of them is plain."""
    if min(a.std(), b.std()) < 1:
        return 0.0
    return float(np.corrcoef(a.ravel(), b.ravel())[0, 1])


def _is_cut(before: np.ndarray, after: np.ndarray) -> bool:
    if (difference(before, after) > CHANGED).mean() < CUT:
        return False
    counts = [np.bincount(image.ravel() >> 3, minlength=32) for image in (before, after)]
    common_tones = np.minimum(*counts).sum() / before.size
    return common_tones < SAME_TONES and _correlation(before, after) < SAME_PATTERN


def choose(thumbs: Iterator[np.ndarray]) -> tuple[list[Frame], float]:
    """The chosen frames in order of time, and how many seconds were read."""
    found: list[Frame] = []
    recent: deque[np.ndarray] = deque(maxlen=SETTLE)
    calmest: tuple[float, float, np.ndarray] | None = None  # motion, time, thumbnail of the current shot
    covered = False  # Whether the current shot already has a frame.
    pending = 0  # New settled blocks at the previous sample.
    count = 0

    def add(frame: Frame) -> None:
        nonlocal covered, calmest
        found.append(frame)
        covered, calmest = True, None

    for thumb in thumbs:
        time = count / RATE
        count += 1
        if recent:
            if _is_cut(recent[-1], thumb):
                if not covered and calmest:
                    add(Frame(calmest[1], calmest[2], None))
                covered, calmest, pending = False, None, 0
            motion = float(difference(thumb, recent[-1]).mean())
            if thumb.std() > PLAIN and (calmest is None or motion < calmest[0]):
                calmest = motion, time, thumb
        last = found[-1] if found else None
        changed = difference(thumb, last.thumb) > CHANGED if last else np.ones((HEIGHT // BLOCK, WIDTH // BLOCK), bool)
        if last and last.settled is not None:
            if last.until is None and changed[last.settled].mean() > 0.5:
                last.until = time
            if (time - last.time <= IMPROVE and thumb.std() > 1.02 * last.thumb.std()
                    and _correlation(thumb, last.thumb) > REPEATED):
                last.time, last.thumb = time, thumb
                changed[:] = False
        if len(recent) == SETTLE and thumb.std() > PLAIN:
            settled = np.all([difference(thumb, other) <= STEADY for other in recent], axis=0)
            new = int((settled & changed).sum())
            # Waiting until the number stops growing lets a slide or title finish appearing.
            if NEW_BLOCKS <= new <= pending:
                add(Frame(time, thumb, settled))
                new = 0
            elif calmest and time - (last.time if last else 0) >= MOVING_EVERY and changed.mean() >= SAME_SHOT:
                add(Frame(calmest[1], calmest[2], None))
            pending = new
        recent.append(thumb)
    if calmest and not covered:
        add(Frame(calmest[1], calmest[2], None))
    if not found and recent:
        add(Frame(0.0, recent[0], None))
    found.sort(key=lambda frame: frame.time)
    return _thin(_unique(found), limit(count / RATE)), count / RATE


def _unique(frames: list[Frame]) -> list[Frame]:
    """Without frames that repeat an earlier one anywhere in the video."""
    kept: list[Frame] = []
    for frame in frames:
        for other in kept:
            changed = difference(frame.thumb, other.thumb) > CHANGED
            if frame.settled is not None:
                repeated = changed[frame.settled].sum() < NEW_BLOCKS and changed.mean() < SAME_SHOT
            else:
                repeated = changed.mean() < ALMOST
            if repeated:
                break
        else:
            kept.append(frame)
    return kept


def _thin(frames: list[Frame], most: int) -> list[Frame]:
    """At most `most` frames. Moving shots go first, then whatever differs least from its neighbours.

    The last frame always stays, because videos tend to end on their message.
    """
    frames = list(frames)

    def distance(a: Frame, b: Frame) -> float:
        return float(difference(a.thumb, b.thumb).mean())

    # steps[i] is the distance from frame i to the one before it.
    steps = [float("inf"), *map(distance, frames, frames[1:])]
    while len(frames) > most:
        index = min(range(len(frames) - 1),
                    key=lambda i: (frames[i].settled is not None, min(steps[i], steps[i + 1])))
        del frames[index], steps[index]
        steps[index] = distance(frames[index - 1], frames[index]) if index else float("inf")
    return frames


def grab(video: Path, frame: Frame) -> Image.Image:
    """The frame in its original resolution."""
    best: tuple[float, Image.Image] | None = None
    # Seeking and sampling round differently, which matters next to a cut.
    for offset in (0, -0.1, 0.1, -0.2, -0.5, -1):
        command = [*INPUT, "-ss", f"{max(frame.time + offset, 0):.3f}", "-i", str(video), "-map", "0:V:0",
                   "-frames:v", "1", "-c:v", "ppm", "-f", "image2pipe", "-"]
        data = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout
        if not data:
            continue
        image = Image.open(io.BytesIO(data))
        image.load()
        thumb = np.asarray(image.convert("L").resize((WIDTH, HEIGHT), Image.Resampling.BOX))
        distance = float((difference(thumb, frame.thumb) > CHANGED).mean())
        if best is None or distance < best[0]:
            best = distance, image
        if distance < 0.05:
            break
    if best is None:
        raise ValueError("The frame could not be decoded.")
    return best[1]
