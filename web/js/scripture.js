/**
 * Scripture reference detection, browser and Node, no dependencies.
 *
 * Preachers reference scripture in very different ways:
 *
 *   written   "Romans 8:28"   "1 Corinthians 13:4-7"   "Psalm 23"
 *   spoken    "Romans chapter eight verse twenty eight"   "John three sixteen"
 *             "turn with me to Ephesians two"
 *
 * Two stages: normalise a *copy* of the text into a matching form, then match
 * strict patterns against it and validate every candidate against the real KJV
 * chapter/verse counts. The original text is never modified.
 */

// [canonical name, chapter count, aliases]
const BOOKS = [
  ["Genesis", 50, "genesis,gen"],
  ["Exodus", 40, "exodus,exod,exo,ex"],
  ["Leviticus", 27, "leviticus,lev"],
  ["Numbers", 36, "numbers,num"],
  ["Deuteronomy", 34, "deuteronomy,deut,deu"],
  ["Joshua", 24, "joshua,josh"],
  ["Judges", 21, "judges,judg,jdg"],
  ["Ruth", 4, "ruth"],
  ["1 Samuel", 31, "1 samuel,1 sam,1samuel,1sa"],
  ["2 Samuel", 24, "2 samuel,2 sam,2samuel,2sa"],
  ["1 Kings", 22, "1 kings,1 kgs,1kings"],
  ["2 Kings", 25, "2 kings,2 kgs,2kings"],
  ["1 Chronicles", 29, "1 chronicles,1 chron,1 chr,1chronicles"],
  ["2 Chronicles", 36, "2 chronicles,2 chron,2 chr,2chronicles"],
  ["Ezra", 10, "ezra,ezr"],
  ["Nehemiah", 13, "nehemiah,neh"],
  ["Esther", 10, "esther,esth"],
  ["Job", 42, "job"],
  ["Psalms", 150, "psalms,psalm,ps"],
  ["Proverbs", 31, "proverbs,prov,pro"],
  ["Ecclesiastes", 12, "ecclesiastes,eccl,ecc"],
  ["Song of Solomon", 8, "song of solomon,song of songs,song of sol,song of song,canticles"],
  ["Isaiah", 66, "isaiah,isa"],
  ["Jeremiah", 52, "jeremiah,jer"],
  ["Lamentations", 5, "lamentations,lam"],
  ["Ezekiel", 48, "ezekiel,ezek,ezk"],
  ["Daniel", 12, "daniel,dan"],
  ["Hosea", 14, "hosea,hos"],
  ["Joel", 3, "joel"],
  ["Amos", 9, "amos"],
  ["Obadiah", 1, "obadiah,obad"],
  ["Jonah", 4, "jonah"],
  ["Micah", 7, "micah,mic"],
  ["Nahum", 3, "nahum,nah"],
  ["Habakkuk", 3, "habakkuk,hab"],
  ["Zephaniah", 3, "zephaniah,zeph,zep"],
  ["Haggai", 2, "haggai,hag"],
  ["Zechariah", 14, "zechariah,zech,zec"],
  ["Malachi", 4, "malachi,mal"],
  ["Matthew", 28, "matthew,matt,mt"],
  ["Mark", 16, "mark,mk"],
  ["Luke", 24, "luke,lk"],
  ["John", 21, "john,jn,jhn"],
  ["Acts", 28, "acts"],
  ["Romans", 16, "romans,rom"],
  ["1 Corinthians", 16, "1 corinthians,1 cor,1cor,1corinthians"],
  ["2 Corinthians", 13, "2 corinthians,2 cor,2cor,2corinthians"],
  ["Galatians", 6, "galatians,gal"],
  ["Ephesians", 6, "ephesians,eph"],
  ["Philippians", 4, "philippians,phil,php"],
  ["Colossians", 4, "colossians,col"],
  ["1 Thessalonians", 5, "1 thessalonians,1 thess,1 thes,1thessalonians"],
  ["2 Thessalonians", 3, "2 thessalonians,2 thess,2 thes,2thessalonians"],
  ["1 Timothy", 6, "1 timothy,1 tim,1timothy"],
  ["2 Timothy", 4, "2 timothy,2 tim,2timothy"],
  ["Titus", 3, "titus,tit"],
  ["Philemon", 1, "philemon,philem,phm"],
  ["Hebrews", 13, "hebrews,heb"],
  ["James", 5, "james,jas"],
  ["1 Peter", 5, "1 peter,1 pet,1peter"],
  ["2 Peter", 3, "2 peter,2 pet,2peter"],
  ["1 John", 5, "1 john,1 jn,1john"],
  ["2 John", 1, "2 john,2 jn,2john"],
  ["3 John", 1, "3 john,3 jn,3john"],
  ["Jude", 1, "jude"],
  ["Revelation", 22, "revelation,revelations,rev"],
];

