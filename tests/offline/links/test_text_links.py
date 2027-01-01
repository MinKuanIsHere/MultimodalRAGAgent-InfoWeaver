"""Links that come from what files say. The library here is fictional."""
import hashlib

import pytest

from infoweaver.core.models import Locator, Source, Unit
from infoweaver.offline.links import text
from infoweaver.offline.links.library import File


def make(path, *texts, origin="extracted", properties=(), **locator):
    source_id = hashlib.sha256(path.encode()).hexdigest()[:12]
    units = [Unit(id=f"{source_id}-{i}", source_id=source_id, seq=i, kind="text", text=value, origin=origin,
                  locator=Locator(**locator)) for i, value in enumerate(texts, 1)]
    source = Source(id=source_id, path=path, media_type="text/plain", size=1, status="indexed")
    return File(source=source, units=units, properties=dict(properties))


FILLER = [make(f"filler{i}.txt", f"nothing to see in the {word} here") for i, word in enumerate(
    ["garden", "kitchen", "harbour", "tower", "cellar", "attic"])]


# --- mentions

def test_a_file_name_in_a_text_points_to_that_file():
    post = make("post.md", "Pictures to use: lighthouse_at_dawn.jpg and two more.")
    picture = make("pictures/lighthouse_at_dawn.jpg", "A tower by the sea.", origin="vlm")
    [link] = text.mentions([post, picture, *FILLER])
    assert link.directed and [end.source_id for end in link.ends] == [post.source.id, picture.source.id]
    assert link.ends[0].evidence == "lighthouse_at_dawn.jpg"


def test_a_file_name_inside_a_longer_name_is_not_a_mention():
    post = make("post.md", "See old_map.png.")
    assert text.mentions([post, make("map.png", "A map.", origin="vlm")]) == []


def test_a_document_title_in_another_document_is_a_mention():
    paper = make("p1.pdf", "# Weather Signals of the Northern Lighthouse Keepers\n\nText.", page=1)
    other = make("p2.pdf", "As shown in Weather signals of the northern\nlighthouse keepers, 1931.", page=4)
    [link] = text.mentions([paper, other, *FILLER])
    assert link.directed and link.ends[0].source_id == other.source.id


def test_a_short_title_is_too_common_to_be_a_mention():
    assert text.mentions([make("a.pdf", "# Introduction\n\nText.", page=1), make("b.pdf", "1 Introduction", page=1)]) == []


def test_a_model_description_mentions_nothing():
    picture = make("a.png", "The screen shows lighthouse_at_dawn.jpg.", origin="vlm")
    assert text.mentions([picture, make("lighthouse_at_dawn.jpg", "A tower.", origin="vlm")]) == []


# --- conversations

def mail(path, sender, to, subject, date):
    return make(path, f"From: {sender}\nTo: {to}\nDate: {date}\nSubject: {subject}\n\nHello!")


ADA, BO, CY, DI = (f"{name} <{name.lower()}@example.com>" for name in ("Ada", "Bo", "Cy", "Di"))


def test_an_answer_belongs_to_the_mail_before_it():
    first = mail("1.eml", ADA, BO, "The lamp", "Sat, 18 Oct 2025 16:04:30 -0000")
    second = mail("2.eml", BO, ADA, "Re: The lamp", "Sat, 18 Oct 2025 17:04:30 -0000")
    [link] = text.conversations([first, second])
    assert link.directed and [end.source_id for end in link.ends] == [second.source.id, first.source.id]
    assert "Re: The lamp" in link.ends[0].evidence


@pytest.mark.parametrize("sender, subject", [(CY, "Re: The lamp"), (BO, "Another lamp")])
def test_other_people_or_subjects_are_other_conversations(sender, subject):
    first = mail("1.eml", ADA, BO, "The lamp", "Sat, 18 Oct 2025 16:04:30 -0000")
    second = mail("2.eml", sender, DI, subject, "Sat, 18 Oct 2025 17:04:30 -0000")
    assert text.conversations([first, second]) == []


# --- passages

WORDS = "every keeper must light the lamp one hour before sunset and write the time in the book"


