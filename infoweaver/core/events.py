"""The event log. SQLite is the only source of truth; subscribers are just woken up to read it."""
import asyncio
import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

from .db import Database
from .models import Event, EventType


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class EventLog:
    def __init__(self, db: Database):
        self._db = db
        self._waiting: set[tuple[asyncio.AbstractEventLoop, asyncio.Event]] = set()
        db.on_commit.append(self._wake)

    def emit(self, stream: str, type: EventType, payload: dict[str, Any]) -> Event:
        """Append one event. Safe from any thread, and part of the caller's transaction if there is one."""
        ts = now()
        with self._db.write() as db:
            seq = db.execute("INSERT INTO events (stream, ts, type, payload) VALUES (?, ?, ?, ?)",
                             (stream, ts, type, json.dumps(payload, ensure_ascii=False))).lastrowid
        return Event(seq=seq, stream=stream, ts=ts, type=type, payload=payload)

    def list(self, stream: str, after: int = 0, limit: int = -1) -> list[Event]:
        rows = self._db.read("SELECT * FROM events WHERE stream = ? AND seq > ? ORDER BY seq LIMIT ?",
                             (stream, after, limit))
        return [Event(**{**row, "payload": json.loads(row["payload"])}) for row in rows]

    async def subscribe(self, stream: str, after: int = 0, heartbeat: float = 15) -> AsyncIterator[Event | None]:
        """Yield events after `after`, old ones first, then live ones. Yields None when idle for `heartbeat` seconds."""
        wake = asyncio.Event()
        entry = (asyncio.get_running_loop(), wake)
        self._waiting.add(entry)
        try:
            while True:
                # Cleared before reading: a commit during the read sets it again, so nothing is missed.
                wake.clear()
                events = self.list(stream, after, 500)
                for event in events:
                    after = event.seq
                    yield event
                if not events:
                    try:
                        await asyncio.wait_for(wake.wait(), heartbeat)
                    except TimeoutError:
                        yield None
        finally:
            self._waiting.discard(entry)

    def _wake(self) -> None:
        for loop, wake in tuple(self._waiting):
            if not loop.is_closed():
                loop.call_soon_threadsafe(wake.set)
