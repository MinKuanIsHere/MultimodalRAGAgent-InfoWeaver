"""Finds pictures that show the same thing by matching small details and checking that their arrangement agrees.

Each picture gets a few hundred corner points with a description of the gradients around
them (the idea of SIFT). Two pictures match when many points agree on one common move,
turn, stretch and size. Similar subjects do not pass: their details differ or lie elsewhere.
"""
from dataclasses import dataclass
from functools import cache

import numpy as np
from PIL import Image

SIDE = 640  # Long side of the copy that is examined.
SIZES = (1.0, 0.71, 0.5, 0.35, 0.25)  # Copies in which points are found, so the same thing may differ in size.
POINTS = 500  # Most points per picture.
PATCH = 16  # Samples across the area that describes a point.
STEP = 1.5  # Pixels between the samples.
MARGIN = int(PATCH / 2 * STEP * 1.5) + 2

DISTINCT = 0.8  # A match must be clearly nearer than the second best. 0.8 is the value of the SIFT paper.
FEW = 4  # Clear matches among the strongest points below which a pair is not examined further.
NEAR = 0.015 * SIDE  # Pixels by which a matched point may miss its expected place.
ROUGH = 0.04 * SIDE  # The same for the first guess, which comes from a single point.
# Pictures compared with mirrored ones cannot truly match, so they show what chance alone reaches: in a measurement
# 4 points at most in 27,888 pairs, apart from one symmetrical portrait.
# The limit is well above that, because real pictures also share repeated details such as letters or windows.
MIN_POINTS = 16
MIN_SHARE = 0.25  # Share of the matches that must agree, against pictures with many repeated details.

SAME = 0.9  # Correlation of the grey values where both overlap: one picture, whatever its brightness.
COVERED = 0.8  # Share of one picture that the overlap must cover.


@dataclass(frozen=True)
class Described:
    places: np.ndarray  # x, y in the examined copy, one row per point.
    sizes: np.ndarray
    angles: np.ndarray
    details: np.ndarray  # One unit vector per point.
    strong: np.ndarray  # Rows of the clearest third of the points, of every size.
    grey: np.ndarray  # Whole numbers, to hold many pictures in memory.


@dataclass(frozen=True)
class Match:
    points: int  # Details that agree.
    same_picture: bool  # Also equal in between: a copy, crop or other version.
    likeness: float  # Correlation of the grey values where the pictures overlap.
    covered: float  # The larger share of a picture that the overlap covers.


@cache
def _kernel(sigma: float) -> np.ndarray:
    reach = int(3 * sigma + 0.5)
    values = np.exp(-np.arange(-reach, reach + 1) ** 2 / (2 * sigma ** 2))
    return (values / values.sum()).astype(np.float32)


