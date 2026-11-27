"""The combined 2D + 3D stage: hand-drawn notes, the corner graph, cues timed to words, and the word-timing endpoint."""
from fastapi.testclient import TestClient

from app.books.reader import tour_prompt
from app.prompt import SCENE_SPEC, STAGING_GUIDE, system_prompt
from app.scene import to_client, validate_scene
from app.services import strip_cues


def stage(**panel):
    return {
        "title": "Pump",
        "panel": {
            "type": "3d",
            "objects": [{"id": "heart", "shape": "model", "model": "heart"}, {"id": "drop", "shape": "model", "model": "drop"}],
            **panel,
        },
    }


def test_notes_inset_and_cues_survive_validation():
    raw = stage(
        notes=[
            {"id": "ring", "kind": "ring", "at": "heart"},
            {"id": "out", "kind": "arrow", "from": "heart", "to": [3, 0, 0], "text": "blood out"},
            {"id": "rate", "kind": "note", "at": "heart", "text": "$\\approx 70$ / min"},
        ],
        inset={"title": "Pressure", "plot": {"x": [0, 3], "items": [{"kind": "function", "fn": "sin(x)"}]}},
        cues=[{"at": 1, "do": "draw", "target": "ring"}, {"at": 2, "do": "show", "target": "drop"}, {"at": 3, "do": "overview"}],
    )
    scene, errors = validate_scene(raw)
    assert errors is None, errors
    panel = to_client(scene, None, None)["panel"]
    assert [n["kind"] for n in panel["notes"]] == ["ring", "arrow", "note"]
    assert panel["notes"][1]["from"] == "heart" and list(panel["notes"][1]["to"]) == [3, 0, 0]
    assert panel["inset"]["plot"]["items"][0]["fn"] == "sin(x)"
    assert [(c["at"], c["do"]) for c in panel["cues"]] == [(1, "draw"), (2, "show"), (3, "overview")]


def test_parts_pointing_at_nothing_are_dropped_not_fatal():
    raw = stage(
        notes=[
            {"kind": "ring", "at": "lungs"},  # no such object
            {"kind": "note", "at": "heart"},  # a note needs text
            {"kind": "arrow", "from": "heart", "to": "nowhere"},
            {"id": "ok", "kind": "ring", "at": "drop"},
        ],
        cues=[{"at": 1, "do": "draw", "target": "ghost"}, {"at": 1, "do": "dance", "target": "heart"}, {"at": 2, "do": "focus", "target": "drop"}],
    )
    scene, errors = validate_scene(raw)
    assert errors is None, errors
    assert [n.id for n in scene.panel.notes] == ["ok"]
    assert [(c.do, c.target) for c in scene.panel.cues] == [("focus", "drop")]


def test_cue_marks_are_never_spoken():
    assert strip_cues("A pump. [[1]]Every squeeze pushes blood [[2]] out. [[3]]") == "A pump. Every squeeze pushes blood out."
    assert strip_cues("No marks here.") == "No marks here."


def test_prompts_explain_the_stage():
    for text in (SCENE_SPEC, system_prompt("high"), tour_prompt("topic", "junior")):
        assert "[[1]]" in text
        assert "cues" in text
    assert '"ring"' in SCENE_SPEC and '"arrow"' in SCENE_SPEC and "inset" in SCENE_SPEC
    assert "at least one ring or arrow" in STAGING_GUIDE


def test_word_times_endpoint_uses_the_same_voice_and_strips_marks(monkeypatch):
    from app import main

    calls = []

    async def fake_words(text, voice, rate):
        calls.append((text, voice, rate))
        return [{"t": 0.1, "text": "A"}]

    monkeypatch.setattr(main, "tts_words", fake_words)
    client = TestClient(main.app)
    res = client.get("/tts/words", params={"text": "A [[1]]pump.", "level": "kindergarten"})
    assert res.status_code == 200 and res.json() == [{"t": 0.1, "text": "A"}]
    # Same voice and pace as /tts at that level; stripping the marks happens in tts_words itself.
    assert calls == [("A [[1]]pump.", "en-US-AnaNeural", "-8%")]
