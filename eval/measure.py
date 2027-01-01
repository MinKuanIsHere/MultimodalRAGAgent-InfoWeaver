#!/usr/bin/env python3
"""Measures the platform from outside, through its HTTP API. See README.md for the scoring rules.

Needs only the standard library, make, Docker and ffmpeg. Reference answers are read
by the judge and summary steps and are never sent to the platform.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import sqlite3
import threading
import time
import urllib.request
from collections import Counter
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
# Neither file is part of this repository, and git ignores the default place. See README.md.
QUESTIONS = Path(os.environ.get("QUESTIONS") or ROOT / "workspace/eval/questions.json")
JUDGE_CLIENT = Path(os.environ.get("JUDGE_CLIENT") or ROOT / "workspace/eval/judge_client.py")
DEV_API = os.environ.get("DEV_API", "http://127.0.0.1:8080")
# Where the platform's code is: the services started here run from it, and so should the one at DEV_API.
PLATFORM_DIR = os.environ.get("PLATFORM_DIR", str(ROOT))
PLATFORM_COMMIT = os.environ.get("PLATFORM_COMMIT")  # Needed when that is an export of a commit, not a checkout.
PLATFORM_FILES = ("infoweaver", "Dockerfile", "Makefile", "compose.yaml", "pyproject.toml")
UPLOADS = "uploads/"  # Uploaded files lose their original folder.

DEV_IDS = ("13", "30", "31", "91", "99", "104", "147", "170", "171", "172")
HELD_OUT_IDS = frozenset("9 14 21 85 96 110 111 121 162 174 179 197 201 204 212".split())
DEV_REPEATS, DEV_NEEDED, DEV_THRESHOLD = 3, 2, 6
HELD_OUT_THRESHOLD = 8
# Blind sets are measured without showing anything but totals. The rehearsal tries this out with other questions.
HELD_OUT, REHEARSAL = "held-out", "rehearsal"
REHEARSAL_IDS = ("171", "172")
BLIND_PORT = 8186
LIBRARY_DATA = Path(os.environ.get("LIBRARY_DATA", Path.home() / ".local/share/infoweaver-demo/data"))
LIBRARY_STATE = Path(os.environ.get("LIBRARY_STATE", Path.home() / ".local/share/infoweaver-demo/state/demo"))
CONTROL_REPEATS = 2  # All of them must be correct.
CONTROL_PORT = 8186  # One service at a time, on this port and the next ones.
PARALLEL = 3

SHOWCASE_REPEATS, SHOWCASE_NEEDED = 3, 2
SET = os.environ.get("SET")  # A file with questions of its own, measured without the development questions.
MAX_CALLS = int(os.environ.get("MAX_CALLS", 1500))  # Model API calls of the whole measurement, judge included.
MAX_BLIND_CALLS = 1700  # The approved limit is 1800. The rest is for the rehearsal.
# A run is only started when this many calls are left for it and for each one in progress.
RUN_RESERVE = int(os.environ.get("RUN_RESERVE", 70))
JUDGE_RESERVE = int(os.environ.get("JUDGE_RESERVE", 80))
MAX_SECONDS = 3 * 3600
RUN_TIMEOUT = 1300  # The platform stops a run after 1200 seconds.
INGEST_TIMEOUT = 1800
MIN_PSNR = 35  # dB
WRONG_ANSWER = "The answer is a recipe for banana bread, baked for 50 minutes at 180 degrees."


# --- questions

def select_questions(rows: list[dict], ids: tuple[str, ...] = DEV_IDS, held_out: bool = False) -> dict[str, dict]:
    """The wanted questions by id: development ones, or held-out ones if that is asked for. Never both."""
    for wanted in ids:
        if held_out:
            if wanted not in HELD_OUT_IDS:
                raise ValueError("Only held-out questions can be used in this measurement.")
            continue
        if wanted in HELD_OUT_IDS:
            raise ValueError(f"Question {wanted} is held out and must not be used.")
        if wanted not in DEV_IDS:
            raise ValueError(f"Question {wanted} is not a development question.")
    found = {str(row["id"]): row for row in rows if str(row["id"]) in ids}
    if missing := [wanted for wanted in ids if wanted not in found]:
        raise ValueError(f"Questions not found: {', '.join(missing)}")
    return {wanted: {"question": found[wanted]["question"], "truth": found[wanted]["answer"],
                     "files": found[wanted]["file_path"]} for wanted in ids}


def dev_questions() -> dict[str, dict]:
    return select_questions(read_json(QUESTIONS))


def blind_questions(name: str) -> dict[tuple[str, str], dict]:
    """The questions of a blind set, under names that do not give the ids away."""
    held_out = name == HELD_OUT
    ids = tuple(sorted(HELD_OUT_IDS)) if held_out else REHEARSAL_IDS
    found = select_questions(read_json(QUESTIONS), ids, held_out)
    return {(name, hashlib.sha256(f"blind {number}".encode()).hexdigest()[:10]): question
            for number, question in found.items()}


# --- helpers

def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    temporary.replace(path)


def request(api: str, path: str, body: dict | None = None, timeout: float = 60):
    data = None if body is None else json.dumps(body).encode()
    call = urllib.request.Request(api + path, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(call, timeout=timeout) as response:
        return json.load(response)


def reachable(api: str, path: str) -> bool:
    try:
        call = urllib.request.Request(api + path, headers={"Range": "bytes=0-0"})
        with urllib.request.urlopen(call, timeout=60) as response:
            return bool(response.read(1))
    except OSError:
        return False


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def seconds_between(start: str, end: str) -> float:
    return round((datetime.fromisoformat(end) - datetime.fromisoformat(start)).total_seconds(), 1)


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()


def platform_version() -> dict:
    """The commit of the platform's code. An export must be exactly the files of its commit."""
    if not PLATFORM_COMMIT:
        return {"platform_commit": git("-C", PLATFORM_DIR, "log", "-1", "--format=%H", "--", "infoweaver"),
                "platform_modified": bool(git("-C", PLATFORM_DIR, "status", "--porcelain", "--", "infoweaver"))}
    if changed := export_differences(Path(PLATFORM_DIR), PLATFORM_COMMIT):
        sys.exit(f"{PLATFORM_DIR} is not {PLATFORM_COMMIT}: " + ", ".join(changed))
    return {"platform_commit": git("rev-parse", f"{PLATFORM_COMMIT}^{{commit}}"), "platform_modified": False}


