"""Sources, units, assets, jobs and runs in SQLite. Every method is synchronous and thread-safe."""
import hashlib
import json
import re
import secrets
from collections import defaultdict
from collections.abc import Sequence
from pathlib import Path
from typing import Any, Literal

import numpy as np

from .db import Database
from .events import EventLog, now
from .models import (Agent, Asset, AssetKind, Job, Link, LinkEnd, Locator, Run, RunStatus, Source, SourceStatus, Unit,
                     UnitDraft, UnitKind)

UNIT = "u.id, u.source_id, u.seq, u.kind, u.text, u.locator, u.asset_id, u.origin"
SOURCE = """SELECT s.*, (SELECT COUNT(*) FROM units u WHERE u.source_id = s.id AND u.pos IS NOT NULL) AS units
            FROM sources s"""
JOB = """SELECT id, status, created_at, COUNT(source_id) AS total, COALESCE(SUM(ok = 1), 0) AS done,
         COALESCE(SUM(ok = 0), 0) AS failed FROM jobs LEFT JOIN job_sources ON job_id = id"""
INTERRUPTED = "Interrupted by a service restart."

Hits = list[tuple[Unit, float]]


def _digest(*parts: str | bytes) -> str:
    digest = hashlib.sha256()
    for part in parts:
        data = part.encode() if isinstance(part, str) else part
        digest.update(len(data).to_bytes(8) + data)
    return digest.hexdigest()


def _load(cls, row):
    values = dict(row)
    for name in ("locator", "citations", "usage"):
        if name in values:
            values[name] = json.loads(values[name])
    return cls(**values)


def _search_terms(query: str) -> tuple[list[str], list[str]]:
    """Split a query into terms for the trigram index and shorter ones that need a scan.

    Text without spaces between words has no word boundaries to use, so its runs are
    cut into every 3-character piece, plus 2-character pieces for the scan.
    """
    indexed, pairs, weak = [], [], []
    for run in re.findall(r"[a-z0-9]+|[^\W\x00-\x7f]+", query.lower()):
        if run.isascii():
            (indexed if len(run) > 2 else weak).append(run)
        elif len(run) == 1:
            weak.append(run)
        else:
            indexed += [run[i:i + 3] for i in range(len(run) - 2)]
            pairs += [run[i:i + 2] for i in range(len(run) - 1)]
    return list(dict.fromkeys(indexed)), list(dict.fromkeys(pairs if indexed or pairs else weak))


