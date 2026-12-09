/**
 * Offline Bible lookup. The whole KJV (31,102 verses, 4.2 MB) is bundled as
 * JSON, so lookups are instant and never touch the network.
 */
export class Bible {
  constructor(data) {
    this.books = data.books;
    this.verses = data.verses;
  }

  static async load(url = "../data/kjv.json") {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load ${url}: ${response.status}`);
    return new Bible(await response.json());
  }

  /** Verse counts per chapter, for validating detected references. */
  counts() {
    const out = {};
    for (const [book, chapters] of Object.entries(this.verses)) {
      out[book] = Object.values(chapters).map((verses) => Object.keys(verses).length);
    }
    return out;
  }

  /** Resolve a detected reference to text. Returns null when out of range. */
  lookup(ref) {
    const chapters = this.verses[ref.book];
    if (!chapters) return null;
    const chapter = chapters[String(ref.chapter)];
    if (!chapter) return null;

    const numbers = Object.keys(chapter).map(Number).sort((a, b) => a - b);
    let first = numbers[0];
    let last = numbers[numbers.length - 1];

    if (ref.kind !== "chapter") {
      first = ref.verseStart;
      last = ref.verseEnd ?? ref.verseStart;
      if (!chapter[String(first)] || !chapter[String(last)]) return null;
    }

    const verses = [];
    for (let n = first; n <= last; n += 1) {
      const text = chapter[String(n)];
      if (text) verses.push({ verse: n, text });
    }
    if (verses.length === 0) return null;

    return {
      reference: ref.reference,
      book: ref.book,
      chapter: ref.chapter,
      kind: ref.kind,
      verses,
      text: verses.map((v) => v.text).join(" "),
    };
  }
}