def test_a_shared_passage_links_two_files():
    [link] = text.passages([make("a.txt", f"Rules. {WORDS}."), make("b.txt", f"Remember: {WORDS}!"), *FILLER])
    assert link.type == "same_passage" and not link.directed
    assert "light the lamp one hour before sunset" in link.ends[0].evidence


def test_descriptions_written_by_a_model_share_phrases_without_meaning_anything():
    assert text.passages([make("a.png", WORDS, origin="vlm"), make("b.png", WORDS, origin="vlm")]) == []


def test_a_passage_in_many_files_is_a_form_letter():
    assert text.passages([make(f"{i}.txt", WORDS) for i in range(text.COMMON + 1)]) == []


# --- identifiers

@pytest.mark.parametrize("first, second", [
    ("Write to keeper@example.com", "E-mail: KEEPER@example.com"), ("Card S1234567D", "Number: S1234567D"),
    ("Call +65 8123 4567", "Phone: + 6 5 812 3 4 5 6 7"), ("Phone 8123 4567", "Mobile +65 81234567")])
def test_an_identifier_links_files_however_it_is_spaced(first, second):
    [link] = text.identifiers([make("a.txt", first), make("b.txt", second), *FILLER])
    assert link.type == "same_identifier"


def test_a_street_address_is_an_identifier():
    [link] = text.identifiers([make("a.txt", "Lives at 13 Gull Lane East, #11"), make("b.txt", "13 GULL LANE EAST")])
    assert "13 Gull Lane East" in link.reason


@pytest.mark.parametrize("value", ["60 40 20 0 100 80 60", "23 24 25 26 27", "2025-10-18", "12 345", "1920x1080", "10:00:00",
                                   "3.14159265", "2024-2025"])
def test_dates_sizes_and_plain_numbers_are_not_identifiers(value):
    assert text.identifiers([make("a.txt", value), make("b.txt", value)]) == []


# --- names

def test_a_rare_name_links_files_in_any_order_of_its_words():
    [link] = text.names([make("Orla Quill.txt", "Signed by Orla Quill."), make("b.txt", "QUILL Orla, keeper"), *FILLER])
    assert link.type == "same_name" and "Orla Quill" in link.reason


def test_one_name_that_neither_file_is_about_can_be_a_coincidence():
    one = [make("a.txt", "We met Orla Quill."), make("b.txt", "Orla Quill was there."), *FILLER]
    two = [make("a.txt", "We met Orla Quill at Port Ravenna."), make("b.txt", "Orla Quill was in Port Ravenna."), *FILLER]
    assert text.names(one) == [] and len(text.names(two)) == 1


def test_a_folder_name_confirms_what_the_text_says():
    files = [make(f"Port Ravenna/{i}.jpg", "A view of Port Ravenna." if i < 5 else "A view.", origin="vlm") for i in range(6)]
    assert len(text.names(files)) == 10  # Every two of the five that say it.


def test_ordinary_words_in_capitals_are_not_a_name():
    files = [make("a.txt", "Date of Birth: 1990"), make("b.txt", "Date of Birth: 1991"), make("c.txt", "the date of birth")]
    assert text.names(files) == []


def test_a_name_in_passing_in_a_long_file_is_not_enough():
    book = make("book.txt", "We met Orla Quill.", *["A page about the sea."] * 199)
    assert text.names([book, make("b.txt", "Orla Quill wrote this."), *FILLER]) == []


def test_a_numbered_file_name_gives_its_subject():
    [link] = text.names([make("Raven Point_1.jpg", "A rock.", origin="vlm"),
                         make("trip.txt", "We sailed around Raven Point."), *FILLER])
    assert "Raven Point_1.jpg" in [end.evidence for end in link.ends]


def test_a_name_in_the_properties_of_a_file_counts():
    [link] = text.names([make("x.jpg", "A person.", origin="vlm", properties=[("Author", "Orla Quill")]),
                         make("b.txt", "Orla Quill wrote this."), *FILLER])
    assert any("file property" in end.evidence for end in link.ends)