def export_differences(folder: Path, commit: str) -> list[str]:
    """Files that are changed, missing or additional in an export."""
    listed = git("ls-tree", "-r", "-z", commit, "--", *PLATFORM_FILES).split("\0")
    expected = {path: meta.split()[2] for meta, path in (line.split("\t") for line in listed if line)}
    paths = [path for name in PLATFORM_FILES for path in [folder / name, *(folder / name).rglob("*")] if path.is_file()]
    actual = {str(path.relative_to(folder)): git("hash-object", "--no-filters", str(path)) for path in paths}
    return sorted(path for path in expected.keys() | actual.keys() if expected.get(path) != actual.get(path))


def model_calls(events: list[dict]) -> list[dict]:
    return [event["payload"] for event in events if event["type"] == "model.called"]


# --- one measurement

class Measurement:
    def __init__(self, folder: Path, blind: bool = False):
        self.folder = folder
        self.blind = blind
        self._lock = threading.Lock()
        self._active = 0

    def say(self, run: str, outcome: str) -> None:
        """Progress. A blind measurement only tells how many runs have ended."""
        if self.blind:
            ended = sum("export" in r or "error" in r for r in self.records("*"))
            run, outcome = "runs ended", str(ended)
        print(f"{run}: {outcome}", flush=True)

    def records(self, kind: str) -> list[dict]:
        return [read_json(path) for path in sorted((self.folder / "runs").glob(f"{kind}_*.json"))]

    def calls_used(self) -> int:
        used = sum(len(model_calls(r.get("export", {}).get("events", []))) for r in self.records("*"))
        used += sum(read_json(path)["model_calls"] for path in self.folder.glob("ingest/*.json"))
        return used + sum(read_json(path)["requests"] for path in self.folder.glob("judge-*.json"))

    def deadline(self) -> float:
        """The first call starts the clock and records what is being measured."""
        path = self.folder / "settings.json"
        if not path.exists():
            write_json(path, {"started_at": now(), "commit": git("rev-parse", "HEAD"),
                              **platform_version(), "dev_api": DEV_API,
                              "judge_client_sha256": hashlib.sha256(JUDGE_CLIENT.read_bytes()).hexdigest()})
        return datetime.fromisoformat(read_json(path)["started_at"]).timestamp() + MAX_SECONDS

    def allow_run(self) -> str | None:
        """Why no further run may start, or None after counting this one as active."""
        with self._lock:
            if time.time() > self.deadline():
                return "the time limit is reached"
            limit = MAX_BLIND_CALLS if self.blind else MAX_CALLS
            if self.calls_used() + RUN_RESERVE * (self._active + 1) + JUDGE_RESERVE > limit:
                return "the call limit is reached"
            self._active += 1
            return None

    def ask(self, api: str, kind: str, item: str, repeat: int, question: str) -> None:
        """One independent run. A run that was started is never started again, whatever became of it."""
        path = self.folder / "runs" / f"{kind}_{item}_{repeat}.json"
        record = read_json(path) if path.exists() else {"kind": kind, "item": item, "repeat": repeat}
        if "export" in record or record.get("error"):
            return
        if reason := self.allow_run():
            print(f"{'a run' if self.blind else f'{kind} {item} #{repeat}'}: NOT RUN, {reason}", flush=True)
            return
        try:
            if "run_id" not in record:
                record["run_id"] = request(api, "/api/runs", {"question": question})["id"]
                write_json(path, record)
            self._finish(api, record)
        except (OSError, ValueError) as exc:
            if "run_id" not in record and isinstance(getattr(exc, "reason", exc), ConnectionRefusedError):
                raise  # The service is down, so the question was never asked. It can still be asked later.
            record["error"] = f"{type(exc).__name__}: {exc}"
        finally:
            with self._lock:
                self._active -= 1
        write_json(path, record)
        run = record.get("export", {}).get("run", {})
        self.say(f"{kind} {item} #{repeat}", record.get("error") or run["status"])

    def _finish(self, api: str, record: dict) -> None:
        end = time.monotonic() + RUN_TIMEOUT
        while request(api, f"/api/runs/{record['run_id']}")["status"] == "running":
            if time.monotonic() > end:
                raise TimeoutError(f"The run did not end within {RUN_TIMEOUT} seconds.")
            time.sleep(2)
        export = request(api, f"/api/runs/{record['run_id']}/export", timeout=300)
        for asset in export["assets"]:
            asset.pop("data_url", None)  # Pictures stay in the platform; the ids are enough here.
        record["citations"] = check_citations(export, lambda path: reachable(api, path))
        record["library"] = [source["path"] for source in request(api, "/api/sources")]
        record["export"] = export


