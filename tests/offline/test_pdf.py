import json

import httpx
from samples import make_pdf, paragraph, picture, text_line

from infoweaver.offline.text import LIMIT

PHOTO = picture((600, 780), "JPEG")
FULL_PAGE = "q 612 0 0 792 0 0 cm /Im Do Q"


def test_text_pages_need_no_model_and_link_to_their_page_image(core, ingest, models):
    source = ingest({"a.pdf": make_pdf([
        {"content": text_line("Keeping the Light", 72, 720, 22) + "\n" + paragraph(680)},
        {"content": paragraph(720)}])})
    units = core.store.units(source.id)
    assert source.status == "indexed" and models.prompts == []
    assert [(u.locator.page, u.locator.heading, u.origin) for u in units] == [
        (1, "Keeping the Light", "extracted"), (2, "Keeping the Light", "extracted")]
    assert units[0].text.startswith("# Keeping the Light\n\nThe lighthouse keeper")
    for unit in units:
        asset = core.store.asset(unit.asset_id)
        assert (asset.kind, asset.locator.page) == ("page", unit.locator.page) and max(asset.width, asset.height) >= 1600


def test_scanned_page_is_read_by_the_model(core, ingest, models):
    models.reading |= {"text": "First line.\n\nSecond line."}
    source = ingest({"a.pdf": make_pdf([{"content": FULL_PAGE, "image": PHOTO}, {"content": paragraph(720)}])})
    units = core.store.units(source.id)
    assert [(u.kind, u.origin, u.locator.page) for u in units] == [
        ("text", "ocr", 1), ("page", "vlm", 1), ("text", "extracted", 2)]
    assert units[0].text == "First line.\n\nSecond line."
    assert "a page of a document" in models.prompts[0]


def test_picture_beside_text_is_described_with_its_region(core, ingest, models):
    source = ingest({"a.pdf": make_pdf([
        {"content": paragraph(720) + "\nq 200 0 0 200 72 200 cm /Im Do Q", "image": PHOTO}])})
    text, page = core.store.units(source.id)
    assert text.origin == "extracted" and (page.kind, page.origin) == ("page", "vlm")
    asset = core.store.asset(page.asset_id)
    x, y, width, height = page.locator.region
    scale = asset.width / 612
    assert abs(x - 72 * scale) < 40 and abs(y - (792 - 400) * scale) < 40
    assert abs(width - 200 * scale) < 60 and abs(height - 200 * scale) < 60


def test_ruled_table_is_not_a_picture(ingest, models):
    rules = "\n".join(f"72 {y} m 540 {y} l S" for y in range(300, 700, 40))
    rules += "\n" + "\n".join(f"{x} 300 m {x} 660 l S" for x in range(72, 541, 117))
    cells = "\n".join(text_line(f"cell {x}", x + 5, y + 12) for y in range(300, 660, 40) for x in range(72, 540, 117))
    ingest({"a.pdf": make_pdf([{"content": f"{rules}\n{cells}"}])})
    assert models.prompts == []


def test_line_drawing_is_a_picture(core, ingest):
    arrows = "\n".join(f"{x} 300 m {x + 60} 380 l S" for x in range(100, 460, 40))
    source = ingest({"a.pdf": make_pdf([{"content": f"{paragraph(720)}\n{arrows}"}])})
    page = core.store.units(source.id)[-1]
    asset = core.store.asset(page.asset_id)
    assert page.kind == "page" and page.locator.region[1] > asset.height * 0.4


def test_filled_form_fields_follow_their_labels(core, ingest):
    content = "\n".join([paragraph(300), text_line("Boat name:", 72, 700), text_line("Sail", 72, 660), text_line("Oar", 200, 660)])
    source = ingest({"a.pdf": make_pdf([{"content": content, "fields": [
        "/FT /Tx /T (n) /V (Marigold) /Rect [140 695 300 712]",
        "/FT /Btn /T (s) /V /Yes /AS /Yes /Rect [100 657 112 669]",
        "/FT /Btn /T (o) /V /Off /AS /Off /Rect [230 657 242 669]"]}])})
    text = core.store.units(source.id)[0].text
    assert "Boat name: Marigold" in text and "Sail [x] Oar [ ]" in text


def test_refused_page_makes_the_file_partial_and_keeps_the_rest(core, ingest, models):
    models.reading |= {"status": "refused", "description": "I cannot assist with this."}
    source = ingest({"a.pdf": make_pdf([{"content": FULL_PAGE, "image": PHOTO}, {"content": paragraph(720)}])})
    assert source.status == "partial" and source.error.startswith("page 1: The model refused")
    assert [u.locator.page for u in core.store.units(source.id)] == [2]


def test_blank_page_is_not_an_error(core, ingest, models):
    source = ingest({"a.pdf": make_pdf([{}, {"content": paragraph(720)}])})
    assert source.status == "indexed" and models.prompts == []


def test_too_much_ocr_text_is_split(core, ingest, models):
    models.reading |= {"text": "A long line about ropes and knots. " * 400, "description": ""}
    source = ingest({"a.pdf": make_pdf([{"content": FULL_PAGE, "image": PHOTO}])})
    units = core.store.units(source.id)
    assert max(len(u.text) for u in units) <= LIMIT and sum(u.text.count("ropes") for u in units) == 400


def test_endless_answer_is_asked_again(core, ingest, models):
    answers = iter(["length", "stop"])
    models.reply = lambda path, body: httpx.Response(200, json={"choices": [
        {"message": {"content": json.dumps(models.reading)}, "finish_reason": next(answers)}]}) if "chat" in path else None
    source = ingest({"a.pdf": make_pdf([{"content": FULL_PAGE, "image": PHOTO}])})
    assert source.status == "indexed" and len(models.prompts) == 2


def test_damaged_pdf_fails(ingest):
    source = ingest({"a.pdf": b"%PDF-1.7 broken"})
    assert source.status == "failed" and "cannot be opened as a PDF" in source.error


def test_ids_are_stable_over_imports(core, ingest):
    files = {"a.pdf": make_pdf([{"content": FULL_PAGE, "image": PHOTO}, {"content": paragraph(720)}])}
    before = [u.id for u in core.store.units(ingest(files).id)]
    assert [u.id for u in core.store.units(ingest(files).id)] == before
