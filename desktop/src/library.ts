// Library window: add books, see their parts, and read them as narrated walkthroughs with drawings.
// Runs inside the desktop app, or in a plain browser (?proxy=http://localhost:8787) for testing.
import {
  createOverlay,
  LEVELS,
  markTimes,
  playCues,
  ProxyClient,
  SpeechQueue,
  splitCues,
  stripCues,
  type CueMarks,
  type Beat,
  type BeatRole,
  type Book,
  type BookSummary,
  type Genre,
  type Level,
  type Turn,
} from '@rtg';
import { native, isTauri, openUrl, type Settings } from './native';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const els = {
  file: $<HTMLInputElement>('file'),
  paste: $<HTMLButtonElement>('paste'),
  link: $<HTMLButtonElement>('link'),
  topicForm: $<HTMLFormElement>('topic-form'),
  topicInput: $<HTMLInputElement>('topic-input'),
  linkDialog: $<HTMLDialogElement>('link-dialog'),
  linkUrl: $<HTMLInputElement>('link-url'),
  openSource: $<HTMLButtonElement>('open-source'),
  watch: $<HTMLButtonElement>('watch'),
  drop: $<HTMLDivElement>('drop'),
  adding: $<HTMLUListElement>('adding'),
  books: $<HTMLUListElement>('books'),
  empty: $<HTMLElement>('empty'),
  book: $<HTMLElement>('book'),
  bookTitle: $<HTMLHeadingElement>('book-title'),
  bookMeta: $<HTMLDivElement>('book-meta'),
  genre: $<HTMLSelectElement>('genre'),
  bookLevel: $<HTMLSelectElement>('book-level'),
  read: $<HTMLButtonElement>('read'),
  remove: $<HTMLButtonElement>('remove'),
  parts: $<HTMLOListElement>('parts'),
  reader: $<HTMLElement>('reader'),
  back: $<HTMLButtonElement>('back'),
  chapter: $<HTMLDivElement>('r-chapter'),
  part: $<HTMLDivElement>('r-part'),
  approach: $<HTMLDivElement>('approach'),
  differently: $<HTMLButtonElement>('differently'),
  speak: $<HTMLInputElement>('speak'),
  textToggle: $<HTMLButtonElement>('text-toggle'),
  stage: $<HTMLDivElement>('stage'),
  stageStatus: $<HTMLDivElement>('stage-status'),
  textPane: $<HTMLElement>('text-pane'),
  caption: $<HTMLParagraphElement>('caption'),
  prevPart: $<HTMLButtonElement>('prev-part'),
  prev: $<HTMLButtonElement>('prev'),
  play: $<HTMLButtonElement>('play'),
  next: $<HTMLButtonElement>('next'),
  nextPart: $<HTMLButtonElement>('next-part'),
  beats: $<HTMLDivElement>('beats'),
  ask: $<HTMLFormElement>('ask'),
  askInput: $<HTMLInputElement>('ask-input'),
  mic: $<HTMLButtonElement>('mic'),
  pasteDialog: $<HTMLDialogElement>('paste-dialog'),
  pasteForm: $<HTMLFormElement>('paste-form'),
  pasteTitle: $<HTMLInputElement>('paste-title'),
  pasteText: $<HTMLTextAreaElement>('paste-text'),
  toast: $<HTMLDivElement>('toast'),
};

const GENRE_LABEL: Record<Genre, string> = {
  technical: 'Technical',
  selfhelp: 'Self-help',
  fiction: 'Fiction',
  nonfiction: 'Non-fiction',
  meeting: 'Meeting',
  topic: 'Topic',
};
const LEVEL_LABEL = Object.fromEntries(LEVELS.map((l) => [l.value, l.label])) as Record<Level, string>;

let settings: Pick<Settings, 'proxyUrl' | 'token' | 'voice' | 'speak' | 'level'> = {
  proxyUrl: 'http://localhost:8787',
  token: '',
  voice: '',
  speak: true,
  level: 'college',
};
const client = new ProxyClient(settings.proxyUrl);
const speech = new SpeechQueue();
const overlay = createOverlay(els.stage, {
  layout: 'center',
  // Clicking things in the picture: pause to explore, ask about them, answer quizzes, then carry on.
  explore: {
    onAsk: (question) => void askBook({ question }),
    onSay: (text) => sayNow(text),
    onPause: () => pauseForExploring(),
    onResume: () => carryOn(),
    onSolved: () => quizSolved(),
    simple: () => level() === 'kindergarten',
  },
});