# --- scoring

def tool_results(events: list[dict], *tools: str) -> list[dict]:
    return [e["payload"] for e in events
            if e["type"] == "tool.returned" and e["payload"]["tool"] in tools and not e["payload"]["error"]]


def check_citations(export: dict, reachable) -> list[dict]:
    """For every citation: was it delivered by read or view, and does it lead back to the original file?"""
    delivered = {unit for result in tool_results(export["events"], "read", "view") for unit in result["unit_ids"]}
    units = {unit["id"]: unit for unit in export["units"]}
    sources = {source["id"]: source for source in export["sources"]}
    checked = []
    for unit_id in export["run"]["citations"]:
        unit = units.get(unit_id)
        source = sources.get(unit["source_id"]) if unit else None
        traceable = bool(source) and reachable(f"/api/sources/{source['id']}/raw") and (
            not unit["asset_id"] or reachable(f"/api/assets/{unit['asset_id']}"))
        checked.append({"unit_id": unit_id, "delivered": unit_id in delivered, "traceable": traceable,
                        "path": source["path"] if source else None, "locator": unit["locator"] if unit else None})
    return checked


def is_file(platform_path: str, expected: str) -> bool:
    return (platform_path == expected or platform_path.endswith("/" + expected)
            or platform_path == UPLOADS + expected.rpartition("/")[2])


def file_trace(record: dict, expected: list[str]) -> dict[str, str]:
    """How far each expected file got: missing, imported, found (search), delivered (read or view) or cited."""
    export = record["export"]
    source_of = {unit["id"]: unit["source_id"] for unit in export["units"]}
    path_of = {source["id"]: source["path"] for source in export["sources"]}

    def paths(unit_ids) -> set[str]:
        return {path_of[source_of[unit]] for unit in unit_ids if unit in source_of}

    stages = {"imported": set(record["library"]),
              "found": paths(u for r in tool_results(export["events"], "search") for u in r["unit_ids"]),
              "delivered": paths(u for r in tool_results(export["events"], "read", "view") for u in r["unit_ids"]),
              "cited": paths(export["run"]["citations"])}
    reached = {}
    for name in expected:
        reached[name] = "missing"
        for stage, known in stages.items():
            if any(is_file(path, name) for path in known):
                reached[name] = stage
    return reached


