"""Who an explanation is for, from kindergarten to college, and how the model picks a way to teach it.

A level sets the words, the visuals, the maths, the humour, how an explanation ends, and the voice. The director
guide makes the model choose a teaching approach (an analogy, a story, a zoom...) before it writes anything.
"""
from __future__ import annotations

from dataclasses import dataclass

LEVELS = ("kindergarten", "junior", "high", "college")
# College is closest to how explanations worked before levels existed.
DEFAULT_LEVEL = "college"


@dataclass(frozen=True)
class Level:
    label: str
    audience: str
    words: str
    visuals: str
    maths: str
    humour: str
    ending: str
    beat_words: int  # most words in one spoken step of a walkthrough
    answer_words: int  # most words in a spoken answer on the overlay
    rate: str  # edge-tts speaking rate
    voice: str | None = None  # replaces the user's voice at this level


LEVEL_INFO: dict[str, Level] = {
    "kindergarten": Level(
        label="Kindergarten",
        audience="children aged 4 to 6 who can't read yet",
        words="Very short sentences of 5 to 10 words. Only words a 5-year-old uses every day; no jargon at all. "
        "Talk to the child directly and warmly (\"Look!\", \"Can you see...?\").",
        visuals="Only \"3d\" scenes of 2 to 5 big, friendly ready-made models in bright named colours, like toys on a "
        "table. Labels of 1 or 2 easy words. Never diagrams of boxes, graphs, formulas or LaTeX.",
        maths="Counting, more and fewer, bigger and smaller, shapes. Never symbols or equations.",
        humour="Silly and playful: funny sounds, things that are surprisingly big or small, gentle surprises.",
        ending="The last step asks the child to spot or do something (\"Can you find the...?\").",
        beat_words=40,
        answer_words=25,
        rate="-8%",
        voice="en-US-AnaNeural",
    ),
    "junior": Level(
        label="Junior school",
        audience="children aged 7 to 11",
        words="Everyday words and short sentences. Explain any new word in the same sentence it first appears.",
        visuals="Mostly \"3d\" scenes with ready-made models, the idea shown as objects the child knows. Labels of up "
        "to 3 words. Simple graphs only when the numbers matter.",
        maths="Whole numbers, adding, taking away, times and sharing, simple fractions and measuring. No algebra.",
        humour="Jokes, \"did you know?\" facts and funny comparisons (\"as heavy as 20 elephants\").",
        ending="The last step asks one quick question the child can answer from what they just saw.",
        beat_words=55,
        answer_words=30,
        rate="+0%",
    ),
    "high": Level(
        label="High school",
        audience="teenagers aged 12 to 17",
        words="Proper subject terms, each defined once in plain words. Clear, lively sentences.",
        visuals="3D scenes and cutaways, graphs for anything that changes, formulas in LaTeX on labels and steps, "
        "worked steps for problems.",
        maths="Algebra, equations, functions and their graphs, basic trigonometry and statistics. Show the formula "
        "and say what each letter means.",
        humour="Clever comparisons and a wry aside now and then; never at the expense of clarity.",
        ending="The last step sets one short practice question.",
        beat_words=70,
        answer_words=35,
        rate="+8%",
    ),
    "college": Level(
        label="College",
        audience="university students and adults",
        words="Precise technical language. State assumptions and limits.",
        visuals="Exact graphs, 3D models and cutaways, derivations as worked steps with LaTeX.",
        maths="Full rigour: calculus, linear algebra, probability, proofs and units where they belong.",
        humour="Dry wit, sparingly.",
        ending="The last step points to a harder case or an open question worth thinking about.",
        beat_words=80,
        answer_words=40,
        rate="+12%",
    ),
}

# The ways of teaching the director chooses from.
APPROACHES = {
    "analogy": "compare it to something the learner already knows, then say where the comparison stops working",
    "story": "follow one character or thing through the process (a water drop, a photon, a coin)",
    "zoom": "start at a scale the learner can see, then zoom in (or out) one step at a time",
    "experiment": "pose a \"what if we...\" experiment and show what happens",
    "myth-buster": "start from a common wrong belief and show why reality is different",
    "worked example": "solve one concrete example step by step with real numbers",
    "timeline": "show how it happened, or how it was discovered, in order",
    "then vs now": "compare before and after, or two options side by side",
    "ladder": "for hard ideas: start with a simple picture and climb rung by rung to the real model",
}


def normalize(level: object) -> str:
    """A known level name; anything else gives the default."""
    value = str(level or "").strip().lower()
    return value if value in LEVEL_INFO else DEFAULT_LEVEL


def level_guide(level: str) -> str:
    info = LEVEL_INFO[normalize(level)]
    return f"""\
Level: {info.label.upper()}, for {info.audience}. Everything you say and draw must suit them.
- Words: {info.words}
- Visuals: {info.visuals}
- Maths: {info.maths}
- Humour: {info.humour}
- Be correct: simplify, but never say anything false. If an idea is too hard for this level, give the true
  simple version (and, from junior up, say that there is more to it)."""


def director_guide(avoid: str | None = None) -> str:
    """Asks the model to choose how to teach before it writes; `avoid` is the approach the learner didn't get on with."""
    ways = "\n".join(f"  {name}: {how}" for name, how in APPROACHES.items())
    text = f"""\
Choose how to teach this before you write. Pick the one approach that will make it click for this learner:
{ways}
Hard or abstract ideas get the ladder, or an analogy that the later steps build on."""
    if avoid:
        text += f"\nThe learner asked for a different explanation. Don't use this approach again: {avoid}"
    return text