let books: BookSummary[] = [];
let book: Book | null = null;

// ---------- small helpers ----------

/** The level the open book is explained at: its own, or the reader's from Settings. */
function level(): Level {
  return book?.level ?? settings.level;
}

function voiceLine(text: string, done?: () => void): void {
  speech.enqueue(client.ttsUrl(text, settings.voice || undefined, level()), done);
}

let toastTimer = 0;
function toast(text: string, kind: 'info' | 'error' = 'info'): void {
  clearTimeout(toastTimer);
  els.toast.textContent = text;
  els.toast.dataset.kind = kind;
  els.toast.hidden = false;
  toastTimer = window.setTimeout(() => (els.toast.hidden = true), kind === 'error' ? 9000 : 4000);
}

function describe(err: unknown): string {
  if (err instanceof TypeError) return `Can't reach the proxy at ${client.baseUrl}. Is it running?`;
  return (err as Error)?.message ?? String(err);
}

function li(className: string, ...children: (Node | string)[]): HTMLLIElement {
  const node = document.createElement('li');
  node.className = className;
  node.append(...children);
  return node;
}

function span(className: string, text: string): HTMLSpanElement {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
}

// ---------- shelf ----------

async function loadBooks(): Promise<void> {
  try {
    books = await client.listBooks();
  } catch (err) {
    toast(describe(err), 'error');
    books = [];
  }
  renderShelf();
}

function renderShelf(): void {
  els.books.replaceChildren(
    ...books.map((b) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `shelf-book${book?.id === b.id ? ' is-open' : ''}`;
      const done = b.partCount > 1 ? Math.round((b.progress / (b.partCount - 1)) * 100) : 0;
      const bar = document.createElement('span');
      bar.className = 'bar';
      bar.style.setProperty('--done', `${done}%`);
      button.append(
        span('shelf-title', b.title),
        span('shelf-meta', [b.author, GENRE_LABEL[b.genre], b.format.toUpperCase()].filter(Boolean).join(' · ')),
        bar,
      );
      button.addEventListener('click', () => void openBook(b.id));
      return li('', button);
    }),
  );
}

async function addSources(sources: (File | { text: string; title?: string } | { url: string })[]): Promise<void> {
  for (const source of sources) {
    const name = source instanceof File ? source.name : 'url' in source ? source.url : source.title || 'Pasted text';
    const row = li('adding-row', span('spinner', ''), span('', `Reading “${name}”…`));
    els.adding.appendChild(row);
    try {
      const added = await client.addBook(source);
      await loadBooks();
      await openBook(added.id);
      toast(`Added “${added.title}” · ${added.parts.length} parts · ${GENRE_LABEL[added.genre]}`);
    } catch (err) {
      toast(`${name}: ${describe(err)}`, 'error');
    } finally {
      row.remove();
    }
  }
}

els.file.addEventListener('change', () => {
  const files = [...(els.file.files ?? [])];
  els.file.value = '';
  if (files.length) void addSources(files);
});

// Dropping anywhere in the window adds the files.
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  document.body.classList.add('dragging');
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('dragging');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  const files = [...(e.dataTransfer?.files ?? [])];
  if (files.length) void addSources(files);
});

els.paste.addEventListener('click', () => {
  els.pasteTitle.value = '';
  els.pasteText.value = '';
  els.pasteDialog.showModal();
  els.pasteText.focus();
});
els.link.addEventListener('click', () => {
  els.linkUrl.value = '';
  els.linkDialog.showModal();
  els.linkUrl.focus();
});
els.linkDialog.addEventListener('close', () => {
  const url = els.linkUrl.value.trim();
  if (els.linkDialog.returnValue === 'ok' && url) void addSources([{ url }]);
});
// Pasting a link anywhere outside a text field adds it too.
window.addEventListener('paste', (e) => {
  if ((e.target as HTMLElement).closest('input, textarea') || els.pasteDialog.open || els.linkDialog.open) return;
  const text = e.clipboardData?.getData('text')?.trim() ?? '';
  if (/^https?:\/\/\S+$/.test(text)) void addSources([{ url: text }]);
});