def score(record: dict, verdict: dict | None, expected: list[str], status: str = "answered") -> dict:
    """One row of the result table. Only an answered run that the judge accepts is correct.
    Where the files hold no answer, `status` is "insufficient", and only a run that ends like that is correct."""
    row = {key: record.get(key) for key in ("kind", "item", "repeat", "run_id", "error")}
    row["judge_pred"], row["judge_score"] = (verdict or {}).get("pred"), (verdict or {}).get("score")
    if "export" not in record:
        return {**row, "status": "failed", "correct": False}
    export, run = record["export"], record["export"]["run"]
    calls = model_calls(export["events"])
    tools = [e["payload"]["tool"] for e in export["events"] if e["type"] == "tool.called"]
    trace = file_trace(record, expected)
    citations = record["citations"]
    accepted = status == "insufficient" or row["judge_pred"] == "yes"
    return {**row, "status": run["status"], "correct": run["status"] == status and accepted,
            "started_at": run["started_at"], "seconds": seconds_between(run["started_at"], run["finished_at"]),
            "tools": {name: tools.count(name) for name in ("search", "read", "view", "submit")},
            "tool_calls": len(tools), "model_calls": len(calls),
            "models": sorted({call["model"] for call in calls}),
            "input_tokens": sum(call["input_tokens"] or 0 for call in calls),
            "output_tokens": sum(call["output_tokens"] or 0 for call in calls),
            "citations": len(citations),
            "citations_delivered": sum(c["delivered"] for c in citations),
            "citations_traceable": sum(c["traceable"] for c in citations),
            "citations_good": sum(c["delivered"] and c["traceable"] for c in citations),
            "expected_files": len(expected), "expected_cited": list(trace.values()).count("cited"),
            "file_trace": trace}


def passes(rows: list[dict], needed: int) -> bool:
    return sum(row["correct"] for row in rows) >= needed


def spread(values: list) -> dict | None:
    return {"median": statistics.median(values), "min": min(values), "max": max(values)} if values else None


# --- steps

def load_control() -> dict:
    path = Path(os.environ.get("CONTROL", ROOT / "workspace/eval/control.json"))
    if not path.exists():
        sys.exit(f"{path} is missing. Write it like {HERE / 'control.example.json'}.")
    return read_json(path)


def prepare(m: Measurement) -> None:
    """A data directory for each control case: the same opening, the case's still picture, the same documents."""
    spec = load_control()
    for case in spec["cases"]:
        data = m.folder / "control" / case["id"] / "data"
        video = data / spec["video_name"]
        if video.exists():
            continue
        video.parent.mkdir(parents=True, exist_ok=True)
        for source, name in spec["documents"].items():
            (data / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, data / name)
        temporary = m.folder / "video.tmp.mp4"
        make_video(spec["lead_video"], spec["lead_seconds"], case["image"], spec["still_seconds"], temporary)
        # The encoded ending must still be the picture whose truth is known.
        if (psnr := ending_psnr(temporary, case["image"])) < MIN_PSNR:
            sys.exit(f"{case['id']}: the end of the video differs from the picture (PSNR {psnr:.1f} dB).")
        temporary.replace(video)
        print(f"{case['id']}: {spec['lead_seconds'] + spec['still_seconds']} s, PSNR {psnr:.1f} dB")


def make_video(lead: str, lead_seconds: float, image: str, still_seconds: float, target: Path) -> None:
    same = ("fps=25,format=yuv420p,setsar=1,"
            "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709")
    scale = "scale=1920:1080:out_color_matrix=bt709:out_range=tv"
    subprocess.run([
        "ffmpeg", "-y", "-loglevel", "error", "-i", lead, "-loop", "1", "-t", str(still_seconds), "-i", image,
        "-filter_complex", f"[0:v]trim=end={lead_seconds},setpts=PTS-STARTPTS,{scale},{same}[a];"
                           f"[1:v]{scale},{same}[b];[a][b]concat=n=2:v=1[v]",
        "-map", "[v]", "-map", "0:a?", "-t", str(lead_seconds + still_seconds), "-c:v", "libx264", "-crf", "10",
        "-c:a", "aac", "-map_metadata", "-1", "-movflags", "+faststart", str(target)], check=True)


def ending_psnr(video: Path, image: str) -> float:
    log = subprocess.run([
        "ffmpeg", "-nostdin", "-sseof", "-0.5", "-i", str(video), "-i", image,
        "-lavfi", "[0:v]format=gbrp[a];[1:v]format=gbrp[b];[a][b]psnr", "-frames:v", "1", "-f", "null", "-"],
        capture_output=True, text=True, check=True).stderr
    return float(re.search(r"average:([\d.]+|inf)", log)[1])