const CHAPTERS = new Map(BOOKS.map(([name, chapters]) => [name, chapters]));
const ALIAS = new Map();
for (const [name, , aliases] of BOOKS) {
  for (const alias of aliases.split(",")) ALIAS.set(alias.trim(), name);
}
const ALIASES = [...ALIAS.keys()].sort((a, b) => b.length - a.length);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BOOK_ALT = ALIASES.map(esc).join("|");
const SINGLE_ALT = ALIASES.filter((a) => CHAPTERS.get(ALIAS.get(a)) === 1).map(esc).join("|");

const ORDINALS = { first: "1", second: "2", third: "3", "1st": "1", "2nd": "2", "3rd": "3" };
const ONES = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90 };

// A bare "Book N" is only a reference when scripture language surrounds it.
const STRONG_CUES = ["chapter", "book of", "turn to", "turn with me to", "open to",
  "open your bibles to", "read from", "reading from", "text is", "passage is",
  "we find in", "look at", "let's look at", "lets look at"];
const WEAK_CUES = [" in ", " to ", " from "];
const AFTER_CUES = [" says", " said", " tells", " told", " reads", " we read", " verse",
  " verses", " chapter", " reminds", " describes", " declares", " promises"];
const WEAK_CUE_BOOKS = new Set(["Romans", "Galatians", "Ephesians", "Philippians",
  "Colossians", "Hebrews", "Isaiah", "Jeremiah", "Revelation", "Genesis", "Exodus",
  "Proverbs", "Matthew", "Luke", "Psalms", "Lamentations", "Zechariah", "Daniel",
  "Hosea", "Micah", "Habakkuk", "Nehemiah", "Ezra", "Ruth"]);

const RANGE = String.raw`(?:\s*(?:-|–|—|to|through|thru|and)\s*(?<v2>\d{1,3}))?`;
const COLON_RE = new RegExp(
  String.raw`\b(?<book>${BOOK_ALT})\s*(?:chapter\s+)?(?<ch>\d{1,3})\s*[:.]\s*(?<v1>\d{1,3})${RANGE}\b`, "g");
const SPOKEN_RE = new RegExp(
  String.raw`\b(?<book>${BOOK_ALT})\s+(?:chapter\s+)?(?<ch>\d{1,3})\s+(?:verses?\s+)?(?<v1>\d{1,3})${RANGE}\b`, "g");
const SINGLE_RE = new RegExp(
  String.raw`\b(?<book>${SINGLE_ALT})\s+(?:verse\s+)?(?<v1>\d{1,3})${RANGE}\b`, "g");
const CHAPTER_RE = new RegExp(String.raw`\b(?<book>${BOOK_ALT})\s+chapters?\s+(?<ch>\d{1,3})\b`, "g");
const BARE_CHAPTER_RE = new RegExp(String.raw`\b(?<book>${BOOK_ALT})\s+(?<ch>\d{1,3})\b`, "g");

/** Verse counts per chapter, filled from the bundled KJV (`setVerseCounts`). */
let VERSE_COUNTS = null;

/**
 * Teach the detector the exact verse count of every chapter, so "Jude 99" and
 * "Genesis 51:1" can never be produced. Call once with `{book: [counts...]}`.
 */
export function setVerseCounts(counts) {
  VERSE_COUNTS = counts;
}

function compoundTail(tokens, j, value) {
  if (tokens[j] === "and") j += 1;
  if (TENS[tokens[j]] !== undefined) { value += TENS[tokens[j]]; j += 1; }
  if (ONES[tokens[j]] !== undefined) { value += ONES[tokens[j]]; j += 1; }
  return [value, j];
}

/**
 * Parse one spoken number at tokens[i]. Independent numbers stay separate:
 * "three sixteen" is 3 then 16, never 19. "one oh five" is 105.
 */
function numberAt(tokens, i) {
  const tok = tokens[i];
  if (ONES[tok] !== undefined && (tokens[i + 1] === "oh" || tokens[i + 1] === "o")
      && ONES[tokens[i + 2]] !== undefined) {
    return [ONES[tok] * 100 + ONES[tokens[i + 2]], i + 3];
  }
  if (tok === "hundred") return compoundTail(tokens, i + 1, 100);
  if ((tok === "a" || tok === "one") && tokens[i + 1] === "hundred") {
    return compoundTail(tokens, i + 2, 100);
  }
  if (ONES[tok] !== undefined) {
    if (tokens[i + 1] === "hundred") return compoundTail(tokens, i + 2, ONES[tok] * 100);
    return [ONES[tok], i + 1];
  }
  if (TENS[tok] !== undefined) {
    if (ONES[tokens[i + 1]] !== undefined) return [TENS[tok] + ONES[tokens[i + 1]], i + 2];
    return [TENS[tok], i + 1];
  }
  return [null, i];
}