// Any topic or question becomes a one-part "book" explained from the model's own knowledge.
els.topicForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const topic = els.topicInput.value.trim();
  if (!topic) return;
  const row = li('adding-row', span('spinner', ''), span('', `Preparing “${topic}”…`));
  els.adding.appendChild(row);
  try {
    const added = await client.addTopic(topic);
    els.topicInput.value = '';
    await loadBooks();
    await openBook(added.id);
    void startReading(0);
  } catch (err) {
    toast(describe(err), 'error');
  } finally {
    row.remove();
  }
});

els.pasteDialog.addEventListener('close', () => {
  const text = els.pasteText.value.trim();
  if (els.pasteDialog.returnValue === 'ok' && text) void addSources([{ text, title: els.pasteTitle.value.trim() }]);
});

// ---------- book contents ----------

function show(view: 'empty' | 'book' | 'reader'): void {
  els.empty.hidden = view !== 'empty';
  els.book.hidden = view !== 'book';
  els.reader.hidden = view !== 'reader';
}

async function openBook(id: string): Promise<void> {
  stopReading();
  try {
    book = await client.getBook(id);
  } catch (err) {
    toast(describe(err), 'error');
    return;
  }
  renderBook();
  renderShelf();
  show('book');
}

function renderBook(): void {
  if (!book) return;
  els.bookTitle.textContent = book.title;
  const chapters = new Set(book.parts.map((p) => p.chapter)).size;
  els.bookMeta.textContent = [book.author, `${book.format.toUpperCase()}`, `${chapters} chapter${chapters === 1 ? '' : 's'}`, `${book.parts.length} parts`]
    .filter(Boolean)
    .join(' · ');
  els.genre.value = book.genre;
  renderLevelChoice();
  els.openSource.hidden = !book.link;
  els.read.textContent = book.progress > 0 ? `Continue · part ${book.progress + 1}` : 'Start reading';

  const items: HTMLLIElement[] = [];
  let lastChapter = -1;
  for (const part of book.parts) {
    if (part.chapter !== lastChapter && part.title !== part.chapterTitle) {
      items.push(li('chapter', part.chapterTitle));
    }
    lastChapter = part.chapter;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'part';
    if (part.index === book.progress) button.classList.add('is-current');
    const label = part.title === part.chapterTitle ? part.title : part.title.replace(part.chapterTitle, '').trim() || part.title;
    button.append(
      span('part-n', String(part.index + 1)),
      span('part-title', label),
      span('part-state', part.toured ? 'explained' : part.pages?.length ? 'pages' : ''),
    );
    button.addEventListener('click', () => void startReading(part.index));
    items.push(li('', button));
  }
  els.parts.replaceChildren(...items);
}

els.genre.addEventListener('change', async () => {
  if (!book) return;
  try {
    book = await client.updateBook(book.id, { genre: els.genre.value as Genre });
    await loadBooks();
    toast('Kind changed. Parts explained from now on use it; use “Explain again” for earlier ones.');
  } catch (err) {
    toast(describe(err), 'error');
  }
});
function renderLevelChoice(): void {
  els.bookLevel.replaceChildren(
    new Option(`My level (${LEVEL_LABEL[settings.level]})`, ''),
    ...LEVELS.map((l) => new Option(l.label, l.value)),
  );
  els.bookLevel.value = book?.level ?? '';
}

els.bookLevel.addEventListener('change', async () => {
  if (!book) return;
  try {
    book = await client.updateBook(book.id, { level: els.bookLevel.value as Level | '' });
    renderLevelChoice();
    toast(`This book is now explained for ${LEVEL_LABEL[level()]}.`);
  } catch (err) {
    toast(describe(err), 'error');
  }
});
els.read.addEventListener('click', () => book && void startReading(book.progress));
els.openSource.addEventListener('click', () => book?.link && void openUrl(book.link));
els.remove.addEventListener('click', async () => {
  if (!book || !confirm(`Remove “${book.title}” from the library?`)) return;
  try {
    await client.deleteBook(book.id);
    book = null;
    await loadBooks();
    show('empty');
  } catch (err) {
    toast(describe(err), 'error');
  }
});

// ---------- reading ----------

