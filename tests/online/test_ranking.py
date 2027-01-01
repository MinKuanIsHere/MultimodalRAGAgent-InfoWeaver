from infoweaver.online.ranking import excerpt, merge


def test_merge_prefers_items_found_by_both_rankings():
    # 1/62 + 1/63 for c beats 1/61 for a and for d.
    assert merge([["a", "b", "c"], ["d", "c", "e"]]) == ["c", "a", "d", "b", "e"]


def test_merge_with_one_empty_ranking_keeps_the_other_order():
    assert merge([["b", "a"], []]) == ["b", "a"]


def test_a_short_text_is_shown_whole():
    assert excerpt("short text", "nothing") == "short text"


def test_excerpt_shows_the_place_that_matches_and_what_is_missing():
    text = "x" * 1000 + " the lantern burns blue " + "y" * 1000
    shown = excerpt(text, "blue lantern")
    assert "the lantern burns blue" in shown
    assert "earlier characters not shown]" in shown and "more characters not shown; read the unit" in shown


def test_the_missing_counts_are_exact():
    shown = excerpt("a" * 500, "nothing here", size=100)
    assert shown == "a" * 100 + "… [400 more characters not shown; read the unit for the full text]"


def test_excerpt_prefers_the_place_with_the_most_different_words():
    text = "tea tea tea tea" + " ." * 400 + " tea and red kettle" + " ." * 400
    assert "red kettle" in excerpt(text, "red kettle tea")


def test_excerpt_finds_text_without_spaces():
    text = "無關內容" * 200 + "停電時改用藍色燈籠" + "其他說明" * 200
    assert "藍色燈籠" in excerpt(text, "停電要用什麼燈籠？")


def test_excerpt_survives_words_longer_than_the_window():
    word = "k" * 400
    assert "k" * 300 in excerpt(f"start {word} {word} end", word)
