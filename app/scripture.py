"""Scripture reference detection.

Sermons reference scripture in two very different ways:

  written   "Romans 8:28"   "1 Corinthians 13:4-7"   "Psalm 23"
  spoken    "Romans chapter eight verse twenty eight"  "John three sixteen"
            "turn with me to Ephesians two"

Spoken references are the hard part: number words, ordinals ("first Corinthians"),
and the constant risk of false positives in ordinary preaching language
("no one", "mark 2 things", "the first time"). Detection is therefore two-stage:

1. Normalise a *copy* of the text into a canonical matching form
   ("first corinthians thirteen four" -> "1 corinthians 13 4").
2. Match strict reference patterns against it and validate chapter counts.

The original text is never modified, so transcripts stay readable.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, asdict
from pathlib import Path

# (canonical name, chapter count, comma-separated aliases)
_RAW_BOOKS: list[tuple[str, int, str]] = [
    ("Genesis", 50, "genesis,gen"),
    ("Exodus", 40, "exodus,exod,exo,ex"),
    ("Leviticus", 27, "leviticus,lev"),
    ("Numbers", 36, "numbers,num"),
    ("Deuteronomy", 34, "deuteronomy,deut,deu"),
    ("Joshua", 24, "joshua,josh"),
    ("Judges", 21, "judges,judg,jdg"),
    ("Ruth", 4, "ruth"),
    ("1 Samuel", 31, "1 samuel,1 sam,1samuel,1sa"),
    ("2 Samuel", 24, "2 samuel,2 sam,2samuel,2sa"),
    ("1 Kings", 22, "1 kings,1 kgs,1kings"),
    ("2 Kings", 25, "2 kings,2 kgs,2kings"),
    ("1 Chronicles", 29, "1 chronicles,1 chron,1 chr,1chronicles"),
    ("2 Chronicles", 36, "2 chronicles,2 chron,2 chr,2chronicles"),
    ("Ezra", 10, "ezra,ezr"),
    ("Nehemiah", 13, "nehemiah,neh"),
    ("Esther", 10, "esther,esth"),
    ("Job", 42, "job"),
    ("Psalms", 150, "psalms,psalm,ps"),
    ("Proverbs", 31, "proverbs,prov,pro"),
    ("Ecclesiastes", 12, "ecclesiastes,eccl,ecc"),
    ("Song of Solomon", 8, "song of solomon,song of songs,song of sol,canticles"),
    ("Isaiah", 66, "isaiah,isa"),
    ("Jeremiah", 52, "jeremiah,jer"),
    ("Lamentations", 5, "lamentations,lam"),
    ("Ezekiel", 48, "ezekiel,ezek,ezk"),
    ("Daniel", 12, "daniel,dan"),
    ("Hosea", 14, "hosea,hos"),
    ("Joel", 3, "joel"),
    ("Amos", 9, "amos"),
    ("Obadiah", 1, "obadiah,obad"),
    ("Jonah", 4, "jonah"),
    ("Micah", 7, "micah,mic"),
    ("Nahum", 3, "nahum,nah"),
    ("Habakkuk", 3, "habakkuk,hab"),
    ("Zephaniah", 3, "zephaniah,zeph,zep"),
    ("Haggai", 2, "haggai,hag"),
    ("Zechariah", 14, "zechariah,zech,zec"),
    ("Malachi", 4, "malachi,mal"),
    ("Matthew", 28, "matthew,matt,mt"),
    ("Mark", 16, "mark,mk"),
    ("Luke", 24, "luke,lk"),
    ("John", 21, "john,jn,jhn"),
    ("Acts", 28, "acts"),
    ("Romans", 16, "romans,rom"),
    ("1 Corinthians", 16, "1 corinthians,1 cor,1cor,1corinthians"),
    ("2 Corinthians", 13, "2 corinthians,2 cor,2cor,2corinthians"),
    ("Galatians", 6, "galatians,gal"),
    ("Ephesians", 6, "ephesians,eph"),
    ("Philippians", 4, "philippians,phil,php"),
    ("Colossians", 4, "colossians,col"),
    ("1 Thessalonians", 5, "1 thessalonians,1 thess,1 thes,1thessalonians"),
    ("2 Thessalonians", 3, "2 thessalonians,2 thess,2 thes,2thessalonians"),
    ("1 Timothy", 6, "1 timothy,1 tim,1timothy"),
    ("2 Timothy", 4, "2 timothy,2 tim,2timothy"),
    ("Titus", 3, "titus,tit"),
    ("Philemon", 1, "philemon,philem,phm"),
    ("Hebrews", 13, "hebrews,heb"),
    ("James", 5, "james,jas"),
    ("1 Peter", 5, "1 peter,1 pet,1peter"),
    ("2 Peter", 3, "2 peter,2 pet,2peter"),
    ("1 John", 5, "1 john,1 jn,1john"),
    ("2 John", 1, "2 john,2 jn,2john"),
    ("3 John", 1, "3 john,3 jn,3john"),
    ("Jude", 1, "jude"),
    ("Revelation", 22, "revelation,revelations,rev"),
]

_BOOK_CHAPTERS: dict[str, int] = {name: ch for name, ch, _ in _RAW_BOOKS}

# Exact verse count per chapter (KJV), generated once from a public KJV dataset.
# Falls back to the coarse maxima below if the file is missing.
try:
    with open(Path(__file__).with_name("bible_counts.json"), encoding="utf-8") as _fh:
        _VERSE_COUNTS: dict[str, list[int]] = json.load(_fh)
except (OSError, ValueError):
    _VERSE_COUNTS = {}

# Coarse fallback: largest verse number anywhere in each book.
_MAX_VERSE = {
    "Genesis": 31, "Exodus": 25, "Leviticus": 34, "Numbers": 89, "Deuteronomy": 34,
    "Joshua": 63, "Judges": 57, "Ruth": 22, "1 Samuel": 42, "2 Samuel": 51,
    "1 Kings": 66, "2 Kings": 37, "1 Chronicles": 81, "2 Chronicles": 36, "Ezra": 70,
    "Nehemiah": 73, "Esther": 17, "Job": 26, "Psalms": 176, "Proverbs": 27,
    "Ecclesiastes": 17, "Song of Solomon": 14, "Isaiah": 38, "Jeremiah": 34,
    "Lamentations": 22, "Ezekiel": 26, "Daniel": 30, "Hosea": 14, "Joel": 32,
    "Amos": 15, "Obadiah": 21, "Jonah": 11, "Micah": 16, "Nahum": 19, "Habakkuk": 19,
    "Zephaniah": 20, "Haggai": 23, "Zechariah": 21, "Malachi": 18, "Matthew": 75,
    "Mark": 72, "Luke": 80, "John": 57, "Acts": 44, "Romans": 39, "1 Corinthians": 58,
    "2 Corinthians": 18, "Galatians": 29, "Ephesians": 24, "Philippians": 30,
    "Colossians": 29, "1 Thessalonians": 28, "2 Thessalonians": 17, "1 Timothy": 25,
    "2 Timothy": 22, "Titus": 15, "Philemon": 25, "Hebrews": 40, "James": 27,
    "1 Peter": 25, "2 Peter": 22, "1 John": 10, "2 John": 13, "3 John": 14,
    "Jude": 25, "Revelation": 20,
}
_ALIAS_TO_BOOK: dict[str, str] = {}
for _name, _chapters, _aliases in _RAW_BOOKS:
    for _alias in (a.strip() for a in _aliases.split(",")):
        _ALIAS_TO_BOOK[_alias] = _name

_ALIASES = sorted(_ALIAS_TO_BOOK, key=len, reverse=True)
_BOOK_ALT = "|".join(re.escape(a) for a in _ALIASES)
_SINGLE_ALT = "|".join(
    re.escape(a) for a in _ALIASES if _BOOK_CHAPTERS[_ALIAS_TO_BOOK[a]] == 1)

ORDINAL_WORDS = {"first": "1", "second": "2", "third": "3",
                 "1st": "1", "2nd": "2", "3rd": "3"}

_ONES = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
         "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11,
         "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15,
         "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19}
_TENS = {"twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
         "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90}

# Cues that turn a bare "Book N" (no verse given) into a real reference.
STRONG_CUES = ("chapter", "book of", "turn to", "turn with me to", "open to",
               "open your bibles to", "read from", "reading from", "text is",
               "passage is", "we find in", "look at", "let's look at")
WEAK_CUES = (" in ", " to ", " from ")
# Words that follow a reference in ordinary preaching ("Isaiah 53 tells us").
AFTER_CUES = (" says", " said", " tells", " told", " reads", " we read", " verse",
              " verses", " chapter", " reminds", " describes", " declares", " promises")
WEAK_CUE_BOOKS = {"Romans", "Galatians", "Ephesians", "Philippians", "Colossians",
                  "Hebrews", "Isaiah", "Jeremiah", "Revelation", "Genesis", "Exodus",
                  "Proverbs", "Matthew", "Luke", "Psalms", "Lamentations", "Zechariah",
                  "Daniel", "Hosea", "Micah", "Habakkuk", "Nehemiah", "Ezra", "Ruth"}

_RANGE = r"(?:\s*(?:-|–|—|to|through|thru|and)\s*(?P<v2>\d{1,3}))?"
_COLON_RE = re.compile(
    rf"\b(?P<book>{_BOOK_ALT})\s*(?:chapter\s+)?(?P<ch>\d{{1,3}})\s*[:.]\s*(?P<v1>\d{{1,3}}){_RANGE}\b")
_SPOKEN_RE = re.compile(
    rf"\b(?P<book>{_BOOK_ALT})\s+(?:chapter\s+)?(?P<ch>\d{{1,3}})\s+"
    rf"(?:verses?\s+)?(?P<v1>\d{{1,3}}){_RANGE}\b")
_SINGLE_RE = re.compile(
    rf"\b(?P<book>{_SINGLE_ALT})\s+(?:verse\s+)?(?P<v1>\d{{1,3}}){_RANGE}\b")
_CHAPTER_RE = re.compile(rf"\b(?P<book>{_BOOK_ALT})\s+chapters?\s+(?P<ch>\d{{1,3}})\b")
_BARE_CHAPTER_RE = re.compile(rf"\b(?P<book>{_BOOK_ALT})\s+(?P<ch>\d{{1,3}})\b")


@dataclass(frozen=True)
class Reference:
    reference: str
    book: str
    chapter: int
    verse_start: int | None
    verse_end: int | None
    kind: str  # "verses" | "chapter"

    def as_dict(self) -> dict:
        return asdict(self)


def _compound_tail(tokens: list[str], j: int, val: int) -> tuple[int, int]:
    """Consume "and twenty three" style continuations after a hundreds value."""
    if j < len(tokens) and tokens[j] == "and":
        j += 1
    if j < len(tokens) and tokens[j] in _TENS:
        val, j = val + _TENS[tokens[j]], j + 1
    if j < len(tokens) and tokens[j] in _ONES:
        val, j = val + _ONES[tokens[j]], j + 1
    return val, j


def _number_at(tokens: list[str], i: int) -> tuple[int | None, int]:
    """Parse one spoken number starting at `tokens[i]` ("twenty three" -> 23).

    Independent numbers stay separate: "three sixteen" is 3 then 16, never 19.
    """
    tok = tokens[i]
    # "one oh five" -> 105, "three oh four" -> 304
    if (tok in _ONES and i + 2 < len(tokens) and tokens[i + 1] in ("oh", "o")
            and tokens[i + 2] in _ONES):
        return _ONES[tok] * 100 + _ONES[tokens[i + 2]], i + 3
    if tok == "hundred":
        return _compound_tail(tokens, i + 1, 100)
    if tok in ("a", "one") and i + 1 < len(tokens) and tokens[i + 1] == "hundred":
        return _compound_tail(tokens, i + 2, 100)
    if tok in _ONES:
        if i + 1 < len(tokens) and tokens[i + 1] == "hundred":
            return _compound_tail(tokens, i + 2, _ONES[tok] * 100)
        return _ONES[tok], i + 1
    if tok in _TENS:
        if i + 1 < len(tokens) and tokens[i + 1] in _ONES:
            return _TENS[tok] + _ONES[tokens[i + 1]], i + 2
        return _TENS[tok], i + 1
    return None, i


def _words_to_numbers(text: str) -> str:
    tokens = re.findall(r"[a-z0-9]+|[:.\-–—]", text)
    out: list[str] = []
    i = 0
    while i < len(tokens):
        value, nxt = _number_at(tokens, i)
        if value is not None:
            out.append(str(value))
            i = nxt
            continue
        out.append(tokens[i])
        i += 1
    return " ".join(out)


def normalize(text: str) -> str:
    """Canonical form used only for matching; never shown to users."""
    text = text.lower()
    text = re.sub(r"\b(?:the\s+)?(?:gospel|book|epistle|letter)\s+of\s+", " ", text)
    for word, digit in ORDINAL_WORDS.items():
        text = re.sub(rf"\b{word}\b", digit, text)
    text = _words_to_numbers(text)
    return re.sub(r"\s+", " ", text).strip()


def _fmt(book: str, chapter: int, v1: int | None, v2: int | None, kind: str) -> str:
    if kind == "chapter" or v1 is None:
        return f"{book} {chapter}"
    if v2 and v2 != v1:
        return f"{book} {chapter}:{v1}-{v2}"
    return f"{book} {chapter}:{v1}"


def _has_cue(norm: str, start: int, end: int, book: str) -> bool:
    """A bare "Book N" is only trusted with a scripture cue nearby.

    "turn to Isaiah 53" / "Isaiah 53 tells us" -> yes
    "Mark 2 events happened" / "we discussed Isaiah 53" -> no
    """
    before = " " + norm[max(0, start - 45):start] + " "
    after = " " + norm[end:end + 25] + " "
    if any(cue in before for cue in STRONG_CUES):
        return True
    if any(cue in after for cue in AFTER_CUES):
        return True
    if book in WEAK_CUE_BOOKS:  # never ordinary speech for these books
        return start == 0 or any(cue in before for cue in WEAK_CUES)
    return False


def _accept(book: str, chapter: int, v1: int | None, v2: int | None,
            kind: str) -> Reference | None:
    counts = _VERSE_COUNTS.get(book)
    if counts:
        if not 1 <= chapter <= len(counts):
            return None
        max_verse = counts[chapter - 1]
    else:
        if not 1 <= chapter <= _BOOK_CHAPTERS.get(book, 0):
            return None
        max_verse = _MAX_VERSE.get(book, 40)
    if kind == "verses":
        if v1 is None or not 1 <= v1 <= max_verse:
            return None
        if v2 is not None and not v1 <= v2 <= max_verse:
            return None
    return Reference(_fmt(book, chapter, v1, v2, kind), book, chapter,
                     None if kind == "chapter" else v1,
                     None if kind == "chapter" else v2, kind)


def detect(text: str, chapter_only: bool = True) -> list[Reference]:
    """Return scripture references in `text`, in order, de-duplicated."""
    norm = normalize(text)
    found: list[tuple[int, int, Reference]] = []
    rejected: list[tuple[int, int]] = []

    for pattern in (_COLON_RE, _SPOKEN_RE, _SINGLE_RE):
        for m in pattern.finditer(norm):
            book = _ALIAS_TO_BOOK[m.group("book")]
            ch = int(m.group("ch")) if "ch" in pattern.groupindex else 1
            v1 = int(m.group("v1"))
            v2 = int(m.group("v2")) if m.group("v2") else None
            if _BOOK_CHAPTERS[book] == 1 and ch > 1:  # "Jude 3" = chapter 1, verse 3
                ch, v1 = 1, ch
            ref = _accept(book, ch, v1, v2, "verses")
            if ref:
                found.append((m.start(), m.end(), ref))
            elif "ch" in pattern.groupindex:
                # "Romans 8:99" must not degrade into a whole-chapter reference.
                rejected.append((m.start(), m.end()))

    if chapter_only:
        for m in _CHAPTER_RE.finditer(norm):  # "Romans chapter 8" - explicit
            ref = _accept(_ALIAS_TO_BOOK[m.group("book")], int(m.group("ch")), None, None, "chapter")
            if ref:
                found.append((m.start(), m.end(), ref))
        for m in _BARE_CHAPTER_RE.finditer(norm):  # "turn to Romans 8" - needs a cue
            book = _ALIAS_TO_BOOK[m.group("book")]
            if any(m.start() < e and m.end() > s for s, e in rejected):
                continue
            ref = _accept(book, int(m.group("ch")), None, None, "chapter")
            if ref and (book == "Psalms" or _has_cue(norm, m.start(), m.end(), book)):
                found.append((m.start(), m.end(), ref))

    # Prefer earlier, longer matches; drop overlaps ("Romans 8:28" also matches "Romans 8").
    found.sort(key=lambda f: (f[0], -(f[1] - f[0])))
    accepted: list[tuple[int, int, Reference]] = []
    for start, end, ref in found:
        if all(end <= a[0] or start >= a[1] for a in accepted):
            accepted.append((start, end, ref))

    seen: set[str] = set()
    result: list[Reference] = []
    for _, _, ref in sorted(accepted, key=lambda a: a[0]):
        if ref.reference not in seen:
            seen.add(ref.reference)
            result.append(ref)
    return result