interface Reading {
  part: number;
  beats: Beat[];
  index: number; // beat on screen, -1 before the first arrives
  streaming: boolean;
  waiting: boolean; // finished speaking and the next beat hasn't arrived yet
  controller: AbortController;
  /** How the model chose to teach this part. */
  approach?: string;
  /** Steps whose quiz has been answered; a step with an open quiz waits for the tap. */
  solved: Set<number>;
}
let reading: Reading | null = null;
let playing = true;
let advanceTimer = 0;
let prefetching: AbortController | null = null;
let history: Turn[] = [];

function stopReading(): void {
  reading?.controller.abort();
  reading = null;
  clearTimeout(advanceTimer);
  speech.stop();
  stopCues();
  overlay.clear();
}

function setStatus(text: string | null): void {
  els.stageStatus.hidden = !text;
  els.stageStatus.textContent = text ?? '';
}

function setPlaying(value: boolean): void {
  playing = value;
  els.play.textContent = value ? '❚❚' : '▶';
  els.play.setAttribute('aria-label', value ? 'Pause' : 'Play');
}

function renderDots(): void {
  if (!reading) return;
  const r = reading;
  const dots = r.beats.map((_, i) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = `beat-dot${i === r.index ? ' is-on' : ''}${i < r.index ? ' is-past' : ''}`;
    const role = r.beats[i].role;
    dot.setAttribute('aria-label', `Step ${i + 1}${role && role in ROLE_TAGS ? `: ${ROLE_TAGS[role]}` : ''}`);
    dot.title = dot.getAttribute('aria-label')!;
    dot.addEventListener('click', () => showBeat(i));
    return dot;
  });
  if (r.streaming) dots.push(span('beat-more', '…') as unknown as HTMLButtonElement);
  els.beats.replaceChildren(...dots);
  els.prev.disabled = r.index <= 0;
  els.next.disabled = r.index >= r.beats.length - 1 && !r.streaming;
}

// The scene's cues happen at their words: this stops the clock that fires them.
let stopCues: () => void = () => {};

/** Fire `cues`' marks at their words: timed against `audio` when there is one, else from now at a reading pace. */
function runCues(cues: CueMarks, audio: HTMLAudioElement | null): void {
  stopCues();
  if (!cues.marks.length) return;
  const fire = (mark: number) => overlay.cue(mark);
  if (!audio) {
    stopCues = playCues(markTimes(cues, null), fire);
    return;
  }
  let stopped = false;
  let stopClock = () => {};
  stopCues = () => {
    stopped = true;
    stopClock();
  };
  void client
    .wordTimes(cues.text, settings.voice || undefined, level())
    .catch(() => null)
    .then((words) => {
      if (!stopped) stopClock = playCues(markTimes(cues, words), fire, audio);
    });
}

/** Say a step's narration (its cue marks removed), with its scene's cues on their words. */
function speak(say: string, done: () => void): void {
  const cues = splitCues(say);
  if (!els.speak.checked) {
    // No voice: give the reader time to read the caption.
    runCues(cues, null);
    advanceTimer = window.setTimeout(done, Math.max(4000, cues.text.split(/\s+/).length * 330));
    return;
  }
  stopCues();
  speech.enqueue(client.ttsUrl(cues.text, settings.voice || undefined, level()), done, (audio) => runCues(cues, audio));
}

// How each step's part in the story is shown above its caption.
const ROLE_TAGS: Record<BeatRole, string> = {
  hook: 'The hook',
  surprise: 'Wait, what?',
  explain: 'How it works',
  analogy: 'Picture this',
  turn: 'Plot twist',
  payoff: 'The payoff',
};

function showCaption(beat: Beat): void {
  const text = stripCues(beat.say);
  if (!beat.role || !(beat.role in ROLE_TAGS)) return void (els.caption.textContent = text);
  const tag = span(`role-tag role-${beat.role}`, ROLE_TAGS[beat.role]);
  els.caption.replaceChildren(tag, document.createTextNode(text));
}

function showBeat(i: number): void {
  const r = reading;
  if (!r || i < 0 || i >= r.beats.length) return;
  clearTimeout(advanceTimer);
  speech.stop();
  stopCues();
  r.index = i;
  r.waiting = false;
  const beat = r.beats[i];
  overlay.render(beat.scene);
  showCaption(beat);
  setStatus(null);
  renderDots();
  if (playing) speak(beat.say, () => afterBeat(r, i));
}

