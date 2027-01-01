"""Ask the running service, wait, and print what the agent did. Uses only the HTTP API.

    python3 ask.py PORT [REPEAT] [QUESTION NUMBER ...]     run the sample questions
    python3 ask.py PORT check                              check the citations of every run
"""
import json
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

QUESTIONS = [
    "學員要完成幾次雙人飛行，才可以第一次單人飛行？",
    "林予安這一季的機棚費要付多少元？",
    "營地照片裡，安全旗的位置符合規定嗎？",
    "起飛示範影片中，滑翔機在第幾秒到第幾秒之間和拖曳繩分開？",
    "夜航燈需要幾瓦？",
]


class Service:
    def __init__(self, port: str):
        self.base = f"http://127.0.0.1:{port}/api"

    def get(self, path: str, body: dict | None = None):
        request = urllib.request.Request(self.base + path, json.dumps(body).encode() if body else None,
                                         {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.load(response)

    def works(self, path: str) -> bool:
        with urllib.request.urlopen(self.base + path, timeout=60) as response:
            return response.status == 200 and bool(response.read(1))


def ask(service: Service, question: str) -> dict:
    run_id = service.get("/runs", {"question": question})["id"]
    while (run := service.get(f"/runs/{run_id}"))["status"] == "running":
        time.sleep(1)
    return run


def show(service: Service, run: dict) -> None:
    events = service.get(f"/runs/{run['id']}/export")["events"]
    returned = [e["payload"] for e in events if e["type"] == "tool.returned"]
    steps = [p["tool"] + ("!" if p["error"] else "") for p in returned]
    start, end = (datetime.fromisoformat(run[name]) for name in ("started_at", "finished_at"))
    print(f"\n## {run['question']}\n{run['id']} {run['status']} {(end - start).total_seconds():.0f}s {run['usage']}")
    print(" > ".join(steps))
    for payload in returned:
        if payload["error"]:
            print("  error:", payload["error"][:200])
    print(run["answer"], "\ncitations:", run["citations"], flush=True)


def check(service: Service) -> bool:
    """Every citation was delivered in its run, and leads to a unit, its source file and its picture."""
    good = total = 0
    for run in service.get("/runs"):
        export = service.get(f"/runs/{run['id']}/export")
        units = {unit["id"]: unit for unit in export["units"]}
        delivered = {unit_id for e in export["events"] if e["type"] == "tool.returned"
                     and e["payload"]["tool"] in ("read", "view") and not e["payload"]["error"]
                     for unit_id in e["payload"]["unit_ids"]}
        for unit_id in run["citations"]:
            unit = units.get(unit_id)
            ok = (unit is not None and unit_id in delivered and service.works(f"/sources/{unit['source_id']}/raw")
                  and (not unit["asset_id"] or service.works(f"/assets/{unit['asset_id']}")))
            total, good = total + 1, good + ok
            if not ok:
                print("BAD", run["id"], unit_id)
    print(f"{good} of {total} citations were delivered in their run and lead to their source")
    return good == total


if __name__ == "__main__":
    service, rest = Service(sys.argv[1]), sys.argv[2:]
    if rest == ["check"]:
        sys.exit(not check(service))
    repeat, *numbers = map(int, rest or ["1"])
    chosen = [QUESTIONS[n - 1] for n in numbers] or QUESTIONS
    with ThreadPoolExecutor(3) as pool:
        for run in pool.map(lambda question: ask(service, question), chosen * repeat):
            show(service, run)
