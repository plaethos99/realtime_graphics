"""Levels (kindergarten to college), the director's choice of approach, topics, and per-level walkthroughs."""
import asyncio
from dataclasses import replace

from fastapi.testclient import TestClient

from app.books.formats import Chapter, ParsedBook
from app.books.library import Library
from app.books.reader import BookReader, tour_prompt
from app.config import load_settings
from app.levels import APPROACHES, DEFAULT_LEVEL, LEVEL_INFO, LEVELS, director_guide, normalize
from app.prompt import build_messages, system_prompt


def test_unknown_levels_fall_back_to_the_default():
    assert normalize("Kindergarten") == "kindergarten"
    assert normalize("  high ") == "high"
    for odd in (None, "", "phd", 3):
        assert normalize(odd) == DEFAULT_LEVEL


def test_each_level_shapes_both_prompts():
    for level in LEVELS:
        info = LEVEL_INFO[level]
        tour = tour_prompt("technical", level)
        answer = system_prompt(level)
        assert info.label.upper() in tour and info.label.upper() in answer
        assert f"at most {info.beat_words} words" in tour
        assert f"at most {info.answer_words} words" in answer
        assert info.ending in tour
        assert all(name in tour for name in APPROACHES)
    messages = build_messages("why is the sky blue?", None, None, None, [], None, level="kindergarten")
    assert "KINDERGARTEN" in messages[0]["content"]
    assert "never symbols or equations" in LEVEL_INFO["kindergarten"].maths.lower()


def test_explain_differently_names_the_approach_to_avoid():
    assert "Don't use this approach again: zoom: city to cell" in director_guide("zoom: city to cell")
    assert "Don't use" not in director_guide(None)
    assert "zoom: city to cell" in tour_prompt("topic", "junior", avoid="zoom: city to cell")


def test_topics_are_one_part_books_taught_from_knowledge(tmp_path):
    library = Library(tmp_path)
    meta = library.add_topic("Why is the sky blue?")
    assert meta["genre"] == "topic" and meta["format"] == "topic"
    assert len(meta["parts"]) == 1
    assert library.add_topic("Why is the sky blue?")["id"] == meta["id"]  # the same topic isn't added twice
    reader = BookReader(load_settings(), None, library)
    messages = reader._messages(meta, 0, "junior")
    assert messages[1]["content"] == 'Topic or question to teach: "Why is the sky blue?"'
    assert "own knowledge" in messages[0]["content"]
    assert "own knowledge" in reader.question_context(meta["id"], "what about sunsets?", 0)


def test_walkthroughs_are_kept_per_level(tmp_path):
    library = Library(tmp_path)
    book = ParsedBook(title="T", author="", format="text", chapters=[Chapter(title="One", text="Some words. " * 50)])
    book_id = library.add(book, None, "t")["id"]
    library.save_tour(book_id, 0, {"beats": [], "recap": "for kids", "approach": "story: a drop"}, "kindergarten")
    assert library.tour(book_id, 0, "kindergarten")["approach"] == "story: a drop"
    assert library.tour(book_id, 0, "college") is None
    assert library.get(book_id)["parts"][0]["toured"] is True
    # Recaps carry over between levels, so later parts at any level can build on earlier ones.
    assert library.recaps(book_id, 1, level="college") == [(0, "for kids")]


def test_a_book_can_have_its_own_level(tmp_path):
    library = Library(tmp_path)
    meta = library.add_topic("Volcanoes")
    assert library.update(meta["id"], level="junior")["level"] == "junior"
    assert library.update(meta["id"], level="")["level"] is None  # back to the reader's own level
    assert library.update(meta["id"], level="nonsense")["level"] is None


def test_cached_walkthrough_reports_its_approach(tmp_path):
    from app.books.reader import TOUR_STYLE

    library = Library(tmp_path)
    meta = library.add_topic("Magnets")
    tour = {"beats": [{"say": "Hi.", "scene": None}], "recap": "r", "approach": "experiment: two magnets", "style": TOUR_STYLE}
    library.save_tour(meta["id"], 0, tour, "high")
    reader = BookReader(replace(load_settings(), force_mock=True), None, library)

    async def run():
        return [e async for e in reader.tour(meta["id"], 0, level="high")]

    events = asyncio.run(run())
    assert events[0] == {"type": "approach", "text": "experiment: two magnets"}
    assert events[-1]["cached"] is True


def test_tts_uses_the_level_voice_and_pace(monkeypatch):
    from app import main

    calls = []

    async def fake_tts(text, voice, rate):
        calls.append((voice, rate))
        yield b"mp3"

    monkeypatch.setattr(main, "stream_tts", fake_tts)
    client = TestClient(main.app)
    assert client.get("/tts", params={"text": "Hi", "voice": "en-PH-JamesNeural", "level": "kindergarten"}).status_code == 200
    assert client.get("/tts", params={"text": "Hi", "voice": "en-PH-JamesNeural", "level": "college"}).status_code == 200
    assert calls[0] == ("en-US-AnaNeural", LEVEL_INFO["kindergarten"].rate)
    assert calls[1] == ("en-PH-JamesNeural", LEVEL_INFO["college"].rate)


def test_topic_endpoint_checks_its_input():
    from app import main

    client = TestClient(main.app)
    assert client.post("/topics", json={"topic": " "}).status_code == 400
    assert client.post("/topics", json={"topic": "x" * 301}).status_code == 400
