"""Links that come from what files say, in their text, their names and their properties.

Each function looks for one kind of evidence in the whole library and returns every link
it finds. Choosing among them is left to `build`. `strength` follows how directly the
evidence ties the two files together, and within one kind how few files share it.
"""
import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Iterator
from datetime import date
from email.utils import getaddresses, parsedate_to_datetime
from itertools import combinations

from ...core.models import Link, Unit
from .library import File

# Something in more files than this describes the library rather than a relation between two files. In a group
# of this size every file can still be linked to all others, because a file may have eight links (build.PER_FILE).
COMMON = 9
QUOTE = 160  # Characters of evidence.

Places = dict[str, tuple[Unit | None, str]]  # For one value: source id → where it is, and the words there.


def _written(file: File) -> Iterator[Unit]:
    """Units whose words are in the file itself. Descriptions are a model's words."""
    return (unit for unit in file.units if unit.origin != "vlm")


def _shared(type_: str, index: dict[str, File], places: Places, reason: str, strength: float) -> Iterator[Link]:
    """A link for every two files that share one value."""
    for a, b in combinations(sorted(places, key=lambda key: index[key].source.path), 2):
        ends = tuple(index[key].end(places[key][1], places[key][0]) for key in (a, b))
        yield Link(type=type_, ends=ends, reason=reason, strength=round(strength, 3))


def _rare(places: Places) -> bool:
    return 2 <= len(places) <= COMMON


def _index(files: Iterable[File]) -> dict[str, File]:
    return {file.source.id: file for file in files}


def _quote(text: str, start: int, end: int) -> str:
    """The words with a little of what is around them, on one line."""
    room = max(0, QUOTE - (end - start)) // 2
    left, right = max(0, start - room), min(len(text), end + room)
    return ("…" if left else "") + " ".join(text[left:right].split()) + ("…" if right < len(text) else "")


# --- one file names another

TITLE_WORDS = 5  # Shorter titles, such as "Annual Report", are also ordinary phrases.


def _plain(text: str) -> str:
    return " ".join(re.findall(r"\w+", text.lower()))


def _title(file: File) -> str | None:
    """The first heading of a document, if it is long enough to be recognised elsewhere."""
    match = re.match(r"#{1,2} (.+)", file.units[0].text)
    title = match[1].strip() if match and file.units[0].origin == "extracted" else ""
    return title if len(_plain(title).split()) >= TITLE_WORDS else None


def mentions(files: list[File]) -> list[Link]:
    """The name or the title of a file in the text of another one."""
    links = []
    written = [(file, unit, unit.text.lower(), f" {_plain(unit.text)} ") for file in files for unit in _written(file)]
    shared_names = Counter(file.name.lower() for file in files)
    for target in files:
        title, name = _title(target), target.name.lower()
        title_words = f" {_plain(title)} " if title else None
        pattern = re.compile(rf"(?<![\w.-]){re.escape(name)}(?!\w)")
        named = "." in name and shared_names[name] == 1
        found: dict[str, Link] = {}
        for file, unit, lower, plain in written:
            if file is target or file.source.id in found:
                continue
            if named and name in lower and (match := pattern.search(lower)):
                found[file.source.id] = _mention(file, unit, unit.text[match.start():match.end()], target, target.name, "name")
            elif title_words and title_words in plain:
                found[file.source.id] = _mention(file, unit, title, target, title, "title")
        links += found.values()
    return links


def _mention(file: File, unit: Unit, evidence: str, target: File, named: str, what: str) -> Link:
    return Link(type="mentions", directed=True, strength=1.0 if what == "name" else 0.95,
                ends=(file.end(evidence[:QUOTE], unit), target.end(named[:QUOTE])),
                reason=f"{file.name} contains the {what} of {target.name}: “{evidence[:QUOTE]}”.")


# --- mail

_REPLY = re.compile(r"^(?:\s*(?:re|fw|fwd|aw|wg|sv|回覆|回复|轉寄|转发)\s*[:：])+\s*", re.IGNORECASE)
_MAIL_TYPE = "message/rfc822"


