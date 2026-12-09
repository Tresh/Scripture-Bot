from app.scripture import detect, normalize


def refs(text: str) -> list[str]:
    return [r.reference for r in detect(text)]


def test_written_references():
    assert refs("Please turn to Romans 8:28.") == ["Romans 8:28"]
    assert refs("Read 1 Corinthians 13:4-7") == ["1 Corinthians 13:4-7"]
    assert refs("Psalm 23") == ["Psalms 23"]
    assert refs("Genesis 1:1") == ["Genesis 1:1"]


def test_spoken_references():
    assert refs("John three sixteen is the gospel.") == ["John 3:16"]
    assert refs("Romans chapter eight verse twenty eight") == ["Romans 8:28"]
    assert refs("turn with me to Ephesians two") == ["Ephesians 2"]
    assert refs("Lamentations three twenty two through twenty three") == ["Lamentations 3:22-23"]


def test_ordinal_books():
    assert refs("First Corinthians thirteen four through seven") == ["1 Corinthians 13:4-7"]
    assert refs("second timothy one seven") == ["2 Timothy 1:7"]
    assert refs("1st John 4:8") == ["1 John 4:8"]


def test_number_word_edge_cases():
    # independent numbers must not be summed ("three sixteen" is not 19)
    assert refs("John three sixteen") == ["John 3:16"]
    assert refs("Psalm one hundred nineteen verse one oh five") == ["Psalms 119:105"]
    assert refs("Psalm one hundred and nineteen") == ["Psalms 119"]


def test_single_chapter_books():
    assert refs("Jude 3") == ["Jude 1:3"]
    assert refs("Philemon verse 6") == ["Philemon 1:6"]


def test_chapter_only_needs_a_cue():
    assert refs("Turn to Isaiah 53") == ["Isaiah 53"]
    assert refs("Isaiah 53 tells us about the suffering servant") == ["Isaiah 53"]
    assert refs("we discussed Isaiah 53 at length") == []   # no cue -> not confident
    assert refs("Mark 2 events happened") == []
    assert refs("Romans 8") == ["Romans 8"]


def test_no_false_positives():
    assert refs("And no one can take that away.") == []
    assert refs("The first time I saw it, I wept.") == []
    assert refs("Love one another deeply.") == []
    assert refs("We have two or three things to cover.") == []


def test_ranges():
    assert refs("Psalm 23:1-5") == ["Psalms 23:1-5"]
    assert refs("Romans chapter 8, verses 28 to 30") == ["Romans 8:28-30"]
    assert refs("Psalm twenty three verses one to five") == ["Psalms 23:1-5"]
    assert refs("read First Corinthians thirteen four through seven") == ["1 Corinthians 13:4-7"]


def test_multiple_references_in_one_line():
    assert refs("Philippians 4:6-7 and 2 Timothy 1:7 both speak to anxiety") == [
        "Philippians 4:6-7", "2 Timothy 1:7"]


def test_invalid_chapter_is_rejected():
    assert refs("Genesis 51:1") == []       # Genesis has 50 chapters
    assert refs("Jude 99") == []
    assert refs("Romans 8:99") == []     # no whole-chapter fallback for a bad verse


def test_deduplicates_within_segment():
    assert refs("John 3:16 ... again John 3:16") == ["John 3:16"]


def test_normalize_keeps_verse_separators():
    assert "3" in normalize("chapter three")
    assert normalize("first corinthians") == "1 corinthians"