function wordsToNumbers(text) {
  const tokens = text.match(/[a-z0-9]+|[:.\-–—]/g) || [];
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    const [value, next] = numberAt(tokens, i);
    if (value !== null) { out.push(String(value)); i = next; continue; }
    out.push(tokens[i]);
    i += 1;
  }
  return out.join(" ");
}

/** Canonical form used only for matching; never shown to users. */
export function normalize(text) {
  let out = text.toLowerCase();
  out = out.replace(/\b(?:the\s+)?(?:gospel|book|epistle|letter)\s+of\s+/g, " ");
  for (const [word, digit] of Object.entries(ORDINALS)) {
    out = out.replace(new RegExp(String.raw`\b${word}\b`, "g"), digit);
  }
  out = wordsToNumbers(out);
  return out.replace(/\s+/g, " ").trim();
}

function format(book, chapter, v1, v2, kind) {
  if (kind === "chapter" || v1 === null) return `${book} ${chapter}`;
  if (v2 && v2 !== v1) return `${book} ${chapter}:${v1}-${v2}`;
  return `${book} ${chapter}:${v1}`;
}

function hasCue(norm, start, end, book) {
  const before = " " + norm.slice(Math.max(0, start - 45), start) + " ";
  const after = " " + norm.slice(end, end + 25) + " ";
  if (STRONG_CUES.some((cue) => before.includes(cue))) return true;
  if (AFTER_CUES.some((cue) => after.includes(cue))) return true;
  if (WEAK_CUE_BOOKS.has(book)) {
    return start === 0 || WEAK_CUES.some((cue) => before.includes(cue));
  }
  return false;
}

function accept(book, chapter, v1, v2, kind) {
  const counts = VERSE_COUNTS && VERSE_COUNTS[book];
  let maxVerse;
  if (counts) {
    if (chapter < 1 || chapter > counts.length) return null;
    maxVerse = counts[chapter - 1];
  } else {
    if (chapter < 1 || chapter > (CHAPTERS.get(book) || 0)) return null;
    maxVerse = 176;
  }
  if (kind === "verses") {
    if (v1 === null || v1 < 1 || v1 > maxVerse) return null;
    if (v2 !== null && (v2 < v1 || v2 > maxVerse)) return null;
  }
  return {
    reference: format(book, chapter, v1, v2, kind),
    book,
    chapter,
    verseStart: kind === "chapter" ? null : v1,
    verseEnd: kind === "chapter" ? null : v2,
    kind,
  };
}

/** Return scripture references in `text`, in order, de-duplicated. */
export function detect(text, { chapterOnly = true, dedupe = true } = {}) {
  const norm = normalize(text);
  const found = [];
  const rejected = []; // spans that looked like "Book ch:verse" but failed validation

  for (const [pattern, hasChapter] of [[COLON_RE, true], [SPOKEN_RE, true], [SINGLE_RE, false]]) {
    pattern.lastIndex = 0;
    for (const m of norm.matchAll(pattern)) {
      const book = ALIAS.get(m.groups.book);
      let ch = hasChapter ? Number(m.groups.ch) : 1;
      let v1 = Number(m.groups.v1);
      const v2 = m.groups.v2 ? Number(m.groups.v2) : null;
      if (CHAPTERS.get(book) === 1 && ch > 1) { const spoken = ch; ch = 1; v1 = spoken; } // "Jude 3" = Jude 1:3
      const ref = accept(book, ch, v1, v2, "verses");
      if (ref) {
        const start = m.index;
        const end = start + m[0].length;
        found.push([start, end, { ...ref, start, end }]);
      } else if (hasChapter) {
        // "Romans 8:99" must not degrade into a whole-chapter reference.
        rejected.push([m.index, m.index + m[0].length]);
      }
    }
  }

  if (chapterOnly) {
    for (const [pattern, needsCue] of [[CHAPTER_RE, false], [BARE_CHAPTER_RE, true]]) {
      pattern.lastIndex = 0;
      for (const m of norm.matchAll(pattern)) {
        const book = ALIAS.get(m.groups.book);
        const ref = accept(book, Number(m.groups.ch), null, null, "chapter");
        if (!ref) continue;
        const start = m.index;
        const end = start + m[0].length;
        if (rejected.some(([s, e]) => start < e && end > s)) continue;
        if (needsCue && !(book === "Psalms" || hasCue(norm, start, end, book))) continue;
        found.push([start, end, { ...ref, start, end }]);
      }
    }
  }

  // Prefer earlier, longer matches; drop overlaps ("Romans 8:28" also matches "Romans 8").
  found.sort((a, b) => a[0] - b[0] || (b[1] - b[0]) - (a[1] - a[0]));
  const accepted = [];
  for (const item of found) {
    const [start, end] = item;
    if (accepted.every(([s, e]) => end <= s || start >= e)) accepted.push(item);
  }

  const seen = new Set();
  const result = [];
  for (const [, , ref] of accepted.sort((a, b) => a[0] - b[0])) {
    if (seen.has(ref.reference)) {
      if (dedupe) continue;
    }
    seen.add(ref.reference);
    result.push(ref);
  }
  return result;
}

