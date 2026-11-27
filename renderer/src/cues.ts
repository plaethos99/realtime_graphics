/**
 * Timing a scene's cues to the voice. The spoken text carries marks like "the electron [[1]]jumps"; the scene's
 * cues say what happens at mark 1. The marks are removed before the text is shown or spoken, and each one is timed
 * from edge-tts's word boundaries (or, with no voice, from an even speaking pace).
 */

const WORD = /[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu;

export interface WordTime {
  /** Seconds from the start of the speech. */
  t: number;
  text: string;
}

export interface CueMarks {
  /** The text without its marks: what is shown and spoken. */
  text: string;
  /** Each mark and where it falls in `text` (a character index). */
  marks: { mark: number; at: number }[];
}

export function splitCues(say: string): CueMarks {
  // split() with a capture group gives text, mark, text, mark, ..., text.
  const pieces = say.split(/\s*\[\[(\d+)\]\]\s*/);
  let text = pieces[0];
  const marks: { mark: number; at: number }[] = [];
  for (let i = 1; i < pieces.length; i += 2) {
    const next = pieces[i + 1] ?? '';
    if (text && next) text += ' '; // one space where the mark was
    marks.push({ mark: Number(pieces[i]), at: text.length });
    text += next;
  }
  const lead = text.length - text.trimStart().length;
  return { text: text.trim(), marks: marks.map(({ mark, at }) => ({ mark, at: Math.max(0, at - lead) })) };
}

/** Plain text for showing or speaking: the marks removed. */
export function stripCues(say: string): string {
  return say.includes('[[') ? splitCues(say).text : say;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** When each mark falls, in seconds: from edge-tts's word times when there are some, else at `secondsPerWord`. */
export function markTimes(cues: CueMarks, words: WordTime[] | null, secondsPerWord = 0.33): { mark: number; t: number }[] {
  const tokens = [...cues.text.matchAll(WORD)].map((m) => ({ at: m.index!, word: norm(m[0]), t: NaN }));
  if (words?.length) {
    // Walk both lists in order; edge-tts sometimes splits or drops a word, so look a few words ahead to resync.
    let j = 0;
    for (const token of tokens) {
      for (let k = j; k < Math.min(words.length, j + 4); k++) {
        const w = norm(words[k].text);
        if (w && (w === token.word || token.word.startsWith(w) || w.startsWith(token.word))) {
          token.t = words[k].t;
          j = k + 1;
          break;
        }
      }
    }
    // Words that didn't match take the time of the last one that did, nudged forward.
    let prev = 0;
    for (const token of tokens) {
      if (Number.isNaN(token.t)) token.t = prev + secondsPerWord * 0.5;
      prev = token.t;
    }
  } else {
    tokens.forEach((token, i) => (token.t = i * secondsPerWord));
  }
  const end = tokens.length ? tokens[tokens.length - 1].t + secondsPerWord : 0;
  return cues.marks.map(({ mark, at }) => ({ mark, t: tokens.find((token) => token.at >= at)?.t ?? end }));
}

/**
 * Fire each mark at its time. With `audio`, follows the audio's own clock (so pauses and slow starts stay in step);
 * without, counts from now. Returns a function that stops it.
 */
export function playCues(times: { mark: number; t: number }[], fire: (mark: number) => void, audio?: HTMLAudioElement | null): () => void {
  const pending = [...times].sort((a, b) => a.t - b.t);
  const started = performance.now();
  // A plain timer rather than animation frames: those stop while a window is hidden, and the voice doesn't.
  const timer = window.setInterval(() => tick(), 40);
  const tick = () => {
    const now = audio && !audio.error && audio.readyState > 0 ? audio.currentTime : (performance.now() - started) / 1000;
    while (pending.length && pending[0].t <= now + 0.05) fire(pending.shift()!.mark);
    if (audio?.ended && audio.currentTime > 0) while (pending.length) fire(pending.shift()!.mark); // spoken: show the rest
    if (!pending.length) window.clearInterval(timer);
  };
  tick();
  return () => window.clearInterval(timer);
}