def control(m: Measurement) -> None:
    spec = load_control()
    for index, case in enumerate(spec["cases"]):
        paths = [m.folder / "runs" / f"control_{case['id']}_{n}.json" for n in range(1, CONTROL_REPEATS + 1)]
        if all(path.exists() and {"export", "error"} & read_json(path).keys() for path in paths):
            continue
        folder = m.folder / "control" / case["id"]
        with service(CONTROL_PORT + index, folder / "data", folder / "state") as api:
            ingest(m, api, case["id"])
            ask_all(m, api, "control", {case["id"]: spec["question"]}, CONTROL_REPEATS)


@contextmanager
def service(port: int, data: Path, state: Path) -> Iterator[str]:
    """A platform of its own on `port`, stopped afterwards. Yields its address."""
    make = ["make", "-C", PLATFORM_DIR, f"PORT={port}", f"DATA_DIR={data}", f"STATE_DIR={state}"]
    # The variables of eval/Makefile must not reach the other one.
    env = {k: v for k, v in os.environ.items() if k not in ("PORT", "DATA_DIR", "STATE_DIR", "MAKEFLAGS", "MFLAGS")}
    try:
        subprocess.run([*make, "up"], check=True, env=env, stdout=subprocess.DEVNULL)
        yield f"http://127.0.0.1:{port}"
    finally:
        subprocess.run([*make, "down"], check=True, env=env, stdout=subprocess.DEVNULL)


def ingest(m: Measurement, api: str, case_id: str) -> None:
    path = m.folder / "ingest" / f"{case_id}.json"
    if path.exists():
        return
    started = time.monotonic()
    job = request(api, "/api/ingest", {"path": ""})
    while job["status"] in ("queued", "running"):
        if time.monotonic() - started > INGEST_TIMEOUT:
            raise TimeoutError(f"{case_id}: the import did not end within {INGEST_TIMEOUT} seconds.")
        time.sleep(2)
        job = request(api, f"/api/jobs/{job['id']}")
    calls = model_calls(stream_events(api, f"job:{job['id']}", "job.finished"))
    write_json(path, {"job": job, "seconds": round(time.monotonic() - started, 1), "model_calls": len(calls),
                      "models": sorted({call["model"] for call in calls}), "sources": request(api, "/api/sources")})
    print(f"{case_id}: import {job['status']}, {job['done']} of {job['total']} files, {len(calls)} model calls",
          flush=True)


def stream_events(api: str, stream: str, last: str) -> list[dict]:
    """The events of a stream that has ended, up to the event type that ends it."""
    events = []
    with urllib.request.urlopen(f"{api}/api/events?stream={stream}", timeout=60) as response:
        for line in response:
            if line.startswith(b"data: "):
                events.append(json.loads(line[6:]))
                if events[-1]["type"] == last:
                    break
    return events


def ask_all(m: Measurement, api: str, kind: str, questions: dict[str, str], repeats: int) -> None:
    with ThreadPoolExecutor(PARALLEL) as pool:
        for done in [pool.submit(m.ask, api, kind, item, repeat, question)
                     for repeat in range(1, repeats + 1) for item, question in questions.items()]:
            done.result()


def dev(m: Measurement) -> None:
    ask_all(m, DEV_API, "dev", {item: q["question"] for item, q in dev_questions().items()}, DEV_REPEATS)


def copy_library(m: Measurement) -> None:
    """A copy of the imported library, so the questions do not show up in the platform people use."""
    state = m.folder / "state"
    if (state / "infoweaver.db").exists():
        return
    shutil.rmtree(state, ignore_errors=True)  # What an interrupted copy left behind.
    state.mkdir(parents=True)
    partial = state / "partial.db"
    with (closing(sqlite3.connect(f"file:{LIBRARY_STATE / 'infoweaver.db'}?mode=ro", uri=True)) as source,
          closing(sqlite3.connect(partial)) as target):
        source.backup(target)
        files, units = (target.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] for table in ("sources", "units"))
    # Copied after the database, so every picture it knows is there.
    shutil.copytree(LIBRARY_STATE / "assets", state / "assets")
    partial.rename(state / "infoweaver.db")
    print(f"library copied: {files} files, {units} units", flush=True)


def blind_run(m: Measurement, name: str) -> None:
    questions = {item: entry["question"] for (_, item), entry in blind_questions(name).items()}
    ended = sum("export" in r or "error" in r for r in m.records("*"))
    if ended == len(questions) * DEV_REPEATS:
        print("every run has ended")
        return
    with service(BLIND_PORT, LIBRARY_DATA, m.folder / "state") as api:
        ask_all(m, api, name, questions, DEV_REPEATS)