def test_a_single_word_has_to_be_the_subject_of_both_files():
    first, second = make("Ravenna_1.jpg", "x", origin="vlm"), make("Ravenna harbour.txt", "Boats.")
    other = make("trip.txt", "Ravenna is far.")
    links = text.names([first, second, other, *FILLER])
    assert [{end.source_id for end in link.ends} for link in links] == [{first.source.id, second.source.id}]


def test_reasons_name_the_files_because_each_side_is_read_alone():
    [link] = text.mentions([make("plan.txt", "See lamp.png."), make("lamp.png", "A lamp.", origin="vlm")])
    assert link.reason.startswith("plan.txt contains the name of lamp.png")


def test_a_part_of_a_file_name_counts_even_if_its_words_are_ordinary():
    links = text.names([make("Ravenna Silver Anchor Logo.png", "x", origin="vlm"), make("Silver Anchor.png", "x", origin="vlm"),
                        make("manual.pdf", "The Silver Anchor is our sign."), make("b.txt", "a silver spoon and an anchor")])
    assert len(links) == 3 and all("Silver Anchor" in link.reason for link in links)


def test_a_file_name_in_small_letters_without_apostrophe_is_recognised():
    links = text.names([make("quillans_manual.pdf", "How to use the sign."), make("Quillan Sign.png", "x", origin="vlm"),
                        make("ad.txt", "Come to Quillan's today."), *FILLER])
    assert any({"quillans_manual.pdf", "Quillan Sign.png"} == {end.evidence for end in link.ends} for link in links)


def test_a_place_in_the_text_of_several_files_is_too_general_without_a_subject():
    assert text.names([make(f"{i}.txt", "We went to Port Ravenna.") for i in range(text.FEW + 1)]) == []


def test_a_name_in_many_files_says_little():
    assert text.names([make(f"{i}.txt", "Orla Quill was here.") for i in range(text.COMMON + 1)]) == []


# --- series

def test_hand_numbered_files_in_one_folder_are_a_series():
    links = text.series([make("trip/camp1.png", "x"), make("trip/camp2.png", "x"), make("other/camp3.png", "x")])
    assert [link.type for link in links] == ["same_series"]


def test_numbers_given_by_a_camera_or_a_website_are_not_a_series():
    assert text.series([make("IMG_2041.jpg", "x"), make("IMG_2042.jpg", "x")]) == []


# --- days

def test_the_same_day_in_different_notations():
    files = [make("a.ics", "DTSTART: 2024-06-15 10:00:00"), make("b.txt", "On 15 June 2024 we sailed."),
             make("c.jpg", "A boat.", origin="vlm", properties=[("DateTimeOriginal", "2024:06:15 11:30:15")])]
    assert len(text.days(files)) == 3


def test_bookkeeping_times_of_a_calendar_are_not_its_days():
    assert text.days([make("a.ics", "DTSTAMP: 2024-06-15 10:00:00 UTC"), make("b.txt", "On 15 June 2024 we sailed.")]) == []


def test_two_files_with_many_dates_do_not_meet_on_one_of_them():
    diary = make("diary.md", *[f"2024-06-{day:02} A day." for day in range(1, 11)])
    report = make("report.md", *[f"2024-06-{day:02} A row." for day in range(5, 15)])
    event = make("event.txt", "Meet on 15 May 2024 or 6 June 2024.")
    links = text.days([diary, report, event])
    assert len(links) == 2 and all(event.source.id in [end.source_id for end in link.ends] for link in links)


def test_the_time_of_the_last_change_is_only_compared_among_pictures():
    changed = [make(f"{i}.jpg", "x", origin="vlm", properties=[("DateTime", "2024:06:15 11:30:15")]) for i in (1, 2)]
    links = text.days([*changed, make("b.txt", "On 15 June 2024 we sailed.")])
    assert len(links) == 1 and "stored in both pictures" in links[0].reason


def test_an_ambiguous_date_is_left_out():
    assert text.days([make("a.txt", "05/06/2024"), make("b.txt", "5 June 2024")]) == []
