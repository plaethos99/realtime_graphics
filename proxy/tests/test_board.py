"""Phase 4: the explainer-video board and the story arc (hook, surprise, turn, payoff) in walkthroughs."""
import asyncio
import json

import pytest

from app.books.reader import BeatStream, BookReader, tour_prompt
from app.levels import LEVELS, ROLES, story_guide
from app.prompt import SCENE_SPEC, system_prompt
from app.scene import to_client, validate_scene


def board(items, cues=None):
    return {"title": "Board", "panel": {"type": "board", "items": items, "cues": cues or []}}


def test_every_board_item_survives_validation():
    raw = board(
        [
            {"kind": "headline", "id": "h", "text": "One octopus, ==three hearts=="},
            {"kind": "card", "id": "c", "icon": "🐙", "text": "Heart 3 pumps it round", "aside": "naps when swimming"},
            {"kind": "stat", "id": "s", "value": 70, "label": "beats a minute"},
            {"kind": "split", "left": {"title": "Myth", "lines": ["10%"]}, "right": {"title": "Fact"}, "verdict": "Busted"},
            {"kind": "map", "countries": ["Egypt"], "pins": [{"id": "giza", "at": [29.98, 31.13], "label": "Giza"}]},
            {"kind": "timeline", "events": [{"id": "e1", "when": -2560, "text": "Pyramid"}, {"when": "1969", "text": "Moon"}]},
            {"kind": "quote", "text": "Eureka!", "who": "Archimedes"},
        ],
        [{"at": 1, "do": "highlight", "target": "h"}, {"at": 2, "do": "zoom", "target": "giza"}, {"at": 3, "do": "show", "target": "e1"}],
    )
    # Eight items is the most a board takes; this has seven.
    scene, errors = validate_scene(raw)
    assert errors is None, errors
    panel = to_client(scene, None, None)["panel"]
    assert [i["kind"] for i in panel["items"]] == ["headline", "card", "stat", "split", "map", "timeline", "quote"]
    assert panel["items"][2]["value"] == "70"  # numbers become text
    assert panel["items"][5]["events"][0]["when"] == "-2560"
    assert list(panel["items"][4]["pins"][0]["at"]) == [29.98, 31.13]
    assert [(c["do"], c["target"]) for c in panel["cues"]] == [("highlight", "h"), ("zoom", "giza"), ("show", "e1")]


def test_model_slips_are_dropped_not_fatal():
    raw = board(
        [
            {"kind": "headline", "id": "h", "text": "Hi"},
            {"kind": "sparkles", "text": "unknown kind"},
            {"kind": "map", "id": "m", "pins": [{"at": [120, 0], "label": "off the planet"}, {"at": [51.5, -0.12], "label": "London"}]},
        ],
        [{"at": 1, "do": "explode", "target": "h"}, {"at": 2, "do": "show", "target": "ghost"}, {"at": 3, "do": "focus", "target": "m"}, {"at": 4, "do": "overview"}],
    )
    scene, errors = validate_scene(raw)
    assert errors is None, errors
    assert [i.kind for i in scene.panel.items] == ["headline", "map"]
    assert [p.label for p in scene.panel.items[1].pins] == ["London"]
    # "focus" is what 3D scenes call a zoom; the renderer reads it as one.
    assert [(c.do, c.target) for c in scene.panel.cues] == [("focus", "m"), ("overview", None)]


def test_board_written_on_the_scene_is_lifted_into_the_panel():
    scene, errors = validate_scene({"title": "x", "type": "board", "items": [{"kind": "stat", "value": "93%"}]})
    assert errors is None and scene.panel.type == "board"


def test_prompts_explain_the_board():
    assert 'type: "board"' in SCENE_SPEC and "==double equals==" in SCENE_SPEC
    for kind in ("headline", "card", "stat", "split", "map", "timeline", "quote"):
        assert f'kind: "{kind}"' in SCENE_SPEC
    assert '"board":' in system_prompt("junior")
    assert "Make it land" in system_prompt("college")


@pytest.mark.parametrize("level", LEVELS)
def test_walkthroughs_follow_the_story_arc(level):
    text = tour_prompt("topic", level)
    assert '"role": "hook"' in text
    assert story_guide(level) in text
    assert 'a "board"' in text


def test_story_guide_matches_humour_to_the_level():
    assert "Silly and playful" in story_guide("kindergarten")
    assert "Dry wit" in story_guide("college")
    assert all(f'"{r}"' in story_guide("high") for r in ROLES)


def test_beats_keep_a_known_role_only():
    reader = BookReader.__new__(BookReader)
    scene = board([{"kind": "headline", "text": "Hook"}])
    beat = asyncio.run(reader._beat({"say": "Why is the sky blue?", "role": "Hook", "scene": scene}))
    assert beat["role"] == "hook" and beat["scene"]["panel"]["type"] == "board"
    beat = asyncio.run(reader._beat({"say": "Because.", "role": "villain", "scene": scene}))
    assert "role" not in beat


def test_beat_stream_resyncs_on_a_beat_that_starts_with_its_role():
    stream = BeatStream()
    # The first beat is missing its closing bracket; the next one starts with "role".
    text = '{"beats": [{"say": "a", "scene": {"title": "t"}, {"role": "turn", "say": "b", "scene": null}]}'
    found = stream.feed(text) + stream.finish()
    assert len(found) == 2
    assert json.loads(found[1])["role"] == "turn"
