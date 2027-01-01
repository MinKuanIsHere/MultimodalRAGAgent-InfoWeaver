"""Replies that repeat themselves until the token limit, and the import that follows a partial one."""
import json

import httpx
import pytest
from samples import make_pdf, paragraph, picture

from infoweaver.offline.vision import IMAGE, MAX_TOKENS

LOOP = '{"text": "Harbour\\n' + "Lantern\\n" * 800
SCAN = {"content": "q 612 0 0 792 0 0 cm /Im Do Q BT /F1 12 Tf 72 700 Td (Harbour plan) Tj ET",
        "image": picture((600, 780), "JPEG")}
FIGURE = {"content": f"{paragraph(720)} q 300 0 0 200 100 200 cm /Im Do Q", "image": picture((600, 400), "JPEG")}


@pytest.fixture
def endless(models):
    """Makes the first `times` answers to prompts with `words` endless."""
    def start(times, words=""):
        left = [times]

        def reply(path, body):
            if path.endswith("completions") and words in body["messages"][0]["content"][0]["text"] and left[0]:
                left[0] -= 1
                return httpx.Response(200, json={"choices": [{"message": {"content": LOOP}, "finish_reason": "length"}]})
        models.reply = reply
        models.requests.clear()
    return start


def asked(models):
    return [body for path, body in models.requests if path.endswith("completions")]


def test_an_endless_reply_is_asked_again_in_a_different_way_each_time(core, ingest, models, endless):
    endless(3)
    source = ingest({"a.png": picture()})
    assert source.status == "indexed"
    assert "paper boat" in core.store.units(source.id)[0].text
    first, *again = asked(models)
    # The service answers the same request the same way, so only another seed gives another answer.
    assert len(again) == 3 and len({body["seed"] for body in again}) == 3
    assert all(body["temperature"] > 0 for body in again)
    assert all(body["messages"] == first["messages"] for body in again)


def test_a_reply_that_never_ends_is_reported_and_not_stored(core, ingest, models, endless):
    endless(1000)
    source = ingest({"a.pdf": make_pdf([FIGURE])})
    assert source.status == "partial" and source.error == "page 1: The model's reply was cut off."
    assert len(asked(models)) == 4
    assert core.store.units(source.id) and not any("Lantern" in u.text for u in core.store.units(source.id))
    assert list((core.settings.state_dir / "model-cache").iterdir()) == []


@pytest.fixture
def rejects(models, endless):
    """The first `times` answers are endless, and requests with a seed are rejected with `error`."""
    def start(times, error, status=400):
        endless(times)
        answer = models.reply
        models.reply = lambda path, body: httpx.Response(status, text=error) if "seed" in body else answer(path, body)
    return start


@pytest.mark.parametrize("error", ["Unrecognized request argument supplied: seed",
                                   '{"detail": [{"loc": ["body", "seed"], "msg": "Extra inputs are not permitted"}]}'])
def test_a_service_without_seeds_is_asked_again_without_one(ingest, models, rejects, error):
    rejects(1, error)
    assert ingest({"a.png": picture()}).status == "indexed"
    first, seeded, plain = asked(models)
    assert "seed" not in first and "seed" in seeded and "seed" not in plain
    assert plain == {key: value for key, value in seeded.items() if key != "seed"}


def test_a_rejected_seed_is_not_sent_again_for_the_same_image(ingest, models, rejects):
    rejects(1000, "seed is not supported")
    source = ingest({"a.png": picture()})
    assert source.status == "failed" and "cut off" in source.error
    assert [(body["temperature"], "seed" in body) for body in asked(models)] == [
        (0, False), (0.4, True), (0.4, False), (0.8, False), (0.8, False)]


@pytest.mark.parametrize("status, error", [(400, "The image is too large"), (400, "harbour-seed-1 cannot read images"),
                                           (404, "seed is not supported")])
def test_other_errors_of_a_retry_are_final(ingest, models, rejects, status, error):
    rejects(1, error, status)
    source = ingest({"a.png": picture()})
    assert source.status == "failed" and error in source.error
    assert len(asked(models)) == 2


def test_an_error_of_the_first_request_is_final(ingest, models):
    models.reply = lambda path, body: httpx.Response(400, text="seed is not supported")
    assert ingest({"a.png": picture()}).status == "failed"
    assert len(asked(models)) == 1


def test_the_first_request_has_not_changed(ingest, models):
    ingest({"a.png": picture()})
    [body] = asked(models)
    assert {key: body[key] for key in body if key not in ("messages", "response_format")} == {
        "model": "gemma-4-26B-A4B-it", "temperature": 0, "max_tokens": MAX_TOKENS}
    assert body["messages"][0]["content"][0]["text"] == IMAGE


def test_the_answer_after_a_repeat_is_reused(ingest, models, endless):
    endless(1)
    ingest({"a.png": picture()})
    models.requests.clear()
    ingest({"a.png": picture()})
    assert asked(models) == []


def test_importing_again_asks_only_for_the_page_that_failed(core, ingest, models, endless):
    files = {"a.pdf": make_pdf([SCAN, FIGURE, {"content": paragraph(720)}])}
    models.reading |= {"text": "Plan of the harbour"}
    endless(1000, "running text")
    source = ingest(files)
    assert source.status == "partial"
    before = core.store.units(source.id)

    endless(0)
    source = ingest(files)
    after = core.store.units(source.id)
    assert source.status == "indexed"
    assert [("running text" in json.dumps(body)) for body in asked(models)] == [True]
    assert {u.id for u in before} < {u.id for u in after}
    assert [(u.kind, u.locator.page) for u in after if u not in before] == [("page", 2)]


def test_text_replaced_by_a_later_reading_can_still_be_opened(core, ingest, models, endless):
    """A scan keeps its own few words while it cannot be read. The reading replaces them under a new id."""
    files = {"a.pdf": make_pdf([SCAN])}
    endless(1000)
    [old] = core.store.units(ingest(files).id)
    assert old.text == "Harbour plan"
    endless(0)
    models.reading |= {"text": "Plan of the harbour", "description": ""}
    [new] = core.store.units(ingest(files).id)
    assert new.text == "Plan of the harbour" and new.id != old.id
    assert core.store.unit(old.id).text == "Harbour plan"
    assert core.store.asset(core.store.unit(old.id).asset_id)
