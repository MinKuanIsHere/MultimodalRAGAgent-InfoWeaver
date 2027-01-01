"""How the last import of each source went, summed up from the events of its job."""
import json
import threading
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from .db import Database
from .models import ImportRecord, ImportStages
from .store import INTERRUPTED


@dataclass
class _Attempt:
    """One `source.started` and what followed it."""
    job_id: str
    started_at: str
    finished: dict[str, Any] | None = None
    finished_at: str = ""
    stages: dict[str, list[tuple[int, int]]] = field(default_factory=dict)  # (end, ms) of each part
    calls: int = 0
    failed: int = 0
    unreported: int = 0
    tokens: list[int] = field(default_factory=lambda: [0, 0])
    alone: bool = False  # The only source of its job, so every call of the job is its own.

    def add_call(self, payload: dict[str, Any]) -> None:
        self.calls += 1
        self.failed += payload["error"] is not None
        tokens = payload["input_tokens"], payload["output_tokens"]
        self.unreported += tokens == (None, None)
        self.tokens = [total + (number or 0) for total, number in zip(self.tokens, tokens)]

    def record(self) -> ImportRecord:
        # Events from before calls had a `source_id` do not have `cached` either.
        cached = self.finished.get("cached")
        counted = cached is not None or self.alone
        tokens = self.tokens if counted and (self.unreported < self.calls or not self.calls) else (None, None)
        return ImportRecord(
            job_id=self.job_id, status=self.finished["status"], started_at=self.started_at,
            finished_at=self.finished_at, ms=_ms(self.finished_at) - _ms(self.started_at),
            stages=ImportStages(**{name: _covered(parts) for name, parts in self.stages.items()}),
            model_calls=self.calls if counted else None, failed_calls=self.failed if counted else None, cached=cached,
            input_tokens=tokens[0], output_tokens=tokens[1], unreported_calls=self.unreported if counted else None)


class ImportLog:
    """Keeps running sums in memory and reads only events that are new since the last call."""

    def __init__(self, db: Database):
        self._db = db
        self._lock = threading.Lock()
        self._seq = 0
        self._totals: dict[str, int] = {}  # Sources per stream.
        self._attempts: dict[tuple[str, str], _Attempt] = {}  # The latest by stream and source.
        self._done: dict[str, _Attempt] = {}  # The last finished one by source.
        self._records: dict[str, ImportRecord] = {}  # Replaced, never changed, so callers can keep it.

    def latest(self) -> dict[str, ImportRecord]:
        """The last finished import by source id. A running or interrupted import does not count.

        Do not call this inside `Database.write`: the events of that transaction may still be rolled back.
        """
        with self._lock:
            newest = self._db.read("SELECT COALESCE(MAX(seq), 0) FROM events")[0][0]
            # LIKE cannot use the index on `stream`, so SQLite reads the few new rows by `seq`.
            rows = self._db.read("""SELECT stream, ts, type, payload FROM events
                WHERE seq > ? AND seq <= ? AND stream LIKE 'job:%' ORDER BY seq""", (self._seq, newest))
            for row in rows:
                self._add(row["stream"], row["ts"], row["type"], json.loads(row["payload"]))
            self._seq = newest
            if rows:
                self._records = {source_id: attempt.record() for source_id, attempt in self._done.items()}
            return self._records

    def _add(self, stream: str, ts: str, kind: str, payload: dict[str, Any]) -> None:
        if kind == "job.started":
            self._totals[stream] = payload["total"]
        elif kind == "source.started":
            self._attempts[stream, payload["source_id"]] = _Attempt(
                stream.removeprefix("job:"), ts, alone=self._totals.get(stream) == 1)
        elif attempt := self._find(stream, payload.get("source_id")):
            if kind == "source.stage":
                attempt.stages.setdefault(payload["stage"], []).append((_ms(ts), payload["ms"]))
            elif kind == "model.called":
                attempt.add_call(payload)
            elif kind == "source.finished" and payload["error"] != INTERRUPTED:
                attempt.finished, attempt.finished_at = payload, ts
                self._done[payload["source_id"]] = attempt

    def _find(self, stream: str, source_id: str | None) -> _Attempt | None:
        if source_id is None and self._totals.get(stream) == 1:
            return next((attempt for (job, _), attempt in self._attempts.items() if job == stream), None)
        return self._attempts.get((stream, source_id))


def _ms(ts: str) -> int:
    return round(datetime.fromisoformat(ts).timestamp() * 1000)


def _covered(parts: list[tuple[int, int]]) -> int:
    """Time covered by the parts of a stage. Sound and pictures of a video overlap, which counts once."""
    if len(parts) == 1:
        return parts[0][1]
    total, reached = 0, 0
    for start, end in sorted((end - ms, end) for end, ms in parts):
        total += max(0, end - max(start, reached))
        reached = max(reached, end)
    return total
