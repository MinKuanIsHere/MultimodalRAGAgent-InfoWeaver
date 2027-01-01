"""Import records of real parsers, run through the real queue with a fake model service."""
import asyncio

import httpx
import pytest
from samples import make_media, make_pdf, paragraph, picture

from infoweaver.api.queue import ImportQueue
from infoweaver.core.llm import ModelClient
from infoweaver.offline.provider import create


def job_calls(core, job_id):
    return [e.payload for e in core.events.list(f"job:{job_id}") if e.type == "model.called"]


def check_totals(core):
    """Every call belongs to one source, and the sources add up to the job. Returns the records by path."""
    records = {s.path: core.imports.latest()[s.id] for s in core.store.sources()}
    [job_id] = {r.job_id for r in records.values()}
    calls = job_calls(core, job_id)
    ids = {s.id: s.path for s in core.store.sources()}
    for path, record in records.items():
        own = [c for c in calls if ids[c["source_id"]] == path]
        assert record.model_calls == len(own), path
        assert record.input_tokens == (sum(c["input_tokens"] or 0 for c in own)
                                       if any(c["input_tokens"] is not None for c in own) or not own else None)
    assert sum(r.model_calls for r in records.values()) == len(calls)
    assert sum(r.failed_calls for r in records.values()) == sum(c["error"] is not None for c in calls)
    assert sum(r.input_tokens or 0 for r in records.values()) == sum(c["input_tokens"] or 0 for c in calls)
    assert sum(r.output_tokens or 0 for r in records.values()) == sum(c["output_tokens"] or 0 for c in calls)
    return records


@pytest.fixture
def files(tmp_path):
    scan = {"content": "q 612 0 0 792 0 0 cm /Im Do Q", "image": picture((600, 780), "JPEG")}
    clip = make_media(tmp_path / "clip.mp4", "testsrc=s=320x180:r=10:d=3", "sine=f=300:d=3", video="[0:v]null[v]",
                      audio="1:a")
    return {"note.txt": b"The lantern needs two batteries.", "photo.png": picture(),
            "scan.pdf": make_pdf([scan, {"content": paragraph(720)}]), "clip.mp4": clip}


@pytest.fixture
def usage(core, models):
    """Every reply reports different usage, except transcripts, which report none, as in the real service."""
    answer, serial = models.handle, iter(range(1, 1000))

    async def handle(request):
        response = await answer(request)
        if response.is_success and not request.url.path.endswith("transcriptions"):
            body = response.json() | {"usage": {"prompt_tokens": 10 ** 3 + next(serial), "completion_tokens": 3}}
            return httpx.Response(200, json=body)
        return response
    core.models = ModelClient(core.settings, core.events, httpx.MockTransport(handle))


def test_files_imported_together_add_up_to_the_job(core, ingest, usage, files):
    ingest(files)
    records = check_totals(core)
    assert records["note.txt"].model_calls == 1
    assert records["note.txt"].stages.describe is None
    assert records["photo.png"].model_calls == 2
    assert records["clip.mp4"].unreported_calls == 1, "the transcript has no usage"
    assert all(r.cached == 0 for r in records.values())


def test_cached_answers_are_counted_and_not_called_again(core, models, ingest, files):
    ingest(files)
    first = check_totals(core)
    ingest(files)
    again = check_totals(core)
    assert again["note.txt"].cached == 0
    assert again["photo.png"].cached == 1 and again["photo.png"].model_calls == 1, "only the embedding"
    # One call of each file is the embedding. All others are now cached.
    assert again["clip.mp4"].cached == first["clip.mp4"].model_calls - 1
    assert again["scan.pdf"].cached == first["scan.pdf"].model_calls - 1


def test_failed_calls_belong_to_their_file(core, models, ingest):
    def reply(path, body):
        if path.endswith("completions"):
            return httpx.Response(400, text="bad request")
    models.reply = reply
    ingest({"photo.png": picture(), "note.txt": b"The lantern needs two batteries."})
    records = check_totals(core)
    photo = records["photo.png"]
    assert (photo.status, photo.model_calls, photo.failed_calls, photo.unreported_calls) == ("failed", 1, 1, 1)
    assert (photo.input_tokens, photo.output_tokens, photo.cached) == (None, None, 0)
    assert records["note.txt"].failed_calls == 0


def test_a_file_that_breaks_the_parser_still_has_a_complete_record(core, models, ingest):
    ingest({"a.docx": b"not a zip", "b.txt": b"Fine."})
    broken = check_totals(core)["a.docx"]
    assert (broken.status, broken.model_calls, broken.cached, broken.input_tokens) == ("failed", 0, 0, 0)


def test_a_restart_and_a_second_import_count_only_the_last_attempt(core, models):
    (core.settings.data_dir / "a.png").write_bytes(picture())

    async def interrupted():
        queue = ImportQueue(core, create(core))
        waiting = asyncio.Event()

        async def hang(request):
            waiting.set()
            await asyncio.sleep(60)
        answering, core.models = core.models, ModelClient(core.settings, core.events, httpx.MockTransport(hang))
        await queue.submit("")
        worker = asyncio.create_task(queue.run())
        await waiting.wait()
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        core.models = answering

    async def complete():
        queue = ImportQueue(core, create(core))
        job = await queue.submit("")
        worker = asyncio.create_task(queue.run())
        while core.store.job(job.id).status != "finished":
            await asyncio.sleep(0.01)
        worker.cancel()

    asyncio.run(interrupted())
    core.store.recover()
    assert core.imports.latest() == {}
    asyncio.run(complete())
    [record] = core.imports.latest().values()
    assert (record.status, record.model_calls, record.failed_calls) == ("indexed", 2, 0)