function quizOpen(r: Reading, i: number): boolean {
  const panel = r.beats[i]?.scene?.panel;
  return panel?.type === '3d' && !!panel.quiz && !r.solved.has(i);
}

function afterBeat(r: Reading, i: number): void {
  if (reading !== r || r.index !== i || !playing) return;
  advanceTimer = window.setTimeout(() => {
    if (reading !== r || r.index !== i || !playing) return;
    if (quizOpen(r, i)) {
      setStatus('Tap your answer in the picture');
      return;
    }
    if (i + 1 < r.beats.length) return showBeat(i + 1);
    if (r.streaming) {
      r.waiting = true;
      setStatus('Preparing the next step…');
      return;
    }
    // End of this part: carry on with the next one, like turning the page.
    if (book && r.part + 1 < book.parts.length) {
      setStatus(`Next: ${book.parts[r.part + 1].title}`);
      advanceTimer = window.setTimeout(() => reading === r && playing && void startReading(r.part + 1), 1500);
    } else {
      setStatus('The end of the book.');
      setPlaying(false);
    }
  }, 900);
}

/** `avoid` asks for a new walkthrough that teaches it a different way from that approach. */
async function startReading(n: number, fresh = false, avoid?: string): Promise<void> {
  if (!book) return;
  stopReading();
  history = [];
  const part = book.parts[n];
  const r: Reading = { part: n, beats: [], index: -1, streaming: true, waiting: false, controller: new AbortController(), solved: new Set() };
  reading = r;
  setPlaying(true);
  show('reader');
  els.chapter.textContent = part.chapterTitle;
  els.part.textContent = `Part ${n + 1} of ${book.parts.length}${part.title !== part.chapterTitle ? ` · ${part.title}` : ''}`;
  els.caption.textContent = '';
  els.approach.hidden = true;
  els.watch.hidden = !(book.link && part.start !== undefined);
  els.watch.textContent = `Watch from ${clock(part.start ?? 0)} ↗`;
  els.prevPart.disabled = n === 0;
  els.nextPart.disabled = n >= book.parts.length - 1;
  setStatus(part.toured ? 'Opening…' : part.pages?.length ? 'Reading the pages…' : 'Reading this part…');
  renderDots();
  if (!els.textPane.hidden) void loadText();
  if (book.progress !== n) {
    book.progress = n;
    client.updateBook(book.id, { progress: n }).then(() => loadBooks()).catch(() => {});
  }

  try {
    for await (const ev of client.tour(book.id, n, { fresh, avoid, level: level(), signal: r.controller.signal })) {
      if (reading !== r) return;
      if (ev.type === 'approach') {
        r.approach = ev.text;
        els.approach.textContent = `Explained as ${ev.text}`;
        els.approach.hidden = false;
      } else if (ev.type === 'beat') {
        r.beats.push({ say: ev.say, scene: ev.scene, role: ev.role });
        if (r.index === -1 || r.waiting) showBeat(r.beats.length - 1);
        else renderDots();
      } else if (ev.type === 'error') {
        setStatus(ev.message);
      }
    }
  } catch (err) {
    if (r.controller.signal.aborted) return;
    setStatus(describe(err));
  }
  if (reading !== r) return;
  r.streaming = false;
  part.toured = r.beats.length > 0;
  renderDots();
  if (r.waiting) afterBeat(r, r.index);
  prefetch(n + 1);
}

/** Prepare the next part in the background so it starts instantly. */
function prefetch(n: number): void {
  // Asked even when the part was explained before: that may have been at another level, and a saved one returns at once.
  if (!book || n >= book.parts.length) return;
  prefetching?.abort();
  const controller = new AbortController();
  prefetching = controller;
  const target = book;
  void (async () => {
    try {
      for await (const _ of client.tour(target.id, n, { level: level(), signal: controller.signal })) {
        /* the proxy caches it */
      }
      target.parts[n].toured = true;
    } catch {
      /* it will be generated when opened instead */
    }
  })();
}

/** 754 -> "12:34" */
function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(s >= 3600 ? 2 : 1, '0');
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
}