def conversations(files: list[File]) -> list[Link]:
    """Mail with the same subject between the same people. The later message points to the earlier one."""
    threads = defaultdict(list)
    for file in files:
        fields = dict(re.findall(r"^(From|To|Date|Subject): (.+)$", file.units[0].text.partition("\n\n")[0], re.M))
        try:
            when = parsedate_to_datetime(fields["Date"]).timestamp()
            people = frozenset(address.lower() for _, address in getaddresses([fields["From"], fields["To"]]) if address)
            threads[_REPLY.sub("", fields["Subject"]).strip().lower(), people].append((when, file, fields))
        except (KeyError, ValueError, TypeError):
            continue
    links = []
    for messages in threads.values():
        messages.sort(key=lambda item: (item[0], item[1].source.path))
        for (i, (_, earlier, before)), (j, (_, later, after)) in combinations(enumerate(messages), 2):
            ends = tuple(file.end(f"Subject: {fields['Subject']} | Date: {fields['Date']}")
                         for file, fields in ((later, after), (earlier, before)))
            links.append(Link(type="same_conversation", directed=True, ends=ends, strength=round(0.9 + 0.1 / (j - i), 3),
                              reason=f"{later.name} was sent after {earlier.name} in the same mail conversation: the same "
                                     f"people, and the subject “{before['Subject'][:QUOTE]}”."))
    return links


# --- passages

PASSAGE = 8  # Words in a row. Shorter runs are often set phrases.


def passages(files: list[File]) -> list[Link]:
    """The same words in a row in two files: quotations, copied text, or speech that is also written down."""
    index, seen = _index(files), defaultdict(dict)
    for file in files:
        for unit in _written(file):
            text = unit.text
            if file.source.media_type == _MAIL_TYPE and unit is file.units[0]:
                # The address lines are alike in all mail between the same people.
                text = " " * len(text.partition("\n\n")[0]) + text[len(text.partition("\n\n")[0]):]
            words = [(m[0].lower().replace("’", "'"), m.start(), m.end()) for m in re.finditer(r"\w+(?:['’]\w+)?", text)]
            for i in range(len(words) - PASSAGE + 1):
                run = words[i:i + PASSAGE]
                # Columns of numbers are no sentence.
                if sum(word.replace("'", "").isalpha() for word, _, _ in run) >= PASSAGE - 2:
                    seen[" ".join(word for word, _, _ in run)].setdefault(file.source.id, (unit, run[0][1], run[-1][2]))
    shared = defaultdict(list)
    for places in seen.values():
        if _rare(places):
            for pair in combinations(sorted(places), 2):
                shared[pair].append([places[key] for key in pair])
    links = []
    for pair, runs in sorted(shared.items()):
        ends = []
        # The longest unbroken passage: runs that overlap in both files.
        runs.sort(key=lambda run: [(unit.id, start) for unit, start, _ in run])
        chains = [[runs[0]]]
        for last, run in zip(runs, runs[1:]):
            joined = all(run[side][0] is last[side][0] and last[side][1] < run[side][1] < last[side][2] for side in (0, 1))
            chains[-1].append(run) if joined else chains.append([run])
        longest = max(chains, key=len)
        for side, key in enumerate(pair):
            unit = longest[0][side][0]
            words = " ".join(unit.text[longest[0][side][1]:longest[-1][side][2]].split())
            ends.append(index[key].end(words if len(words) <= 2 * QUOTE else words[:2 * QUOTE] + "…", unit))
        length = len(longest) + PASSAGE - 1
        links.append(Link(type="same_passage", ends=tuple(ends), strength=round(min(0.9, 0.7 + 0.01 * length), 3),
                          reason=f"Both files contain the same {length} words in a row: “{ends[0].evidence[:QUOTE]}”."))
    return links


# --- identifiers

_MAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_CODE = re.compile(r"\b(?=[A-Z0-9]*[A-Z])(?=(?:[A-Z]*\d){5})[A-Z0-9]{7,20}\b")
_PHONE = re.compile(r"(?<![\w.:/-])(?P<plus>\+\s?)?\d(?:[ ()-]{0,2}\d){7,14}(?![\w:/]|[.-]\d)")
_ADDRESS = re.compile(r"(?<![\w.,/-])\d{1,4}[A-Z]?,? (?:[A-Z][\w']+ ){1,3}[A-Z][\w']+")