def blind_summary(m: Measurement, name: str) -> None:
    """Totals only. Nothing here may tell one question from another."""
    known = blind_questions(name)
    judged = read_json(m.folder / "judge-answers.json")
    verdicts = {r["key"]: r for r in judged["results"]}
    rows: dict[tuple[str, str], list[dict]] = {key: [] for key in known}
    for record in m.records("*"):
        key = record["kind"], record["item"]
        rows[key].append(score(record, verdicts.get(f"{key[0]}:{key[1]}:{record['repeat']}"), known[key]["files"]))
    flat = [row for found in rows.values() for row in found]
    planned = len(known) * DEV_REPEATS
    checks = read_json(m.folder / "judge-check.json")["results"]
    settings = read_json(m.folder / "settings.json")
    result = {
        "set": name, "questions": len(known), "questions_correct": sum(passes(r, DEV_NEEDED) for r in rows.values()),
        "runs_planned": planned, "runs_ended": len(flat), "runs_not_started": planned - len(flat),
        "runs_correct": sum(row["correct"] for row in flat), "status": dict(Counter(row["status"] for row in flat)),
        "citations": sum(row.get("citations", 0) for row in flat),
        "citations_good": sum(row.get("citations_good", 0) for row in flat),
        **{field: spread([row[field] for row in flat if field in row])
           for field in ("seconds", "input_tokens", "output_tokens", "model_calls")},
        "calls_used": m.calls_used(),
        "models": sorted({model for row in flat for model in row.get("models", [])}),
        "judge": {**{field: judged[field] for field in ("model", "temperature", "max_tokens")},
                  "check_as_expected": len(checks) - len(check_failures(checks)), "check_total": len(checks),
                  "answers_scored": len(verdicts) - len(unscored(judged["results"])),
                  "answers_not_scored": len(unscored(judged["results"]))},
        "commit": settings["commit"], "platform_commit": settings["platform_commit"],
        "platform_modified": settings["platform_modified"], "started_at": settings["started_at"]}
    if name == HELD_OUT:
        result |= {"threshold": HELD_OUT_THRESHOLD, "passed": result["questions_correct"] >= HELD_OUT_THRESHOLD}
    write_json(m.folder / "totals.json", result)
    print(json.dumps(result, ensure_ascii=False, indent=1))


def showcase(m: Measurement) -> None:
    """One more question on the same service. Runs that people already started there count as the first ones."""
    spec = read_json(m.folder / "showcase.json")
    for repeat, run_id in enumerate(spec["existing"], 1):
        path = m.folder / "runs" / f"showcase_{spec['item']}_{repeat}.json"
        if path.exists():
            continue
        if request(DEV_API, f"/api/runs/{run_id}")["question"] != spec["question"]:
            sys.exit(f"Run {run_id} answers another question.")
        write_json(path, {"kind": "showcase", "item": spec["item"], "repeat": repeat, "run_id": run_id})
    ask_all(m, DEV_API, "showcase", {spec["item"]: spec["question"]}, SHOWCASE_REPEATS)


def question_set(m: Measurement) -> None:
    """The questions of SET. Every run of them that is already on the service counts, oldest first."""
    path = m.folder / "set.json"
    if not SET:
        sys.exit("SET must name the file with the questions.")
    questions = read_json(Path(SET))
    if not path.exists():
        write_json(path, questions)
    if read_json(path) != questions:
        sys.exit("The questions have changed since this measurement started. Use another NAME.")
    known = {record.get("run_id") for record in m.records("set")}
    started = sorted(request(DEV_API, "/api/runs"), key=lambda run: run["started_at"])
    for entry in questions:
        runs = [run["id"] for run in started if run["question"] == entry["question"]]
        for repeat, run_id in enumerate(runs[:SHOWCASE_REPEATS], 1):
            target = m.folder / "runs" / f"set_{entry['item']}_{repeat}.json"
            if run_id not in known and not target.exists():
                write_json(target, {"kind": "set", "item": entry["item"], "repeat": repeat, "run_id": run_id})
    ask_all(m, DEV_API, "set", {entry["item"]: entry["question"] for entry in questions}, SHOWCASE_REPEATS)