/** The video link at a given time (YouTube and Vimeo understand t=). */
function linkAt(link: string, seconds: number): string {
  const url = new URL(link);
  if (/youtu\.?be/.test(url.hostname)) url.searchParams.set('t', `${Math.floor(seconds)}s`);
  else if (/vimeo\.com/.test(url.hostname)) url.hash = `t=${Math.floor(seconds)}s`;
  return url.toString();
}

els.watch.addEventListener('click', () => {
  if (!book?.link || !reading) return;
  setPlaying(false);
  clearTimeout(advanceTimer);
  speech.stop();
  void openUrl(linkAt(book.link, book.parts[reading.part].start ?? 0));
});

els.play.addEventListener('click', () => {
  if (!reading) return;
  setPlaying(!playing);
  if (!playing) {
    clearTimeout(advanceTimer);
    speech.stop();
  } else if (reading.index >= 0) {
    showBeat(reading.index);
  }
});
/**
 * A tapped thing's line, or quiz feedback: it can't wait behind the narration, so it cuts in. Afterwards the
 * walkthrough carries on as usual (a step with an open quiz keeps waiting for the right tap).
 */
function sayNow(text: string): void {
  const r = reading;
  speech.stop();
  clearTimeout(advanceTimer);
  const carryOnAfter = () => {
    if (r && reading === r && r.index >= 0 && playing) afterBeat(r, r.index);
  };
  if (els.speak.checked) voiceLine(text, carryOnAfter);
  else carryOnAfter();
}

/** The learner clicked something in the picture: stop talking so they can look. */
function pauseForExploring(): void {
  if (!reading) return;
  setPlaying(false);
  clearTimeout(advanceTimer);
  speech.stop();
  stopCues();
}

/** "Carry on": say this step again from its start, leaving the picture as the learner arranged it. */
function carryOn(): void {
  const r = reading;
  if (!r || r.index < 0) return;
  setPlaying(true);
  setStatus(null);
  speak(r.beats[r.index].say, () => afterBeat(r, r.index));
}

function quizSolved(): void {
  const r = reading;
  if (!r || r.index < 0) return;
  r.solved.add(r.index);
  setStatus(null);
  // Cut off a hint that may still be playing; the praise is said next, and the step moves on once it's heard.
  speech.stop();
  clearTimeout(advanceTimer);
  const i = r.index;
  const started = Date.now();
  const whenQuiet = () => {
    if (reading !== r || r.index !== i) return;
    if (speech.speaking && Date.now() - started < 10_000) advanceTimer = window.setTimeout(whenQuiet, 300);
    else afterBeat(r, i);
  };
  advanceTimer = window.setTimeout(whenQuiet, 400);
}

els.prev.addEventListener('click', () => reading && showBeat(reading.index - 1));
els.next.addEventListener('click', () => reading && showBeat(reading.index + 1));
els.differently.addEventListener('click', () => reading && void startReading(reading.part, true, reading.approach));
els.prevPart.addEventListener('click', () => reading && void startReading(reading.part - 1));
els.nextPart.addEventListener('click', () => reading && void startReading(reading.part + 1));
els.back.addEventListener('click', () => {
  stopReading();
  renderBook();
  show('book');
});
window.addEventListener('keydown', (e) => {
  if (els.reader.hidden || (e.target as HTMLElement).closest('input, textarea, select')) return;
  if (e.key === ' ') {
    e.preventDefault();
    els.play.click();
  } else if (e.key === 'ArrowRight') els.next.click();
  else if (e.key === 'ArrowLeft') els.prev.click();
});
els.speak.addEventListener('change', () => {
  speech.muted = !els.speak.checked;
  if (!els.speak.checked) speech.stop();
  if (reading && playing && reading.index >= 0) showBeat(reading.index);
});

// Original text beside the drawings.
async function loadText(): Promise<void> {
  if (!book || !reading) return;
  const part = book.parts[reading.part];
  if (part.pages?.length) {
    els.textPane.replaceChildren(span('muted', 'This part is scanned pages; the text is read from the images.'));
    return;
  }
  try {
    const text = await client.partText(book.id, reading.part);
    els.textPane.replaceChildren(
      ...text.split(/\n{2,}/).map((para) => {
        const p = document.createElement('p');
        p.textContent = para;
        return p;
      }),
    );
    els.textPane.scrollTop = 0;
  } catch (err) {
    els.textPane.textContent = describe(err);
  }
}
els.textToggle.addEventListener('click', () => {
  els.textPane.hidden = !els.textPane.hidden;
  els.textToggle.setAttribute('aria-pressed', String(!els.textPane.hidden));
  els.textToggle.textContent = els.textPane.hidden ? 'Show text' : 'Hide text';
  if (!els.textPane.hidden) void loadText();
});