def _identifiers(text: str) -> Iterator[tuple[str, re.Match]]:
    for match in _MAIL.finditer(text):
        yield match[0].lower(), match
    for match in _CODE.finditer(text):
        yield match[0], match
    for match in _PHONE.finditer(text):
        groups = re.findall(r"\d+", match[0])
        # Without a plus sign, only a few long groups look like a telephone number. Columns of a table do not.
        if match["plus"] or len(groups) <= 3 and min(map(len, groups)) >= 3 and len(set(match[0])) > 4 \
                and not any(re.fullmatch(r"(?:19|20)\d\d", group) for group in groups):
            # The last eight digits are the same with and without a country code.
            yield "".join(groups)[-8:], match
    for match in _ADDRESS.finditer(text):
        if not re.search(_MONTH, match[0], re.IGNORECASE):
            yield match[0].lower().replace(",", ""), match


def identifiers(files: list[File]) -> list[Link]:
    """The same mail address, telephone number, street address, or code of letters and digits."""
    index, seen = _index(files), defaultdict(dict)
    for file in files:
        for unit in file.units:
            for value, match in _identifiers(unit.text):
                seen[value].setdefault(file.source.id, (unit, " ".join(match[0].split())))
    pairs = defaultdict(list)
    for value, places in sorted(seen.items()):
        if _rare(places):
            for pair in combinations(sorted(places), 2):
                pairs[pair].append((len(places), value, places))
    links = []
    for pair, shared in sorted(pairs.items()):
        shared.sort(key=lambda item: item[:2])
        places = shared[0][2]
        ends = tuple(index[key].end(places[key][1], places[key][0]) for key in pair)
        values = ", ".join(item[2][pair[0]][1] for item in shared[:3])
        links.append(Link(type="same_identifier", ends=ends, reason=f"Both files contain {values}.",
                          strength=round(min(0.9, 0.45 + 0.05 * len(shared) + 0.45 / shared[0][0]), 3)))
    return links


# --- names

_WORD = r"(?:[A-Z][a-zà-ÿ]*(?:[A-Z][a-zà-ÿ]+)*(?:-[A-Z]?[a-zà-ÿ]+)*|[A-Z]{2,})"
_JOIN = r"(?:(?:'s|’s)?(?: | (?:of|de|di|du|da|la|van|von|the|and|&) ))"
_NAME = re.compile(rf"(?<![\w&]){_WORD}(?:{_JOIN}{_WORD})+(?!\w)")
_SINGLE = re.compile(rf"(?<![\w&]){_WORD}(?![\w-])")
_SMALL = {"of", "de", "di", "du", "da", "la", "van", "von", "the", "and", "s"}
PROMINENT = 0.01  # Share of a file's units. In a short file one is enough; a 1,000-page book needs more than a remark.
FEW = 3  # Files that may share a name that is the subject of none of them.


def _key(name: str) -> tuple[str, ...]:
    """The words of a name in a fixed order, so that “Ada Lovelace” equals “LOVELACE Ada”."""
    return tuple(sorted({word.lower() for word in re.findall(r"\w+", re.sub(r"['’]s\b", "", name))} - _SMALL))


def _parts(label: str) -> Iterator[str]:
    """Every run of two or more words of the names in a file name."""
    for match in _NAME.finditer(label):
        words = match[0].split()
        yield from (" ".join(words[i:j]) for i in range(len(words)) for j in range(i + 2, len(words) + 1))