def references(m: Measurement) -> dict[tuple[str, str], dict]:
    """The questions of a measurement: its own set, or the development ones with the showcase or the control cases."""
    if (path := m.folder / "set.json").exists():
        return {("set", entry["item"]): entry for entry in read_json(path)}
    if (path := m.folder / "showcase.json").exists():
        spec = read_json(path)
        known = {("showcase", spec["item"]): {field: spec[field] for field in ("question", "truth", "files")}}
        return known | {("dev", item): question for item, question in dev_questions().items()}
    spec = load_control()
    files = [spec["video_name"], *spec["documents"].values()]
    result = {("control", case["id"]): {"question": spec["question"], "truth": case["truth"], "files": files}
              for case in spec["cases"]}
    return result | {("dev", item): question for item, question in dev_questions().items()}


def is_judged(entry: dict) -> bool:
    return entry.get("expected") != "insufficient"


def check_items(known: dict[tuple[str, str], dict]) -> list[dict]:
    """What the judge must accept (each reference answer) and reject (nonsense, and another question's answer)."""
    items = []
    keys = [key for key, entry in known.items() if is_judged(entry)]
    for index, key in enumerate(keys):
        entry, name = known[key], ":".join(key)
        other = next(known[k]["truth"] for k in keys[index + 1:] + keys[:index] if known[k]["truth"] != entry["truth"])
        for label, answer in (("yes|reference", entry["truth"]), ("no|nonsense", WRONG_ANSWER), ("no|other", other)):
            items.append({"key": f"{name}|{label}", "question": entry["question"], "truth": entry["truth"],
                          "answer": answer})
    return items


def answer_items(m: Measurement, known: dict[tuple[str, str], dict]) -> list[dict]:
    items = []
    for record in m.records("*"):
        run = record.get("export", {}).get("run", {})
        entry = known[record["kind"], record["item"]]
        if run.get("status") in ("answered", "insufficient") and run.get("answer") and is_judged(entry):
            items.append({"key": f"{record['kind']}:{record['item']}:{record['repeat']}", "answer": run["answer"],
                          "question": entry["question"], "truth": entry["truth"]})
    return items


def judge_input(m: Measurement, what: str, known: dict[tuple[str, str], dict]) -> None:
    """Prints the program for the container: the original judge client, the input and the driver."""
    if (m.folder / f"judge-{what}.json").exists():
        items = []  # Every answer is scored only once.
    else:
        items = check_items(known) if what == "check" else answer_items(m, known)
    literal = json.dumps(json.dumps(items))
    print(JUDGE_CLIENT.read_text(encoding="utf-8"), f"_ITEMS = {literal}",
          (HERE / "judge_driver.py").read_text(encoding="utf-8"), sep="\n")


def judge_save(m: Measurement, what: str) -> None:
    path = m.folder / f"judge-{what}.json"
    lines = [line for line in sys.stdin if line.startswith("RESULT:")]
    if not path.exists():
        if not lines:
            sys.exit(f"judge {what}: no result")
        write_json(path, json.loads(lines[-1].removeprefix("RESULT:")))
    results = read_json(path)["results"]
    if what == "check":
        wrong = check_failures(results)
        print(f"judge check: {len(results) - len(wrong)} of {len(results)} as expected")
        if wrong:
            sys.exit("The judge is not usable" + ("." if m.blind else ": " + ", ".join(wrong)))
    elif errors := unscored(results):
        print(f"judge answers: NOT SCORED: {len(errors) if m.blind else ', '.join(errors)}")


def unscored(results: list[dict]) -> list[str]:
    return [r["key"] for r in results if r.get("error") or r.get("parse_error")]


def check_failures(results: list[dict]) -> list[str]:
    return [r["key"] for r in results if r.get("pred") != r["key"].split("|")[1]]


def summary(m: Measurement) -> None:
    known = references(m)
    verdicts = {r["key"]: r for r in read_json(m.folder / "judge-answers.json")["results"]}
    rows: dict[tuple[str, str], list[dict]] = {key: [] for key in known}
    for record in m.records("*"):
        key = record["kind"], record["item"]
        rows[key].append(score(record, verdicts.get(f"{key[0]}:{key[1]}:{record['repeat']}"), known[key]["files"],
                               known[key].get("expected", "answered")))
    planned = {"control": CONTROL_REPEATS, "showcase": SHOWCASE_REPEATS, "set": SHOWCASE_REPEATS, "dev": DEV_REPEATS}
    needed = {"control": CONTROL_REPEATS, "showcase": SHOWCASE_NEEDED, "set": SHOWCASE_NEEDED, "dev": DEV_NEEDED}
    items = [{"kind": kind, "item": item, "planned": planned[kind], "asked": len(found),
              "first_run": min(found, key=lambda r: r.get("started_at") or "~")["run_id"] if found else None,
              "correct": sum(r["correct"] for r in found), "passed": passes(found, needed[kind]), "runs": found}
             for (kind, item), found in rows.items()]
    totals = {kind: total([item for item in items if item["kind"] == kind]) for kind in planned}
    result = {"settings": read_json(m.folder / "settings.json"), "calls_used": m.calls_used(),
              "models": sorted({model for found in rows.values() for r in found for model in r.get("models", [])}),
              "totals": totals, "dev_threshold": DEV_THRESHOLD,
              "dev_passed": totals["dev"]["passed_items"] >= DEV_THRESHOLD, "items": items}
    write_json(m.folder / "results.json", result)
    table = [TABLE_HEAD, "|" + "---|" * TABLE_HEAD.count(" | ") + "---|",
             *(table_line(row) for found in rows.values() for row in found)]
    (m.folder / "table.md").write_text("\n".join(table) + "\n", encoding="utf-8")
    print("\n".join(table))
    print(json.dumps({k: v for k, v in result.items() if k != "items"}, ensure_ascii=False, indent=1))
    for item in items:
        print(f"{item['kind']} {item['item']}: {item['correct']}/{item['planned']} "
              f"{'pass' if item['passed'] else 'FAIL'}, first run {item['first_run']}")


