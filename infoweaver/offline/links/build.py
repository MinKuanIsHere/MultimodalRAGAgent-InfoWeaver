"""Finds the links between the files of a library and replaces the stored ones.

No model is called: everything comes from the files, their stored text and their
properties, so the same library always gives the same links.
"""
import fcntl
import time
from collections import Counter, defaultdict
from collections.abc import Callable, Iterator
from concurrent.futures import ProcessPoolExecutor
from contextlib import contextmanager
from dataclasses import asdict
from itertools import combinations
from multiprocessing import get_context
from pathlib import Path
from typing import Any

from PIL import Image

from ...core.config import Settings
from ...core.models import Link, Unit
from ...core.paths import inside, locate
from ...core.store import Store
from . import pictures, sound, text
from .cache import Arrays, Compared
from .library import File, load, metres

PER_FILE = 8  # The default number of search hits: a list of this length is known to be usable for an agent.
SAME_PLACE = 200  # Metres. Positions of phones and cameras miss by some tens of metres.
WORKERS = 6


def build(store: Store, settings: Settings, workers: int = WORKERS) -> dict[str, Any]:
    """Store the links and return what was measured. If this raises, the last links stay.

    With more than one worker, call it in a process of its own: the workers are forks of it.
    """
    cache = settings.state_dir / "link-cache"
    cache.mkdir(exist_ok=True)
    with _alone(cache / "lock"):
        started, seconds = time.monotonic(), {}

        def timed(name: str, find: Callable[[], Any]) -> Any:
            began = time.monotonic()
            result = find()
            seconds[name] = round(time.monotonic() - began, 1)
            return result

        files = timed("load", lambda: load(store, settings))
        found: list[Link] = []
        for name, find in (("mentions", text.mentions), ("conversations", text.conversations),
                           ("passages", text.passages), ("identifiers", text.identifiers), ("names", text.names),
                           ("series", text.series), ("days", text.days), ("places", places),
                           ("pictures", lambda files: looks(files, store, settings, cache, workers)),
                           ("sounds", lambda files: sounds(files, settings, cache, workers))):
            found += timed(name, lambda: find(files))
        links = choose(found)
        store.save_links(links)
    return {"files": len(files), "links": len(links), "found": dict(Counter(link.type for link in found)),
            "seconds": seconds, "total_seconds": round(time.monotonic() - started, 1)}


@contextmanager
def _alone(path: Path) -> Iterator[None]:
    """One build at a time, also among processes. The next one reads the library after this one has ended."""
    with path.open("w") as file:
        fcntl.flock(file, fcntl.LOCK_EX)
        yield


def choose(found: list[Link]) -> list[Link]:
    """The strongest link for every two files, and at most `PER_FILE` for each file."""
    def order(link: Link) -> tuple:
        return -link.strength, link.type, sorted(end.source_id for end in link.ends), link.reason

    chosen, pairs, counts = [], set(), Counter()
    for link in sorted(found, key=order):
        pair = frozenset(end.source_id for end in link.ends)
        if pair not in pairs and all(counts[source_id] < PER_FILE for source_id in pair):
            chosen.append(link)
            counts.update(pair)
            pairs.add(pair)
    return chosen


def places(files: list[File]) -> list[Link]:
    links = []
    for a, b in combinations([file for file in files if file.place], 2):
        if (distance := metres(a.place, b.place)) <= SAME_PLACE:
            ends = tuple(file.end("file property GPS: {:.5f}, {:.5f}".format(*file.place)) for file in (a, b))
            links.append(Link(type="same_place", ends=ends, strength=0.55,
                              reason=f"The positions stored in both files are {distance:.0f} m apart."))
    return links


def _map(work: Callable, items: list, workers: int, chunk: int = 1) -> list:
    if workers == 1 or len(items) < 2:
        return list(map(work, items))
    with ProcessPoolExecutor(min(workers, len(items)), get_context("fork")) as pool:
        return list(pool.map(work, items, chunksize=chunk))


# --- sound


def _listen(path: Path):
    return sound.fingerprint(sound.read(path))