// ---------- questions ----------

async function askBook(q: { question?: string; audio?: Blob }): Promise<void> {
  if (!book || !reading) return;
  const r = reading;
  setPlaying(false);
  clearTimeout(advanceTimer);
  speech.stop();
  let question = q.question ?? '';
  let say = '';
  let cues: CueMarks | null = null;
  let answerAudio: HTMLAudioElement | null = null;
  stopCues();
  setStatus(question ? `“${question}”` : 'Listening to your question…');
  try {
    for await (const ev of client.askBook(book.id, { ...q, position: r.part, history, currentScene: overlay.current, level: level() })) {
      if (reading !== r) return;
      if (ev.type === 'transcript') {
        question = ev.text;
        setStatus(`“${ev.text}”`);
      } else if (ev.type === 'say') {
        // The answer is spoken before its scene arrives; keep its audio to time the scene's cues against.
        cues = splitCues(ev.text);
        say = cues.text;
        els.caption.textContent = say;
        if (els.speak.checked) speech.enqueue(client.ttsUrl(say, settings.voice || undefined, level()), undefined, (a) => (answerAudio = a));
      } else if (ev.type === 'scene') {
        if (ev.scene) {
          overlay.render(ev.scene);
          if (cues) runCues(cues, answerAudio);
        }
        setStatus('Press ▶ to carry on reading.');
      } else if (ev.type === 'error') {
        setStatus(ev.message);
      }
    }
    if (question && say) history = [...history, { question, say }].slice(-6);
  } catch (err) {
    setStatus(describe(err));
  }
}

els.ask.addEventListener('submit', (e) => {
  e.preventDefault();
  const question = els.askInput.value.trim();
  if (!question) return;
  els.askInput.value = '';
  void askBook({ question });
});

let recorder: MediaRecorder | null = null;
let recordStart = 0;
els.mic.addEventListener('pointerdown', async () => {
  if (recorder || !reading) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const rec = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      if (performance.now() - recordStart < 400 || !chunks.length) return toast('Hold the button while you speak.');
      void askBook({ audio: new Blob(chunks, { type: rec.mimeType || 'audio/webm' }) });
    };
    recorder = rec;
    recordStart = performance.now();
    speech.stop();
    rec.start();
    els.mic.classList.add('is-recording');
    els.mic.textContent = 'Listening…';
  } catch (err) {
    toast(`Microphone unavailable: ${describe(err)}`, 'error');
  }
});
const stopMic = () => {
  if (!recorder) return;
  recorder.stop();
  recorder = null;
  els.mic.classList.remove('is-recording');
  els.mic.textContent = 'Hold to talk';
};
els.mic.addEventListener('pointerup', stopMic);
els.mic.addEventListener('pointerleave', stopMic);

// ---------- start ----------

async function main(): Promise<void> {
  if (isTauri) {
    settings = await native.getSettings();
  } else {
    const params = new URLSearchParams(location.search);
    settings = {
      ...settings,
      proxyUrl: params.get('proxy') ?? settings.proxyUrl,
      token: params.get('token') ?? '',
      level: (params.get('level') as Level | null) ?? settings.level,
    };
  }
  client.baseUrl = settings.proxyUrl;
  client.token = settings.token;
  els.speak.checked = settings.speak;
  speech.muted = !settings.speak;
  await loadBooks();
  show('empty');
  // Opened for a recording's recap (?book=…), or asked to show one while already open.
  const wanted = new URLSearchParams(location.search).get('book');
  if (wanted) await openBook(wanted);
  if (isTauri) {
    const { listen } = await import('@tauri-apps/api/event');
    await listen<string>('open-book', async (e) => {
      await loadBooks();
      await openBook(e.payload);
    });
    // The level can change from the tray or Settings while a book is open.
    await listen<Settings>('settings-changed', (e) => {
      settings = e.payload;
      if (book) renderLevelChoice();
    });
  }
}

void main();