def total(items: list[dict]) -> dict:
    rows = [row for item in items for row in item["runs"]]
    return {"runs": len(rows), "correct_runs": sum(row["correct"] for row in rows),
            "passed_items": sum(item["passed"] for item in items), "items": len(items),
            **{name: spread([row[name] for row in rows if name in row])
               for name in ("seconds", "tool_calls", "model_calls", "input_tokens", "output_tokens")}}


TABLE_HEAD = ("| 項目 | 次 | 狀態 | 對錯 | Judge | 秒 | 搜尋/讀/看/提交 | 輸入 token | 輸出 token | "
              "引用：已交付且可回溯／全部 | 標準答案檔案：已引用／全部 |")


def table_line(row: dict) -> str:
    judge = "–" if row["judge_pred"] is None else f"{row['judge_pred']} {row['judge_score']}"
    cells = [row["item"], row["repeat"], row["status"], "✓" if row["correct"] else "✗", judge]
    if "seconds" in row:
        cells += [f"{row['seconds']:.0f}", "/".join(map(str, row["tools"].values())), f"{row['input_tokens']:,}",
                  f"{row['output_tokens']:,}", f"{row['citations_good']}/{row['citations']}",
                  f"{row['expected_cited']}/{row['expected_files']}"]
    else:
        cells += ["–"] * 6
    return "| " + " | ".join(map(str, cells)) + " |"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--name", default="measurement", help="folder under workspace/eval/")
    parser.add_argument("step", choices=["prepare", "control", "showcase", "set", "dev", "run","judge-input", "judge-save",
                                         "summary"])
    parser.add_argument("what", nargs="?", choices=["check", "answers"])
    parser.add_argument("--blind", choices=[HELD_OUT, REHEARSAL],
                        help="measure this set and show only totals; the folder is named after the set")
    args = parser.parse_args()
    if args.step.startswith("judge") and not args.what:
        parser.error("judge steps need `check` or `answers`")
    if args.step == "run" and not args.blind:
        parser.error("`run` is for blind sets and needs --blind")
    if args.blind:
        if args.step in ("prepare", "control", "showcase", "set", "dev"):
            parser.error(f"`{args.step}` does not belong to a blind measurement")
        blind_main(args)
        return
    m = Measurement(ROOT / "workspace/eval" / args.name)
    if args.step in ("control", "showcase", "set", "dev"):
        m.deadline()
    if args.step == "judge-input":
        judge_input(m, args.what, references(m))
    elif args.step == "judge-save":
        judge_save(m, args.what)
    else:
        {"prepare": prepare, "control": control, "showcase": showcase, "set": question_set, "dev": dev,
         "summary": summary}[args.step](m)


def blind_main(args: argparse.Namespace) -> None:
    # One fixed folder per set, so the held-out questions cannot be measured a second time by accident.
    m = Measurement(ROOT / "workspace/eval" / args.blind, blind=True)
    try:
        m.deadline()
        if args.step == "run":
            copy_library(m)
            blind_run(m, args.blind)
        elif args.step == "judge-input":
            judge_input(m, args.what, blind_questions(args.blind))
        elif args.step == "judge-save":
            judge_save(m, args.what)
        else:
            blind_summary(m, args.blind)
    except Exception as exc:
        # The message and the traceback could quote a question or an answer.
        sys.exit(f"{args.step} stopped: {type(exc).__name__}")


if __name__ == "__main__":
    main()