def sounds(files: list[File], settings: Settings, cache: Path, workers: int) -> list[Link]:
    recordings = {f"{file.source.id}-{file.source.sha256}": file for file in files
                  if file.source.media_type.startswith(("audio/", "video/"))}
    compared, arrays = Compared(cache / "sounds.json"), Arrays(cache / "sounds")
    matches, new = {}, compared.new(recordings)
    if new:
        prints = {name: arrays.get(name) for name in recordings}
        missing = [name for name in recordings if prints[name] is None]
        # Half of the workers, because ffmpeg uses several threads itself.
        for name, found in zip(missing, _map(_listen, [inside(*locate(settings, recordings[name].source.path))
                                                       for name in missing], max(1, workers // 2))):
            arrays.put(name, found)
            prints[name] = found
        for a, b in combinations(recordings, 2):
            if a in new or b in new:
                # The shorter one is looked for in the longer one.
                shorter, longer = sorted((a, b), key=lambda name: len(prints[name]))
                if match := sound.compare(prints[shorter], prints[longer]):
                    matches[shorter, longer] = asdict(match)
    matches = compared.update(recordings, matches)
    arrays.keep(recordings)
    return [_heard(recordings[a], recordings[b], sound.SoundMatch(**match)) for (a, b), match in matches.items()]


def _heard(a: File, b: File, match: sound.SoundMatch) -> Link:
    at = [(match.start, match.end), (match.start + match.offset, match.end + match.offset)]
    ends = tuple(file.end(f"sound from {_clock(start)} to {_clock(end)}", _at(file.units, start, end))
                 for file, (start, end) in zip((a, b), at))
    return Link(type="same_audio", ends=ends, strength=1.0,
                reason=f"The same recording is heard in both files for {match.seconds:.0f} seconds: "
                       f"{_clock(at[0][0])}–{_clock(at[0][1])} in {a.name} and "
                       f"{_clock(at[1][0])}–{_clock(at[1][1])} in {b.name}.")


def _at(units: list[Unit], start: float, end: float) -> Unit:
    """The unit that covers most of a time span, preferring speech, because it is a sound that is shared."""
    def shared(unit: Unit) -> tuple:
        where = unit.locator
        last = where.t_end if where.t_end is not None else where.t_start
        return (min(last, end) >= max(where.t_start, start), unit.kind == "transcript",
                min(last, end) - max(where.t_start, start))
    timed = [unit for unit in units if unit.locator.t_start is not None]
    return max(timed, key=shared) if timed else units[0]


def _clock(seconds: float) -> str:
    return f"{int(seconds) // 60}:{int(seconds) % 60:02}"


# --- pictures


def _look(path: Path) -> pictures.Described:
    with Image.open(path) as image:
        return pictures.describe(image)


_described: list[pictures.Described] = []  # Shared with the worker processes when they start.
_todo: list[tuple[int, list[int]]] = []  # A picture, and the ones it has to be compared with.


def _matches(row: int) -> list[tuple[int, int, pictures.Match]]:
    index, others = _todo[row]
    return [(index, other, match) for other in others
            if (match := pictures.compare(_described[index], _described[other]))]


def looks(files: list[File], store: Store, settings: Settings, cache: Path, workers: int) -> list[Link]:
    """Pictures and video frames that show the same thing.

    Whole PDF pages are left out. A picture on a page is too small there to be recognised.
    """
    shown = [(file, unit) for file in files for unit in file.units if unit.kind in ("image", "frame") and unit.asset_id
             and file.source.media_type.startswith(("image/", "video/"))]
    names = [unit.asset_id for _, unit in shown]
    compared = Compared(cache / "pictures.json")
    matches, new = {}, compared.new(names)
    if new:
        _described[:] = _map(_look, [inside(settings.state_dir, store.asset(name).path) for name in names], workers, 4)
        _todo[:] = [(i, others) for i, (file, _) in enumerate(shown)
                    if (others := [j for j in range(i + 1, len(shown)) if shown[j][0] is not file
                                   and (names[i] in new or names[j] in new)])]
        for index, other, match in (item for row in _map(_matches, list(range(len(_todo))), workers, 4) for item in row):
            matches[names[index], names[other]] = asdict(match)
        _described.clear()
        _todo.clear()
    matches = compared.update(names, matches)

    units_of, pairs = defaultdict(list), defaultdict(list)  # Several units can describe one picture.
    for index, name in enumerate(names):
        units_of[name].append(index)
    for index, other, match in sorted(((index, other, pictures.Match(**match)) for (a, b), match in matches.items()
                                       for index in units_of[a] for other in units_of[b]), key=lambda item: item[:2]):
        pairs[shown[index][0].source.id, shown[other][0].source.id].append((index, other, match))
    links = []
    for found in pairs.values():
        index, other, match = max(found, key=lambda item: (item[2].same_picture, item[2].points))
        same, points = match.same_picture, match.points
        reason = (f"In reduced grey copies of both pictures, {points} points lie in the same arrangement and the grey values "
                  f"agree (correlation {match.likeness:.2f}). Text, colours, the background and other details were not "
                  "compared and can still differ: view both." if same else
                  f"{points} details lie in the same arrangement in both pictures, but the rest differs "
                  f"(correlation {match.likeness:.2f}): the same thing in another version or from another position.")
        if len(found) > 1:
            reason += f" {len(found)} pairs of pictures in these files match."
        ends = tuple(file.end(_describe_place(unit), unit) for file, unit in (shown[index], shown[other]))
        links.append(Link(type="same_picture" if same else "same_view", ends=ends, reason=reason,
                          strength=0.98 if same else 0.92))
    return links


def _describe_place(unit: Unit) -> str:
    return "the picture" if unit.kind == "image" else f"the frame at {_clock(unit.locator.t_start)}"