def names(files: list[File]) -> list[Link]:
    """Names of people, places and things that few files contain and that matter in both.

    A name is the subject of a file when it is in the file's name or properties, or in the text and
    in the name of the folder. One name that is the subject of neither file can be a coincidence,
    so two different ones are needed then. A single word has to be the subject of both files,
    because any sentence starts with a capital letter.
    """
    index = _index(files)
    words_in = [set(re.findall(r"\b\w+(?:['’]s\b)?", unit.text)) for file in files for unit in file.units]
    owners = {word[:-2].lower() for words in words_in for word in words if word[-2:] in ("'s", "’s")}
    words_in = [{re.sub(r"['’]s$", "", word) for word in words} for words in words_in]
    lower = Counter(word for words in words_in for word in words if word.islower())
    upper = Counter(word.lower() for words in words_in for word in words if word[0].isupper())

    def special(word: str) -> bool:
        """Hardly ever in small letters: one unit in ten allows for slips. A name needs such a word: “Date of Birth” has none."""
        return len(word) > 1 and word not in _SMALL and lower[word] <= 0.1 * upper[word]

    # Two or more words in capitals that stand in the names of two files are a name, even if they are ordinary words.
    labels_with = defaultdict(lambda: defaultdict(list))
    for file in files:
        for part in _parts(re.sub(r"[_-]", " ", file.stem)):
            labels_with[_key(part)][file.source.id].append(part)
    titled = {key: where for key, where in labels_with.items() if len(key) > 1 and len(where) > 1}

    places: dict[tuple[str, ...], dict[str, tuple]] = defaultdict(dict)
    counts: dict[tuple[str, ...], dict[str, set]] = defaultdict(lambda: defaultdict(set))
    shown: dict[tuple[str, ...], Counter] = defaultdict(Counter)
    subjects: dict[tuple[str, ...], set[str]] = defaultdict(set)

    def add(file: File, name: str, unit: Unit | None, evidence: str, subject: bool = False) -> None:
        key = _key(name)
        if key not in titled and not any(map(special, key)) or len(key) == 1 and len(key[0]) < 4:
            return
        places[key].setdefault(file.source.id, (unit, evidence))
        shown[key][name.strip()] += 1
        if unit:
            counts[key][file.source.id].add(unit.id)
        if subject:
            subjects[key].add(file.source.id)

    for file in files:
        label = re.sub(r"[_-]", " ", file.stem)
        folder = {_key(match[0]) for match in _NAME.finditer(re.sub(r"[_-]", " ", file.source.path.rpartition("/")[0]))}
        for pattern in (_NAME, _SINGLE):
            for match in pattern.finditer(label):
                add(file, match[0], None, file.name, subject=True)
        for where in titled.values():
            for part in where.get(file.source.id, ()):
                add(file, part, None, file.name, subject=True)
        for word in re.findall(r"(?<!\w)[a-z]{5,}(?!\w)", label):
            # A name in small letters, without the apostrophe that file names often lack.
            if word.endswith("s") and word[:-1] in owners and special(word[:-1]):
                add(file, word[:-1].capitalize(), None, file.name, subject=True)
        for name, value in file.properties.items():
            for match in _NAME.finditer(value):
                add(file, match[0], None, f"file property {name}: {value[:QUOTE]}", subject=True)
        for unit in file.units:
            text = re.sub(r"^#+ ", "", unit.text, flags=re.M)
            for match in _NAME.finditer(text):
                add(file, match[0], unit, _quote(text, *match.span()), subject=_key(match[0]) in folder)

    pairs = defaultdict(list)
    for key, where in sorted(places.items()):
        about = subjects[key]
        where = {source_id: place for source_id, place in where.items()
                 if source_id in about or len(counts[key][source_id]) >= PROMINENT * len(index[source_id].units)}
        if not _rare(where):
            continue
        for pair in combinations(sorted(where), 2):
            subject = len(about & set(pair))
            if subject == 2 or subject and len(key) > 1 or len(key) > 1 and len(where) <= FEW:
                score = 0.35 + 0.1 * subject + 0.3 / len(where)
                pairs[pair].append((-score, key, where))
    links = []
    for pair, shared in sorted(pairs.items()):
        # The longest form of a name stands for its parts.
        shared = [item for item in shared if not any(set(item[1]) < set(other[1]) for other in shared)]
        shared.sort(key=lambda item: item[:2])
        score, best, where = shared[0]
        if len(shared) == 1 and not subjects[best] & set(pair):
            continue
        ends = tuple(index[source_id].end(where[source_id][1], where[source_id][0]) for source_id in pair)
        labels = [re.sub(r"^The ", "", shown[key].most_common(1)[0][0]) for _, key, _ in shared[:3]]
        links.append(Link(type="same_name", ends=ends, strength=round(min(0.8, 0.02 * (len(shared) - 1) - score), 3),
                          reason=f"Both files name {', '.join(labels)}. {len(where)} files of the library do."))
    return links


# --- series


