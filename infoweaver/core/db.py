"""SQLite connections, transactions and schema."""
import sqlite3
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

SCHEMA_VERSION = 3
# Links between files. Each row has two ends; of a directed link the first end points to the second.
LINKS = """
CREATE TABLE links (
    id TEXT PRIMARY KEY, type TEXT NOT NULL, directed INTEGER NOT NULL, reason TEXT NOT NULL, strength REAL NOT NULL,
    source_a TEXT NOT NULL REFERENCES sources(id), unit_a TEXT NOT NULL REFERENCES units(id), evidence_a TEXT NOT NULL,
    source_b TEXT NOT NULL REFERENCES sources(id), unit_b TEXT NOT NULL REFERENCES units(id), evidence_b TEXT NOT NULL
);
"""
UPGRADES = {2: LINKS}  # What a library of this version needs to become the next one.
SCHEMA = LINKS + """
CREATE TABLE sources (
    id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, media_type TEXT NOT NULL, sha256 TEXT, size INTEGER NOT NULL,
    status TEXT NOT NULL, error TEXT, parser TEXT
);
-- `pos` is the reading order. It is NULL for units that a later import replaced:
-- they stay readable by id, so old citations still resolve, but are not searchable.
CREATE TABLE units (
    rid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, source_id TEXT NOT NULL REFERENCES sources(id),
    seq INTEGER NOT NULL, pos INTEGER, kind TEXT NOT NULL, text TEXT NOT NULL, locator TEXT NOT NULL,
    asset_id TEXT REFERENCES assets(id), origin TEXT NOT NULL
);
CREATE INDEX units_order ON units(source_id, pos);
CREATE VIRTUAL TABLE units_fts USING fts5(text, tokenize = 'trigram');
CREATE TABLE vectors (rid INTEGER PRIMARY KEY REFERENCES units(rid), vector BLOB NOT NULL);
CREATE TABLE assets (
    id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id), kind TEXT NOT NULL, path TEXT NOT NULL,
    width INTEGER NOT NULL, height INTEGER NOT NULL, locator TEXT NOT NULL
);
CREATE TABLE jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE job_sources (
    job_id TEXT NOT NULL REFERENCES jobs(id), source_id TEXT NOT NULL REFERENCES sources(id), ok INTEGER,
    PRIMARY KEY (job_id, source_id)
);
CREATE TABLE runs (
    id TEXT PRIMARY KEY, question TEXT NOT NULL, agent TEXT NOT NULL, status TEXT NOT NULL, answer TEXT,
    citations TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, usage TEXT NOT NULL
);
CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, stream TEXT NOT NULL, ts TEXT NOT NULL, type TEXT NOT NULL,
    payload TEXT NOT NULL
);
CREATE INDEX events_stream ON events(stream, seq);
"""


class Database:
    """One connection per thread for reads, one writer at a time."""

    def __init__(self, path: Path):
        self.path = path
        self.on_commit: list[Callable[[], None]] = []
        self._local = threading.local()
        self._opened: list[sqlite3.Connection] = []
        self._lock = threading.RLock()
        self._depth = 0
        version = self.read("PRAGMA user_version")[0][0]
        if version == 0:
            self._connection().executescript(
                f"BEGIN IMMEDIATE; {SCHEMA} PRAGMA user_version = {SCHEMA_VERSION}; COMMIT;")
        elif version in UPGRADES:
            self._upgrade()
        elif version != SCHEMA_VERSION:
            self.close()
            raise RuntimeError(f"{path} has schema {version}, this code needs {SCHEMA_VERSION}. "
                               "Use an empty STATE_DIR and import again.")

    def _upgrade(self) -> None:
        """Add what is missing, in one transaction. Existing tables are not touched."""
        try:
            with self.write() as db:
                # Read again: another process may have done it while this one waited for its turn.
                while (version := db.execute("PRAGMA user_version").fetchone()[0]) in UPGRADES:
                    db.execute(UPGRADES[version])
                    db.execute(f"PRAGMA user_version = {version + 1}")
        except sqlite3.Error as exc:
            self.close()
            raise RuntimeError(f"{self.path} could not be upgraded to schema {SCHEMA_VERSION}, and nothing was changed: "
                               f"{exc}") from exc

    def _connection(self) -> sqlite3.Connection:
        if not hasattr(self._local, "db"):
            db = sqlite3.connect(self.path, isolation_level=None, check_same_thread=False, timeout=10)
            db.row_factory = sqlite3.Row
            for pragma in ("journal_mode = WAL", "synchronous = NORMAL", "foreign_keys = ON"):
                db.execute(f"PRAGMA {pragma}")
            with self._lock:
                self._opened.append(db)
            self._local.db = db
        return self._local.db

    def read(self, sql: str, args: tuple | list = ()) -> list[sqlite3.Row]:
        return self._connection().execute(sql, args).fetchall()

    def stream(self, sql: str, args: tuple | list = (), size: int = 2000) -> Iterator[list[sqlite3.Row]]:
        cursor = self._connection().execute(sql, args)
        while rows := cursor.fetchmany(size):
            yield rows

    @contextmanager
    def write(self) -> Iterator[sqlite3.Connection]:
        """A transaction. Nested calls in the same thread join the outer one."""
        with self._lock:
            db = self._connection()
            if self._depth == 0:
                db.execute("BEGIN IMMEDIATE")
            self._depth += 1
            try:
                yield db
            except BaseException:
                self._depth -= 1
                if self._depth == 0:
                    db.execute("ROLLBACK")
                raise
            self._depth -= 1
            if self._depth == 0:
                db.execute("COMMIT")
                for callback in self.on_commit:
                    callback()

    def close(self) -> None:
        with self._lock:
            for db in self._opened:
                db.close()
            self._opened.clear()