def _blur(image: np.ndarray, sigma: float) -> np.ndarray:
    for _ in range(2):
        kernel = _kernel(sigma)
        padded = np.pad(image, ((len(kernel) // 2,) * 2, (0, 0)), "edge")
        image = sum(weight * padded[i:i + len(image)] for i, weight in enumerate(kernel)).T
    return image


def describe(image: Image.Image) -> Described:
    image.draft("L", (2 * SIDE, 2 * SIDE))  # Large JPEG files are read several times faster.
    small = (image.convert("RGBA") if image.mode == "P" else image).convert("L")
    factor = SIDE / max(small.size)
    small = small.resize([max(1, round(side * factor)) for side in small.size], Image.Resampling.BICUBIC
                         if factor > 1 else Image.Resampling.BOX)
    found = []
    total = sum(size ** 2 for size in SIZES)
    for size in SIZES:
        level = small.resize([max(1, round(side * size)) for side in small.size], Image.Resampling.BOX)
        if min(level.size) > 2 * MARGIN:
            found.append(_points(np.asarray(level, np.float32), size, round(POINTS * size ** 2 / total) + 20))
    places, sizes, angles, details = (np.concatenate(part) for part in zip(*found)) if found else (
        np.zeros((0, 2), np.float32), np.zeros(0, np.float32), np.zeros(0, np.float32), np.zeros((0, 128), np.float32))
    counts = [len(part[0]) for part in found]
    strong = [np.arange(count // 3) + sum(counts[:i]) for i, count in enumerate(counts)]
    return Described(places, sizes, angles, details, np.concatenate([np.zeros(0, int), *strong]), np.asarray(small))


def _points(grey: np.ndarray, size: float, most: int) -> tuple[np.ndarray, ...]:
    smooth = _blur(grey, 1.2)
    dy, dx = np.gradient(smooth)
    xx, yy, xy = _blur(dx * dx, 2.0), _blur(dy * dy, 2.0), _blur(dx * dy, 2.0)
    corner = xx * yy - xy ** 2 - 0.05 * (xx + yy) ** 2
    inner = corner[1:-1, 1:-1]
    peak = np.all([inner >= corner[1 + y:corner.shape[0] - 1 + y, 1 + x:corner.shape[1] - 1 + x]
                   for y in (-1, 0, 1) for x in (-1, 0, 1)], axis=0) & (inner > 25.0)
    ys, xs = np.nonzero(peak)
    ys, xs = ys + 1, xs + 1
    inside = (ys >= MARGIN) & (ys < grey.shape[0] - MARGIN) & (xs >= MARGIN) & (xs < grey.shape[1] - MARGIN)
    ys, xs = ys[inside], xs[inside]
    strongest = np.argsort(-corner[ys, xs], kind="stable")[:most]
    ys, xs = ys[strongest], xs[strongest]
    length, direction = np.hypot(dx, dy), np.arctan2(dy, dx)

    # The main direction around each point, so that turned pictures match.
    offsets = np.mgrid[-8:9, -8:9].reshape(2, -1)
    offsets = offsets[:, (offsets ** 2).sum(0) <= 64]
    around = ys[:, None] + offsets[0], xs[:, None] + offsets[1]
    weight = length[around] * np.exp(-(offsets ** 2).sum(0) / 32)
    bins = np.round(direction[around] / (2 * np.pi) * 36).astype(int) % 36
    votes = _sum_bins(bins, weight, 36)
    votes = votes + np.roll(votes, 1, 1) + np.roll(votes, -1, 1)
    angles = votes.argmax(1) * (2 * np.pi / 36)

    # Gradients on a turned grid, collected in 4 × 4 areas of 8 directions.
    line = (np.arange(PATCH) - (PATCH - 1) / 2) * STEP
    gy, gx = (axis.ravel() for axis in np.meshgrid(line, line, indexing="ij"))
    cos, sin = np.cos(angles)[:, None], np.sin(angles)[:, None]
    at = (np.round(ys[:, None] + gx * sin + gy * cos).astype(int), np.round(xs[:, None] + gx * cos - gy * sin).astype(int))
    weight = length[at] * np.exp(-(gx ** 2 + gy ** 2) / (2 * (PATCH / 2 * STEP) ** 2))
    turned = ((direction[at] - angles[:, None]) % (2 * np.pi)) / (2 * np.pi) * 8
    low = np.floor(turned)
    share = turned - low
    area = (np.arange(PATCH) // 4)[:, None] * 4 + np.arange(PATCH) // 4
    base = area.ravel()[None] * 8
    details = (_sum_bins(base + low.astype(int) % 8, weight * (1 - share), 128)
               + _sum_bins(base + (low.astype(int) + 1) % 8, weight * share, 128))
    details = np.sqrt(details / np.maximum(details.sum(1, keepdims=True), 1e-6))
    places = np.stack([xs, ys], 1) / size
    return (places.astype(np.float32), np.full(len(xs), 1 / size, np.float32), angles.astype(np.float32),
            details.astype(np.float32))


def _sum_bins(bins: np.ndarray, weight: np.ndarray, count: int) -> np.ndarray:
    rows = np.arange(len(bins))[:, None] * count
    return np.bincount((rows + bins).ravel(), weight.ravel(), len(bins) * count).reshape(len(bins), count)


def compare(a: Described, b: Described) -> Match | None:
    """How two pictures match, or None."""
    if min(len(a.places), len(b.places)) < MIN_POINTS:
        return None
    # Nearly all pairs have nothing in common, and a third of the points is enough to see that.
    if len(_clear(a.details[a.strong], b.details[b.strong])[0]) < FEW:
        return None
    ia, ib = _clear(a.details, b.details)
    if len(ia) < MIN_POINTS:
        return None
    move, agree = _arrangement(a, b, ia, ib)
    points = min(len(np.unique(np.round(places[index[agree]] / 4), axis=0))
                 for places, index in ((a.places, ia), (b.places, ib))) if agree.any() else 0
    if points < MIN_POINTS or points < MIN_SHARE * len(ia):
        return None
    likeness, covered = _overlay(a.grey, b.grey, move)
    return Match(points, likeness >= SAME and covered >= COVERED, likeness, covered)


def _clear(a: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Rows of `a` and `b` that are each other's nearest, and clearly nearer than the second nearest."""
    near = a @ b.T
    rows, best, back = np.arange(len(near)), near.argmax(1), near.argmax(0)
    first = near[rows, best]
    near[rows, best] = -1
    # For unit vectors the squared distance is 2 - 2 × similarity.
    clear = (1 - first < DISTINCT ** 2 * (1 - near.max(1))) & (back[best] == rows)
    return rows[clear], best[clear]


def _arrangement(a: Described, b: Described, ia: np.ndarray, ib: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """The 2 × 3 matrix from `a` to `b` on which most matches agree, and which ones do."""
    pa, pb = a.places[ia].astype(np.float64), b.places[ib].astype(np.float64)
    # Every match alone gives a guess: how far to turn, resize and move.
    turn, size = b.angles[ib] - a.angles[ia], b.sizes[ib] / a.sizes[ia]
    cos, sin = np.cos(turn) * size, np.sin(turn) * size
    x = cos[:, None] * (pa[None, :, 0] - pa[:, None, 0]) - sin[:, None] * (pa[None, :, 1] - pa[:, None, 1])
    y = sin[:, None] * (pa[None, :, 0] - pa[:, None, 0]) + cos[:, None] * (pa[None, :, 1] - pa[:, None, 1])
    miss = np.hypot(x + pb[:, None, 0] - pb[None, :, 0], y + pb[:, None, 1] - pb[None, :, 1])
    agree = miss[(miss < ROUGH).sum(1).argmax()] < ROUGH
    move = np.zeros((2, 3))
    ones = np.column_stack([pa, np.ones(len(pa))])
    for limit in (ROUGH, NEAR, NEAR, NEAR):
        if agree.sum() < 4:
            return move, np.zeros(len(pa), bool)
        move = np.linalg.lstsq(ones[agree], pb[agree], rcond=None)[0].T
        agree = np.hypot(*(ones @ move.T - pb).T) < limit
    stretch = np.linalg.svd(move[:, :2], compute_uv=False)
    # A flattened or mirrored arrangement is not a view of the same thing.
    if np.linalg.det(move[:, :2]) <= 0 or stretch[1] < 0.15 or stretch[0] > 4 * stretch[1]:
        agree[:] = False
    return move, agree


def _overlay(a: np.ndarray, b: np.ndarray, move: np.ndarray) -> tuple[float, float]:
    """Correlation of the grey values where the pictures overlap, and the larger share of one of them covered."""
    a, b = (_blur(grey.astype(np.float32), 2.0) for grey in (a, b))
    ys, xs = (axis.ravel() for axis in np.mgrid[0:a.shape[0]:4, 0:a.shape[1]:4])
    tx, ty = np.round(move @ np.stack([xs, ys, np.ones(len(xs))])).astype(int)
    inside = (tx >= 0) & (tx < b.shape[1]) & (ty >= 0) & (ty < b.shape[0])
    if inside.sum() < 50:
        return 0.0, 0.0
    first, second = a[ys[inside], xs[inside]], b[ty[inside], tx[inside]]
    covered = max(float(inside.mean()), float(inside.sum() * 16 * abs(np.linalg.det(move[:, :2])) / b.size))
    if min(first.std(), second.std()) < 1:
        return 0.0, covered
    return round(float(np.corrcoef(first, second)[0, 1]), 3), round(min(covered, 1.0), 3)