// "look down at verse 31" - the preacher keeps reading without repeating the book.
const CONTINUE_RE = /\b(?:verses?)\s+(\d{1,3})(?:\s*(?:-|–|to|through|thru|and)\s*(\d{1,3}))?\b/;
const CONTINUE_CHAPTER_RE = /\bchapter\s+(\d{1,3})\b/;
const CONTINUE_CUE = /(?:\b(?:read|look|down|now|and|to|at|go|next|continue|drop|pick\s+up|start|begin)\b[^.]{0,20})$/;

/**
 * Turns a stream of transcript chunks into verse references.
 *
 * Handles the three things live captions break:
 *  - a reference split across chunks ("...to John three" + "sixteen...")
 *  - a chapter-only hit at a chunk boundary that is really half a reference
 *  - the preacher continuing in the same chapter ("verse 31", "chapter 9")
 */
export class SessionDetector {
  constructor({ chapterOnly = true, cooldownMs = 90_000, continuationMs = 180_000, now = Date.now } = {}) {
    this.chapterOnly = chapterOnly;
    this.cooldownMs = cooldownMs;
    this.continuationMs = continuationMs;
    this.now = now;
    this.tail = "";
    this.last = null; // { book, chapter, at }
    this.seen = new Map(); // reference -> timestamp
  }

  /** Feed one caption chunk. Returns the new references, oldest first. */
  feed(text) {
    if (!text || !text.trim()) return [];
    const prev = this.tail;
    const combined = prev ? `${prev} ${text}` : text;
    this.tail = text.slice(-120);

    // Keep references that reach into this chunk, plus anything in the tail that
    // was never reported (a chapter-only hit deferred from the previous chunk).
    let refs = detect(combined, { chapterOnly: this.chapterOnly, dedupe: false })
      .filter((r) => r.end > prev.length || !this.seen.has(r.reference));

    // A chunk ending on a number may be the first half of a reference.
    const tokens = normalize(combined).split(" ");
    const lastToken = tokens[tokens.length - 1] || "";
    if (/^\d+$/.test(lastToken)) {
      refs = refs.filter((r) => !(r.kind === "chapter" && String(r.chapter) === lastToken));
    }

    if (refs.length === 0 && this.last && this.now() - this.last.at < this.continuationMs) {
      const carried = this.#continuation(text);
      if (carried) refs = [carried];
    }

    const fresh = [];
    for (const ref of refs) {
      const at = this.seen.get(ref.reference);
      if (at !== undefined && this.now() - at < this.cooldownMs) continue;
      this.seen.set(ref.reference, this.now());
      this.last = { book: ref.book, chapter: ref.chapter, at: this.now() };
      fresh.push(ref);
    }
    return fresh;
  }

  #continuation(text) {
    const norm = normalize(text);
    const cueWindow = (index) => norm.slice(Math.max(0, index - 40), index);

    const verse = CONTINUE_RE.exec(norm);
    if (verse && (verse.index === 0 || CONTINUE_CUE.test(cueWindow(verse.index)))) {
      const v1 = Number(verse[1]);
      const v2 = verse[2] ? Number(verse[2]) : null;
      return accept(this.last.book, this.last.chapter, v1, v2, "verses");
    }

    const chapter = CONTINUE_CHAPTER_RE.exec(norm);
    if (chapter && (chapter.index === 0 || CONTINUE_CUE.test(cueWindow(chapter.index)))) {
      return accept(this.last.book, Number(chapter[1]), null, null, "chapter");
    }
    return null;
  }

  reset() {
    this.tail = "";
    this.last = null;
    this.seen.clear();
  }
}
