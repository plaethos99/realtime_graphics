"""Explorable scenes: names, tap lines and motions on 3D objects, quizzes, and clickable diagram shapes."""
from app.books.reader import tour_prompt
from app.prompt import SCENE_SPEC, STAGING_GUIDE, system_prompt
from app.scene import to_client, validate_scene


def scene_with(**panel):
    return {
        "title": "Heart",
        "panel": {
            "type": "3d",
            "objects": [
                {"id": "heart", "shape": "model", "model": "heart", "name": "your heart", "info": "It goes thump-thump!", "motion": "pulse"},
                {"id": "kid", "shape": "model", "model": "person"},
            ],
            **panel,
        },
    }


def test_objects_keep_their_explore_fields():
    scene, errors = validate_scene(scene_with())
    assert errors is None, errors
    heart = to_client(scene, None, None)["panel"]["objects"][0]
    assert (heart["name"], heart["info"], heart["motion"]) == ("your heart", "It goes thump-thump!", "pulse")


def test_quiz_is_kept_when_its_answer_exists():
    scene, errors = validate_scene(scene_with(quiz={"ask": "Can you tap the heart?", "answer": "heart", "praise": "Yes!"}))
    assert errors is None, errors
    quiz = to_client(scene, None, None)["panel"]["quiz"]
    assert quiz == {"ask": "Can you tap the heart?", "answer": ["heart"], "praise": "Yes!"}


def test_quiz_pointing_at_missing_objects_is_dropped_not_fatal():
    scene, errors = validate_scene(scene_with(quiz={"ask": "Tap the lungs", "answer": ["lungs"]}))
    assert errors is None, errors
    assert scene.panel.quiz is None
    scene, _ = validate_scene(scene_with(quiz={"ask": "Tap either", "answer": ["lungs", "kid"]}))
    assert scene.panel.quiz.answer == ["kid"]


def test_diagram_shapes_can_say_something_when_clicked():
    raw = {"title": "T", "panel": {"type": "diagram", "elements": [
        {"kind": "box", "x": 0, "y": 0, "w": 80, "h": 40, "label": "Pump", "info": "Pushes blood."},
        {"kind": "circle", "x": 50, "y": 50, "r": 20, "label": "Lung", "info": "Adds oxygen."},
    ]}}
    scene, errors = validate_scene(raw)
    assert errors is None, errors
    assert [e["info"] for e in to_client(scene, None, None)["panel"]["elements"]] == ["Pushes blood.", "Adds oxygen."]


def test_prompts_ask_for_explorable_scenes():
    for text in (SCENE_SPEC, system_prompt("junior"), tour_prompt("topic", "kindergarten")):
        assert "Quiz = " in text or "quiz" in text
        assert '"info"' in text or "info =" in text
    assert "take them apart" in STAGING_GUIDE
    for motion in ("spin", "pulse", "bob", "drive", "orbit", "swing"):
        assert f'"{motion}"' in SCENE_SPEC
