import type { WordTime } from './cues';
import type { Scene } from './types';

export interface Turn {
  question: string;
  say: string;
}

export type AskEvent =
  | { type: 'transcript'; text: string }
  | { type: 'say'; text: string }
  | { type: 'scene'; scene: Scene | null }
  | { type: 'warning'; message: string }
  | { type: 'error'; message: string }
  | { type: 'done'; timings: Record<string, number>; mock?: boolean };

/** Who an explanation is for. The proxy adapts words, visuals, maths, humour and voice to it. */
export type Level = 'kindergarten' | 'junior' | 'high' | 'college';

export const LEVELS: { value: Level; label: string }[] = [
  { value: 'kindergarten', label: 'Kindergarten' },
  { value: 'junior', label: 'Junior school' },
  { value: 'high', label: 'High school' },
  { value: 'college', label: 'College' },
];

export interface AskRequest {
  question?: string;
  audio?: Blob;
  screenshot?: Blob;
  history?: Turn[];
  currentScene?: Scene | null;
  /** A recording session in progress: its recent transcript is added as context. */
  sessionId?: string;
  level?: Level;
  signal?: AbortSignal;
}

export interface SessionLine {
  t: number;
  speaker: string;
  text: string;
}

export interface SessionResult {
  title: string;
  say: string;
  scene: Scene | null;
  /** Library id of the saved recording (summary + transcript), for the animated recap. */
  book: string | null;
}

export interface Health {
  ok: boolean;
  mock: boolean;
  stt: boolean;
  model: string;
  voice: string;
  auth: boolean;
}

// ---- books ----

export type Genre = 'technical' | 'selfhelp' | 'fiction' | 'nonfiction' | 'meeting' | 'topic';

export interface BookPart {
  index: number;
  chapter: number;
  chapterTitle: string;
  title: string;
  chars: number;
  pages?: number[];
  /** Seconds into the video, for video transcripts. */
  start?: number;
  toured: boolean;
}

export interface BookSummary {
  id: string;
  title: string;
  author: string;
  format: string;
  genre: Genre;
  filename: string;
  /** The web page or video the book came from. */
  link?: string | null;
  progress: number;
  /** This book's own level; unset means the reader's level from Settings. */
  level?: Level | null;
  chapters: number;
  partCount: number;
  added: number;
}

export interface Book extends Omit<BookSummary, 'partCount'> {
  parts: BookPart[];
}

/** What a walkthrough step does in the story. */
export type BeatRole = 'hook' | 'surprise' | 'explain' | 'analogy' | 'turn' | 'payoff';

export interface Beat {
  say: string;
  scene: Scene | null;
  role?: BeatRole;
}

export type TourEvent =
  /** How the model chose to teach this part ("zoom: from a city down to one cell"). */
  | { type: 'approach'; text: string }
  | ({ type: 'beat'; index: number } & Beat)
  | { type: 'recap'; text: string }
  | { type: 'error'; message: string }
  | { type: 'done'; cached?: boolean; mock?: boolean; timings?: Record<string, number> };

function audioFilename(type: string): string {
  if (type.includes('ogg')) return 'speech.ogg';
  if (type.includes('mp4') || type.includes('aac') || type.includes('m4a')) return 'speech.m4a';
  if (type.includes('wav')) return 'speech.wav';
  if (type.includes('mpeg')) return 'speech.mp3';
  return 'speech.webm';
}

/** One JSON value per line, yielded as each line arrives. */
async function* ndjson<T>(res: Response): AsyncGenerator<T> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) yield JSON.parse(line) as T;
    }
    if (done) break;
  }
  if (buffer.trim()) yield JSON.parse(buffer) as T;
}

/** Error from a failed response, using FastAPI's {"detail": "..."} message when there is one. */
async function failure(res: Response, what: string): Promise<Error> {
  const body = await res.text().catch(() => '');
  try {
    const detail = JSON.parse(body).detail;
    if (typeof detail === 'string') return new Error(detail);
  } catch {
    /* not JSON */
  }
  return new Error(`${what}: HTTP ${res.status} ${body.slice(0, 200)}`);
}

