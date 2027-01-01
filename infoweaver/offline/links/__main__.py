"""Makes the links of the library again: `make links`. Safe while the service is running.

With `--service` the caller notes the result in the last import. Otherwise this program does.
"""
import os
import sys

# Before NumPy is loaded. Every worker process uses one core, and forking is only safe without other threads.
os.environ["OPENBLAS_NUM_THREADS"] = "1"

import json  # noqa: E402

from ...core.config import Settings  # noqa: E402
from ...core.db import Database  # noqa: E402
from ...core.events import EventLog  # noqa: E402
from ...core.store import Store  # noqa: E402
from .build import WORKERS, build  # noqa: E402


def main() -> None:
    os.nice(10)  # Questions and imports go first.
    settings = Settings.from_env()
    database = Database(settings.state_dir / "infoweaver.db")
    store = Store(database, EventLog(database), settings.state_dir)
    # A job that ends from here on may be missing in the links, so it does not count as linked.
    job_id = store.last_finished_job()
    report = build(store, settings, min(WORKERS, os.cpu_count() or 1))
    if job_id and "--service" not in sys.argv[1:]:
        store.record_links(job_id, files=report["files"], links=report["links"], ms=round(report["total_seconds"] * 1000))
    database.close()
    print(json.dumps(report))


if __name__ == "__main__":
    main()