def series(files: list[File]) -> list[Link]:
    """Files in one folder whose names differ only in a number of one or two digits.

    People number a set like that. Cameras and websites use longer numbers, for pictures without any relation.
    """
    groups = defaultdict(dict)
    for file in files:
        match = re.fullmatch(r"(.*[^\W\d])[\s_-]*(\d{1,2})|([^\d]*[^\W\d])[\s_-]*(\d{1,2})[\s_-].*", file.stem)
        if match:
            base = (match[1] or match[3]).strip(" _-")
            groups[file.source.path.rpartition("/")[0], base][file.source.id] = (None, file.name)
    index, links = _index(files), []
    for (_, base), places in sorted(groups.items()):
        if _rare(places):
            links += _shared("same_series", index, places, f"The files are numbered parts of one set named “{base}” "
                             "in the same folder.", 0.4)
    return links


# --- days

_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november",
           "december"]
_MONTH = r"\b(?:" + "|".join(f"{month[:3]}(?:{month[3:]})?" if month[3:] else month for month in _MONTHS) + r")\b"
_DATES = [re.compile(r"(?<![\d-])(?P<y>(?:19|20)\d\d)[-/:.](?P<m>\d\d?)[-/:.](?P<d>\d\d?)(?!\d)"),
          re.compile(rf"(?<!\d)(?P<d>\d\d?)(?:st|nd|rd|th)?\s+(?P<m>{_MONTH})\.?,?\s+(?P<y>(?:19|20)\d\d)(?!\d)", re.I),
          re.compile(rf"(?P<m>{_MONTH})\.?\s+(?P<d>\d\d?)(?:st|nd|rd|th)?,?\s+(?P<y>(?:19|20)\d\d)(?!\d)", re.I),
          re.compile(r"(?P<y>(?:19|20)\d\d)\s*年\s*(?P<m>\d\d?)\s*月\s*(?P<d>\d\d?)\s*日")]
# When an entry was written down (RFC 5545), which says nothing about the event.
_BOOKKEEPING = re.compile(r"^(?:DTSTAMP|CREATED|LAST-MODIFIED)\b.*$", re.M)
FEW_DAYS = 3  # A file with more different dates, such as a diary or a report, is about none of them in particular.
TAKEN, CHANGED = "DateTimeOriginal", "DateTime"  # When a picture was taken, and when its file was last written.


def _dates(text: str) -> Iterator[tuple[date, re.Match]]:
    """Complete dates that can be read in one way only. 05/06/2024 cannot."""
    for pattern in _DATES:
        for match in pattern.finditer(text):
            month = match["m"] if match["m"].isdigit() else next(
                i for i, name in enumerate(_MONTHS, 1) if name.startswith(match["m"][:3].lower()))
            try:
                yield date(int(match["y"]), int(month), int(match["d"])), match
            except ValueError:
                continue


def days(files: list[File]) -> list[Link]:
    """The same complete date, in the text or as the time a picture was taken.

    At least one of the files has to be about that day. The time a file was last written may be that of an
    edit, so it is only compared among pictures, where it is usually the time of the camera.
    """
    index = _index(files)
    told, changed, about = defaultdict(dict), defaultdict(dict), set()
    for file in files:
        for name, seen in ((TAKEN, told), (CHANGED, changed)):
            for day, _ in _dates(file.properties.get(name, "")):
                seen[day].setdefault(file.source.id, (None, f"file property {name}: {file.properties[name]}"))
                about.add((file.source.id, day))
        found = {}
        for unit in file.units:
            text = _BOOKKEEPING.sub(lambda match: " " * len(match[0]), unit.text)
            for day, match in _dates(text):
                found.setdefault(day, (unit, _quote(text, *match.span())))
        for day, place in found.items():
            told[day].setdefault(file.source.id, place)
            if len(found) <= FEW_DAYS:
                about.add((file.source.id, day))
    links = []
    for seen, what in ((told, "Both files carry the date {day}."),
                       (changed, "The time stored in both pictures is on {day}.")):
        for day, places in sorted(seen.items()):
            if _rare(places):
                reason = f"{what.format(day=day.isoformat())} {len(places)} files of the library do."
                links += [link for link in _shared("same_day", index, places, reason, 0.4 + 0.2 / len(places))
                          if any((end.source_id, day) in about for end in link.ends)]
    return links