class Store:
    def __init__(self, db: Database, events: EventLog, state_dir: Path):
        self._db, self._events, self._state_dir = db, events, state_dir

    def _one(self, cls, sql: str, *args):
        rows = self._db.read(sql, args)
        return _load(cls, rows[0]) if rows else None

    # --- sources, units and assets

    def add_source(self, path: str, media_type: str, size: int) -> Source:
        """Register a file, or return it to the queue. The id depends only on the path."""
        with self._db.write() as db:
            db.execute("""INSERT INTO sources (id, path, media_type, size, status) VALUES (?, ?, ?, ?, 'queued')
                          ON CONFLICT(path) DO UPDATE SET media_type = excluded.media_type, size = excluded.size,
                          status = 'queued', error = NULL""", (_digest(path)[:12], path, media_type, size))
        return self._one(Source, f"{SOURCE} WHERE path = ?", path)

    def set_source(self, source_id: str, *, status: SourceStatus, sha256: str | None = None,
                   error: str | None = None, parser: str | None = None) -> Source:
        """Set status and error. `sha256` and `parser` keep their value when omitted."""
        with self._db.write() as db:
            db.execute("""UPDATE sources SET status = ?, error = ?, sha256 = COALESCE(?, sha256),
                          parser = COALESCE(?, parser) WHERE id = ?""", (status, error, sha256, parser, source_id))
        return self.source(source_id)

    def source(self, source_id: str) -> Source | None:
        return self._one(Source, f"{SOURCE} WHERE id = ?", source_id)

    def sources(self) -> list[Source]:
        return [_load(Source, row) for row in self._db.read(f"{SOURCE} ORDER BY path")]

    def save_units(self, source_id: str, drafts: Sequence[UnitDraft]) -> list[Unit]:
        """Replace the units of a source.

        A unit whose content did not change keeps its id. Changed content always gets a
        new `seq`, so an id never points to different evidence. `seq` is therefore an
        identity; reading order is the order of `units()` and `neighbors()`.
        """
        def key(kind, origin, text, locator, asset_id):
            return kind, origin, text, locator, asset_id

        with self._db.write() as db:
            known = defaultdict(list)
            next_seq = 1
            for row in db.execute("SELECT * FROM units WHERE source_id = ? ORDER BY pos IS NULL, seq", (source_id,)):
                known[key(*(row[c] for c in ("kind", "origin", "text", "locator", "asset_id")))].append(row["rid"])
                next_seq = max(next_seq, row["seq"] + 1)
            for table in ("units_fts", "vectors"):
                db.execute(f"DELETE FROM {table} WHERE rowid IN (SELECT rid FROM units WHERE source_id = ?)",
                           (source_id,))
            db.execute("UPDATE units SET pos = NULL WHERE source_id = ?", (source_id,))
            for pos, draft in enumerate(drafts):
                values = key(draft.kind, draft.origin, draft.text, draft.locator.model_dump_json(), draft.asset_id)
                if known[values]:
                    rid = known[values].pop(0)
                    db.execute("UPDATE units SET pos = ? WHERE rid = ?", (pos, rid))
                else:
                    rid = db.execute("""INSERT INTO units (id, source_id, seq, pos, kind, origin, text, locator, asset_id)
                                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                                     (f"{source_id}-{next_seq}", source_id, next_seq, pos, *values)).lastrowid
                    next_seq += 1
                db.execute("INSERT INTO units_fts (rowid, text) VALUES (?, ?)", (rid, draft.text))
                if draft.embedding is not None:
                    db.execute("INSERT INTO vectors VALUES (?, ?)", (rid, _unit_vector(draft.embedding).tobytes()))
        return self.units(source_id)

    def units(self, source_id: str) -> list[Unit]:
        rows = self._db.read(f"SELECT {UNIT} FROM units u WHERE source_id = ? AND pos IS NOT NULL ORDER BY pos",
                             (source_id,))
        return [_load(Unit, row) for row in rows]

    def unit(self, unit_id: str) -> Unit | None:
        return self._one(Unit, f"SELECT {UNIT} FROM units u WHERE id = ?", unit_id)

    def neighbors(self, unit_id: str, before: int = 0, after: int = 0) -> list[Unit]:
        """The unit with the ones around it, in reading order."""
        rows = self._db.read(f"""SELECT {UNIT} FROM units u JOIN units target ON target.id = ?
            WHERE u.rid = target.rid OR (u.source_id = target.source_id
            AND u.pos BETWEEN target.pos - ? AND target.pos + ?) ORDER BY u.pos""", (unit_id, before, after))
        return [_load(Unit, row) for row in rows]

    def save_asset(self, source_id: str, kind: AssetKind, data: bytes, suffix: str, width: int, height: int,
                   locator: Locator = Locator()) -> Asset:
        """Write an image under the state directory. The id depends on its content, so it never changes meaning."""
        where = locator.model_dump_json()
        asset_id = _digest(source_id, kind, where, data)[:16]
        path = f"assets/{source_id}/{asset_id}{suffix}"
        target = self._state_dir / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        with self._db.write() as db:
            db.execute("INSERT OR IGNORE INTO assets VALUES (?, ?, ?, ?, ?, ?, ?)",
                       (asset_id, source_id, kind, path, width, height, where))
        return self.asset(asset_id)

    def asset(self, asset_id: str) -> Asset | None:
        return self._one(Asset, "SELECT * FROM assets WHERE id = ?", asset_id)

    # --- search: each method returns one ranking, best first

    def search_text(self, query: str, limit: int = 8, kinds: Sequence[UnitKind] | None = None,
                    source_id: str | None = None) -> Hits:
        """Keyword search, ranked by BM25. Matches on 2-character pieces follow with score 0."""
        indexed, short = _search_terms(query)
        where, args = _filters(kinds, source_id)
        hits: Hits = []
        if indexed:
            match = " OR ".join(f'"{term}"' for term in indexed)
            rows = self._db.read(f"""SELECT {UNIT}, -bm25(units_fts) AS score FROM units_fts
                JOIN units u ON u.rid = units_fts.rowid WHERE units_fts MATCH ? {where}
                ORDER BY score DESC, u.rid LIMIT ?""", [match, *args, limit])
            hits = _hits(rows)
        if short and len(hits) < limit:
            count = " + ".join("(instr(lower(u.text), ?) > 0)" for _ in short)
            rows = self._db.read(f"""SELECT * FROM (SELECT {UNIT}, u.rid, {count} AS n, 0.0 AS score FROM units u
                WHERE u.pos IS NOT NULL {where}) WHERE n > 0 ORDER BY n DESC, rid LIMIT ?""", [*short, *args, limit])
            seen = {unit.id for unit, _ in hits}
            hits += [hit for hit in _hits(rows) if hit[0].id not in seen]
        return hits[:limit]

    def search_vector(self, vector: Sequence[float], limit: int = 8, kinds: Sequence[UnitKind] | None = None,
                      source_id: str | None = None) -> Hits:
        """Exact cosine similarity. Vectors are read in blocks, so memory use does not grow with the index."""
        query = _unit_vector(vector)
        where, args = _filters(kinds, source_id)
        best: list[tuple[float, int]] = []
        for rows in self._db.stream(f"""SELECT v.rid, v.vector FROM vectors v JOIN units u ON u.rid = v.rid
                                        WHERE 1 {where}""", args):
            if any(len(row["vector"]) != query.nbytes for row in rows):
                raise ValueError("The query vector has a different dimension than the index. "
                                 "Import again after changing the embedding model.")
            block = np.frombuffer(b"".join(row["vector"] for row in rows), np.float32).reshape(len(rows), -1)
            best += [(float(score), row["rid"]) for score, row in zip(block @ query, rows)]
            best = sorted(best, key=lambda item: (-item[0], item[1]))[:limit]
        units = {row["rid"]: row for row in self._db.read(
            f"SELECT u.rid, {UNIT} FROM units u WHERE u.rid IN ({_marks(best)})", [rid for _, rid in best])}
        return _hits([{**units[rid], "score": score} for score, rid in best])

    # --- links between files

    def save_links(self, links: Sequence[Link]) -> None:
        """Replace all links."""
        with self._db.write() as db:
            db.execute("DELETE FROM links")
            db.executemany("INSERT INTO links VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
                (link.id, link.type, link.directed, link.reason, link.strength,
                 *(value for end in link.ends for value in (end.source_id, end.unit_id, end.evidence))) for link in links])

    def links(self, source_id: str | None = None) -> list[Link]:
        """All links, or those of one file, strongest first.

        After an import, links are made again in the background. Until then, those to a unit that was replaced are left out.
        """
        rows = self._db.read(f"""SELECT l.* FROM links l JOIN units a ON a.id = l.unit_a JOIN units b ON b.id = l.unit_b
            WHERE a.pos IS NOT NULL AND b.pos IS NOT NULL {"AND ? IN (l.source_a, l.source_b)" if source_id else ""}
            ORDER BY l.strength DESC, l.type, l.source_a, l.source_b""", [source_id] if source_id else [])
        return [Link(type=row["type"], directed=row["directed"], reason=row["reason"], strength=row["strength"],
                     ends=tuple(LinkEnd(source_id=row[f"source_{side}"], unit_id=row[f"unit_{side}"],
                                        evidence=row[f"evidence_{side}"]) for side in "ab")) for row in rows]

    def last_finished_job(self) -> str | None:
        rows = self._db.read("SELECT stream FROM events WHERE type = 'job.finished' ORDER BY seq DESC LIMIT 1")
        return rows[0]["stream"].removeprefix("job:") if rows else None

    def record_links(self, job_id: str, *, ms: int, files: int | None = None, links: int | None = None,
                     error: str | None = None) -> None:
        """Note in the job that links were made after it, or why not."""
        self._events.emit(f"job:{job_id}", "links.finished", {"files": files, "links": links, "ms": ms, "error": error})

    def job_to_link(self) -> str | None:
        """The last finished job if no links were made after it. An interrupted or failed attempt does not count."""
        if (job_id := self.last_finished_job()) is None:
            return None
        for event in reversed(self._events.list(f"job:{job_id}")):
            if event.type == "job.finished":
                return job_id
            if event.type == "links.finished" and event.payload["error"] is None:
                return None

    # --- jobs

    def create_job(self, source_ids: Sequence[str]) -> Job:
        job_id = secrets.token_hex(6)
        with self._db.write() as db:
            db.execute("INSERT INTO jobs VALUES (?, 'queued', ?)", (job_id, now()))
            db.executemany("INSERT INTO job_sources (job_id, source_id) VALUES (?, ?)",
                           [(job_id, source_id) for source_id in source_ids])
        return self.job(job_id)

    def job(self, job_id: str) -> Job | None:
        return self._one(Job, f"{JOB} WHERE id = ? GROUP BY id", job_id)

    def jobs(self) -> list[Job]:
        """All jobs, newest first."""
        rows = self._db.read(f"{JOB} GROUP BY id ORDER BY created_at DESC, jobs.rowid DESC")
        return [_load(Job, row) for row in rows]

    def start_job(self, job_id: str) -> list[Source]:
        with self._db.write() as db:
            db.execute("UPDATE jobs SET status = 'running' WHERE id = ?", (job_id,))
            self._events.emit(f"job:{job_id}", "job.started", self.job(job_id).model_dump())
        rows = self._db.read(f"{SOURCE} JOIN job_sources j ON j.source_id = s.id WHERE j.job_id = ? ORDER BY path",
                             (job_id,))
        return [_load(Source, row) for row in rows]

    def finish_source(self, job_id: str, source_id: str, status: Literal["indexed", "partial", "failed"], *,
                      units: int = 0, assets: int = 0, error: str | None = None, parser: str | None = None,
                      cached: int | None = None) -> None:
        """`cached` is the number of model results that were reused. Leave it out if the import did not end by itself."""
        reused = {} if cached is None else {"cached": cached}
        with self._db.write() as db:
            self.set_source(source_id, status=status, error=error, parser=parser)
            db.execute("UPDATE job_sources SET ok = ? WHERE job_id = ? AND source_id = ?",
                       (status != "failed", job_id, source_id))
            self._events.emit(f"job:{job_id}", "source.finished", {
                "source_id": source_id, "status": status, "units": units, "assets": assets, "error": error,
                **reused})

    def finish_job(self, job_id: str, status: Literal["finished", "failed"]) -> Job:
        with self._db.write() as db:
            db.execute("UPDATE jobs SET status = ? WHERE id = ?", (status, job_id))
            job = self.job(job_id)
            self._events.emit(f"job:{job_id}", "job.finished", job.model_dump())
        return job

    # --- runs

    def start_run(self, question: str, agent: Agent) -> Run:
        run = Run(id=secrets.token_hex(6), question=question, agent=agent, status="running", started_at=now())
        with self._db.write() as db:
            db.execute("INSERT INTO runs VALUES (?, ?, ?, ?, NULL, '[]', ?, NULL, '{}')",
                       (run.id, question, agent, run.status, run.started_at))
            self._events.emit(f"run:{run.id}", "run.started", run.model_dump())
        return run

    def finish_run(self, run_id: str, status: RunStatus, answer: str | None = None,
                   citations: Sequence[str] = ()) -> Run:
        """Close a running run. `usage` is summed from its events."""
        with self._db.write() as db:
            run = self.run(run_id)
            if run is None or run.status != "running":
                raise ValueError(f"Run {run_id} is not running.")
            db.execute("UPDATE runs SET status = ?, answer = ?, citations = ?, finished_at = ?, usage = ? WHERE id = ?",
                       (status, answer, json.dumps(list(citations)), now(), json.dumps(self._usage(run_id)), run_id))
            run = self.run(run_id)
            self._events.emit(f"run:{run_id}", "run.finished", run.model_dump())
        return run

    def _usage(self, run_id: str) -> dict[str, int]:
        events = self._events.list(f"run:{run_id}")
        calls: list[dict[str, Any]] = [e.payload for e in events if e.type == "model.called"]
        return {"tool_calls": sum(e.type == "tool.called" for e in events), "model_calls": len(calls),
                **{name: sum(call.get(name) or 0 for call in calls) for name in ("input_tokens", "output_tokens")}}

    def run(self, run_id: str) -> Run | None:
        return self._one(Run, "SELECT * FROM runs WHERE id = ?", run_id)

    def runs(self) -> list[Run]:
        return [_load(Run, row) for row in self._db.read("SELECT * FROM runs ORDER BY started_at DESC, id")]

    def recover(self) -> None:
        """Mark work that a previous process left unfinished as failed."""
        with self._db.write() as db:
            for (job_id,) in db.execute("SELECT id FROM jobs WHERE status IN ('queued', 'running')").fetchall():
                for (source_id,) in db.execute("SELECT source_id FROM job_sources WHERE job_id = ? AND ok IS NULL",
                                               (job_id,)).fetchall():
                    self.finish_source(job_id, source_id, "failed", error=INTERRUPTED)
                self.finish_job(job_id, "failed")
            db.execute("UPDATE sources SET status = 'failed', error = ? WHERE status IN ('queued', 'parsing')",
                       (INTERRUPTED,))
            for (run_id,) in db.execute("SELECT id FROM runs WHERE status = 'running'").fetchall():
                self.finish_run(run_id, "failed", INTERRUPTED)


def _marks(values: Sequence) -> str:
    return ", ".join("?" * len(values))


def _filters(kinds: Sequence[str] | None, source_id: str | None) -> tuple[str, list]:
    where, args = "", []
    if kinds:
        where, args = f" AND u.kind IN ({_marks(kinds)})", list(kinds)
    if source_id:
        where, args = where + " AND u.source_id = ?", [*args, source_id]
    return where, args


def _hits(rows) -> Hits:
    return [(_load(Unit, {name: row[name] for name in Unit.model_fields}), row["score"]) for row in rows]


def _unit_vector(vector: Sequence[float]) -> np.ndarray:
    array = np.asarray(vector, np.float32)
    return array / (np.linalg.norm(array) or 1)