/** Talks to the proxy. Same API for the desktop shell, the Android WebView and the test bench. */
export class ProxyClient {
  constructor(public baseUrl: string, public token = '') {}

  private url(path: string, params: Record<string, string> = {}): string {
    const url = new URL(path, this.baseUrl.replace(/\/*$/, '/'));
    for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
    return url.toString();
  }

  private headers(): Record<string, string> {
    return this.token ? { 'X-App-Token': this.token } : {};
  }

  async health(signal?: AbortSignal): Promise<Health> {
    const res = await fetch(this.url('health'), { headers: this.headers(), signal });
    if (!res.ok) throw new Error(`health: HTTP ${res.status}`);
    return res.json();
  }

  /** Streams events as they arrive: transcript, say (speak it now), scene (draw it), done. */
  async *ask(req: AskRequest): AsyncGenerator<AskEvent> {
    const form = new FormData();
    form.set(
      'payload',
      JSON.stringify({
        question: req.question ?? '',
        history: req.history ?? [],
        current_scene: req.currentScene ?? null,
        session_id: req.sessionId ?? null,
        level: req.level ?? null,
      }),
    );
    if (req.screenshot) form.set('screenshot', req.screenshot, 'screen.jpg');
    if (req.audio) form.set('audio', req.audio, audioFilename(req.audio.type));

    const res = await fetch(this.url('ask'), { method: 'POST', body: form, headers: this.headers(), signal: req.signal });
    if (!res.ok || !res.body) throw await failure(res, 'ask');
    yield* ndjson<AskEvent>(res);
  }

  /** When each word of ttsUrl(text)'s speech starts (seconds), to time a scene's cues to the voice. */
  wordTimes(text: string, voice?: string, level?: Level): Promise<WordTime[]> {
    return this.json(`tts/words?${new URLSearchParams({ text, voice: voice ?? '', level: level ?? '' })}`);
  }

  /** URL of a streamed MP3 for `text`; usable directly as an <audio> src. The level sets the pace (and a child's voice for kindergarten). */
  ttsUrl(text: string, voice?: string, level?: Level): string {
    return this.url('tts', { text, voice: voice ?? '', level: level ?? '', token: this.token });
  }

  // ---- recording sessions (watch mode, meeting mode) ----

  startSession(mode: 'watch' | 'meeting'): Promise<{ id: string; mode: string }> {
    return this.json('sessions', { method: 'POST', body: JSON.stringify({ mode }), headers: { 'Content-Type': 'application/json' } });
  }

  /** One audio chunk; returns the lines transcribed from it. */
  async sessionAudio(id: string, wav: Blob, source: 'mic' | 'system', offset: number): Promise<SessionLine[]> {
    const form = new FormData();
    form.set('audio', wav, 'chunk.wav');
    form.set('source', source);
    form.set('offset', String(offset));
    return (await this.json<{ lines: SessionLine[] }>(`sessions/${id}/audio`, { method: 'POST', body: form })).lines;
  }

  async sessionFrame(id: string, image: Blob, offset: number): Promise<void> {
    const form = new FormData();
    form.set('image', image, 'frame.jpg');
    form.set('offset', String(offset));
    await this.json(`sessions/${id}/frame`, { method: 'POST', body: form });
  }

  finishSession(id: string): Promise<SessionResult> {
    return this.json(`sessions/${id}/finish`, { method: 'POST' });
  }

  // ---- books ----

  private async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(this.url(path), { ...init, headers: { ...this.headers(), ...((init.headers as Record<string, string>) ?? {}) } });
    if (!res.ok) throw await failure(res, path);
    return res.json();
  }

  listBooks(): Promise<BookSummary[]> {
    return this.json('books');
  }

  getBook(id: string): Promise<Book> {
    return this.json(`books/${id}`);
  }

  /** Upload a book file, pasted text, or a link (web page, book file, video). Parsing and genre detection happen on the proxy. */
  addBook(source: File | { text: string; title?: string } | { url: string }): Promise<Book> {
    const form = new FormData();
    if (source instanceof File) {
      form.set('file', source, source.name);
    } else if ('url' in source) {
      form.set('url', source.url);
    } else {
      form.set('text', source.text);
      form.set('title', source.title ?? '');
    }
    return this.json('books', { method: 'POST', body: form });
  }

  /** Any topic or question, explained from the model's own knowledge; kept in the library like a book. */
  addTopic(topic: string, level?: Level): Promise<Book> {
    return this.json('topics', { method: 'POST', body: JSON.stringify({ topic, level: level ?? null }), headers: { 'Content-Type': 'application/json' } });
  }

  /** `level: ''` goes back to the reader's own level. */
  updateBook(id: string, changes: Partial<Pick<Book, 'genre' | 'progress' | 'title' | 'author'>> & { level?: Level | '' }): Promise<Book> {
    return this.json(`books/${id}`, { method: 'PATCH', body: JSON.stringify(changes), headers: { 'Content-Type': 'application/json' } });
  }

  async deleteBook(id: string): Promise<void> {
    await this.json(`books/${id}`, { method: 'DELETE' });
  }

  async partText(id: string, part: number): Promise<string> {
    const res = await fetch(this.url(`books/${id}/parts/${part}/text`), { headers: this.headers() });
    if (!res.ok) throw await failure(res, 'text');
    return res.text();
  }

  /** The narrated walkthrough of one part: beats arrive one by one while the rest is still being written. */
  async *tour(
    id: string,
    part: number,
    opts: { fresh?: boolean; level?: Level; avoid?: string; signal?: AbortSignal } = {},
  ): AsyncGenerator<TourEvent> {
    const params = { fresh: opts.fresh ? 'true' : '', level: opts.level ?? '', avoid: opts.avoid ?? '' };
    const res = await fetch(this.url(`books/${id}/parts/${part}/tour`, params), {
      headers: this.headers(),
      signal: opts.signal,
    });
    if (!res.ok) throw await failure(res, 'tour');
    yield* ndjson<TourEvent>(res);
  }

  /** A question about the book (typed or spoken), answered from the parts read so far. */
  async *askBook(id: string, req: AskRequest & { position: number }): AsyncGenerator<AskEvent> {
    const form = new FormData();
    form.set(
      'payload',
      JSON.stringify({
        question: req.question ?? '',
        history: req.history ?? [],
        current_scene: req.currentScene ?? null,
        position: req.position,
        level: req.level ?? null,
      }),
    );
    if (req.audio) form.set('audio', req.audio, audioFilename(req.audio.type));
    const res = await fetch(this.url(`books/${id}/ask`), { method: 'POST', body: form, headers: this.headers(), signal: req.signal });
    if (!res.ok || !res.body) throw await failure(res, 'ask');
    yield* ndjson<AskEvent>(res);
  }
}

/** Plays spoken lines one after another. */
export class SpeechQueue {
  private queue: { url: string; done?: () => void; started?: (audio: HTMLAudioElement) => void }[] = [];
  private audio: HTMLAudioElement | null = null;
  muted = false;

  /**
   * `done` runs when this line finishes (or fails, or speech is muted); not when stop() cuts it off.
   * `started` gets the line's audio element when it begins playing, to time things to it.
   */
  enqueue(url: string, done?: () => void, started?: (audio: HTMLAudioElement) => void): void {
    if (this.muted) {
      if (done) setTimeout(done, 0);
      return;
    }
    this.queue.push({ url, done, started });
    if (!this.audio) this.next();
  }

  get speaking(): boolean {
    return !!this.audio;
  }

  stop(): void {
    this.queue = [];
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
    }
    this.audio = null;
  }

  private next(): void {
    const item = this.queue.shift();
    if (!item) {
      this.audio = null;
      return;
    }
    const audio = new Audio(item.url);
    this.audio = audio;
    const finish = () => {
      if (this.audio !== audio) return;
      item.done?.();
      this.next();
    };
    audio.onended = audio.onerror = finish;
    audio.play().catch(finish);
    item.started?.(audio);
  }
}
