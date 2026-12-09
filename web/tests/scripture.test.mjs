import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { detect, normalize, SessionDetector, setVerseCounts } from "../js/scripture.js";

const kjv = JSON.parse(readFileSync(new URL("../data/kjv.json", import.meta.url), "utf8"));
const counts = {};
for (const [book, chapters] of Object.entries(kjv.verses)) {
  counts[book] = Object.values(chapters).map((verses) => Object.keys(verses).length);
}
setVerseCounts(counts);

const refs = (text, opts) => detect(text, opts).map((r) => r.reference);

test("written references", () => {
  assert.deepEqual(refs("Open to Romans 8:28 this morning."), ["Romans 8:28"]);
  assert.deepEqual(refs("1 Corinthians 13:4-7"), ["1 Corinthians 13:4-7"]);
  assert.deepEqual(refs("Read John 3.16 with me"), ["John 3:16"]);
});

test("spoken references", () => {
  assert.deepEqual(refs("Turn with me to Romans chapter eight, verse twenty eight."), ["Romans 8:28"]);
  assert.deepEqual(refs("John three sixteen"), ["John 3:16"]);
  assert.deepEqual(refs("read First Corinthians thirteen four through seven"), ["1 Corinthians 13:4-7"]);
  assert.deepEqual(refs("Psalm one hundred nineteen verse one oh five"), ["Psalms 119:105"]);
  assert.deepEqual(refs("Lamentations three twenty two through twenty three"), ["Lamentations 3:22-23"]);
});

test("ranges in every form", () => {
  assert.deepEqual(refs("Psalm 23:1-5"), ["Psalms 23:1-5"]);
  assert.deepEqual(refs("Romans chapter 8, verses 28 to 30"), ["Romans 8:28-30"]);
  assert.deepEqual(refs("Psalm twenty three verses one to five"), ["Psalms 23:1-5"]);
  assert.deepEqual(refs("Galatians five twenty two through twenty three"), ["Galatians 5:22-23"]);
});

test("chapter only needs a cue", () => {
  assert.deepEqual(refs("Turn with me to Ephesians two."), ["Ephesians 2"]);
  assert.deepEqual(refs("Read Psalm twenty three with me, church."), ["Psalms 23"]);
  assert.deepEqual(refs("In the book of Ephesians two, Paul tells us"), ["Ephesians 2"]);
  assert.deepEqual(refs("Isaiah 53 tells us he was wounded"), ["Isaiah 53"]);
});

test("no false positives", () => {
  assert.deepEqual(refs("Mark 2 events happened in your life this week."), []);
  assert.deepEqual(refs("We have two or three things to cover."), []);
  assert.deepEqual(refs("Some of you are carrying something heavy and no one sees it."), []);
  assert.deepEqual(refs("Peter, James and John went up the mountain."), []);
  assert.deepEqual(refs("We discussed Isaiah 53 last week."), []);
  assert.deepEqual(refs("The first time I came here, I was nervous."), []);
});

test("invalid references are rejected", () => {
  assert.deepEqual(refs("Genesis 51:1"), []);
  assert.deepEqual(refs("Jude 99"), []);
  assert.deepEqual(refs("Romans 8:99"), []);
});

test("single chapter books", () => {
  assert.deepEqual(refs("Jude three says contend earnestly"), ["Jude 1:3"]);
  assert.deepEqual(refs("Philemon verse twenty five"), ["Philemon 1:25"]);
});

test("multiple references in one line", () => {
  assert.deepEqual(refs("Philippians 4:6-7 and 2 Timothy 1:7 both speak to anxiety"),
    ["Philippians 4:6-7", "2 Timothy 1:7"]);
});

test("multi word books survive normalisation", () => {
  assert.deepEqual(refs("Song of Solomon chapter two verse one"), ["Song of Solomon 2:1"]);
  assert.deepEqual(refs("The gospel of John chapter three verse sixteen"), ["John 3:16"]);
});

test("normalize keeps independent numbers apart", () => {
  assert.equal(normalize("John three sixteen"), "john 3 16");
  assert.equal(normalize("one hundred nineteen"), "119");
  assert.equal(normalize("first corinthians"), "1 corinthians");
});

test("split across chunks", () => {
  const d = new SessionDetector({ now: () => 1000 });
  assert.deepEqual(d.feed("Turn with me to John three"), []);
  assert.deepEqual(d.feed("sixteen, for God so loved the world").map((r) => r.reference), ["John 3:16"]);
});

test("chapter-only half reference waits a chunk", () => {
  const d = new SessionDetector({ now: () => 1000 });
  assert.deepEqual(d.feed("Let's open our Bibles to Romans chapter eight"), []);
  assert.deepEqual(d.feed("verse twenty eight, all things work together").map((r) => r.reference),
    ["Romans 8:28"]);
});

test("continuation in the same chapter", () => {
  let t = 0;
  const d = new SessionDetector({ now: () => t });
  assert.deepEqual(d.feed("Turn to Romans chapter eight, verse twenty eight").map((r) => r.reference),
    ["Romans 8:28"]);
  t += 30_000;
  assert.deepEqual(d.feed("Now look down at verse thirty one").map((r) => r.reference), ["Romans 8:31"]);
  t += 30_000;
  assert.deepEqual(d.feed("and verse thirty two").map((r) => r.reference), ["Romans 8:32"]);
});

test("continuation expires", () => {
  let t = 0;
  const d = new SessionDetector({ now: () => t });
  d.feed("Turn to Romans chapter eight, verse twenty eight");
  t += 400_000;
  assert.deepEqual(d.feed("Now look down at verse thirty one"), []);
});

test("repeated verse is cooled down", () => {
  let t = 0;
  const d = new SessionDetector({ now: () => t, cooldownMs: 90_000 });
  assert.equal(d.feed("Romans 8:28").length, 1);
  t += 10_000;
  assert.equal(d.feed("Romans 8:28 again").length, 0);
  t += 100_000;
  assert.equal(d.feed("Romans 8:28 once more").length, 1);
});

test("verse text resolves from the bundled KJV", async () => {
  const { Bible } = await import("../js/bible.js");
  const bible = new Bible(kjv);
  assert.match(bible.lookup({ book: "John", chapter: 3, verseStart: 16, verseEnd: null, kind: "verses" }).text,
    /^For God so loved the world/);
  assert.match(bible.lookup({ book: "Psalms", chapter: 23, verseStart: 1, verseEnd: 3, kind: "verses" }).text,
    /still waters/);
  assert.match(bible.lookup({ book: "Psalms", chapter: 117, verseStart: null, verseEnd: null, kind: "chapter" }).text,
    /Praise the LORD/);
  assert.equal(bible.lookup({ book: "John", chapter: 99, verseStart: 1, verseEnd: null, kind: "verses" }), null);
});
