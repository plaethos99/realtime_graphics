/**
 * The board: an explainer-video collage on paper. Big words pop in one by one with marker highlights, cut-out
 * sticker cards, numbers that count up, split screens with a stamp, a world map that zooms to its pins, and a
 * timeline. Cues timed to the narration make things appear, highlight, wiggle, or pull the camera in.
 */
import { hasMath, richEl } from './math';
import { colorOf } from './theme';
import type { BoardItem, BoardPanel, Cue3D } from './types';
import { loadWorld, type WorldMap } from './worldmap';

export interface BoardView {
  /** The narration reached cue mark `mark`. */
  cue(mark: number): void;
  dispose(): void;
}

const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const WIDE = new Set<BoardItem['kind']>(['headline', 'split', 'map', 'timeline', 'quote']);
const TILT = [-1.6, 1.2, -0.8, 1.8, -1.2];
const ACTION: Record<string, string> = { focus: 'zoom', draw: 'highlight', glow: 'wiggle' };
const SVG_NS = 'http://www.w3.org/2000/svg';

function div(className: string, text?: string): HTMLDivElement {
  const node = document.createElement('div');
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** Plain text for tooltips and "Tell me about this". */
const plain = (s: string) => s.replace(/==/g, '').replace(/\$/g, '').trim();

/**
 * Text with ==marked== words as marker highlights. `kinetic` wraps every word in its own span so the words
 * can pop in one after another. LaTeX goes through KaTeX instead (no highlights there).
 */
function markup(className: string, text: string, kinetic = false): HTMLElement {
  if (hasMath(text)) return richEl('div', className, text.replace(/==/g, ''));
  const host = div(className);
  let n = 0;
  const words = (parent: HTMLElement, chunk: string) => {
    if (!kinetic) return void parent.append(chunk);
    for (const piece of chunk.split(/(\s+)/)) {
      if (!piece) continue;
      if (/^\s+$/.test(piece)) parent.append(' ');
      else {
        const w = document.createElement('span');
        w.className = 'rtg-word';
        w.style.setProperty('--i', String(n++));
        w.textContent = piece;
        parent.append(w);
      }
    }
  };
  text.split(/==(.+?)==/).forEach((chunk, i) => {
    if (i % 2 === 0) return words(host, chunk);
    const mark = document.createElement('span');
    mark.className = 'rtg-hl';
    words(mark, chunk);
    host.append(mark);
  });
  host.style.setProperty('--words', String(n));
  return host;
}

function sticker(icon: string | undefined, className = 'rtg-sticker'): HTMLElement | null {
  if (!icon || !EMOJI.test(icon)) return null;
  return div(className, icon.trim());
}

/** "$4.2 billion" -> prefix "$", number 4.2 with 1 decimal, suffix " billion". */
function parseStat(value: string) {
  const m = value.match(/-?\d[\d,]*(?:\.\d+)?/);
  if (!m) return null;
  const raw = m[0];
  const n = Number(raw.replace(/,/g, ''));
  const year = /^\d{4}$/.test(raw) && n >= 1000 && n <= 2100;
  if (!Number.isFinite(n) || year) return null;
  return {
    prefix: value.slice(0, m.index),
    suffix: value.slice(m.index! + raw.length),
    n,
    decimals: (raw.split('.')[1] ?? '').length,
    commas: raw.includes(',') || Math.abs(n) >= 10000,
  };
}

interface Built {
  el: HTMLElement;
  /** Parts that can be cue targets on their own (map pins, timeline events). */
  parts: Map<string, Element>;
  /** Runs when the item appears; returns how long its own entrance takes (ms). */
  enter?: () => number;
}

export function createBoard(host: HTMLElement, panel: BoardPanel, animate: boolean): BoardView {
  const cues: Cue3D[] = (panel.cues ?? []).map((c) => ({ ...c, do: ACTION[c.do] ?? c.do }));
  const shownByCue = new Set(cues.filter((c) => c.do === 'show' && c.target).map((c) => c.target!));
  const highlightByCue = new Set(cues.filter((c) => c.do === 'highlight' && c.target).map((c) => c.target!));
  const timers: number[] = [];
  const later = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, animate ? ms : 0));
  let disposed = false;

  const board = div(`rtg-board${animate ? ' rtg-anim' : ''}`);
  const stage = div('rtg-board-stage');
  board.append(stage);
  host.append(board);

  const targets = new Map<string, Element>();
  const owner = new Map<Element, HTMLElement>(); // a pin or event -> the item it belongs to
  const items: { item: BoardItem; built: Built }[] = [];

  // ---- items ----

  const pickable = (el: HTMLElement | SVGElement, name: string, info?: string) => {
    el.dataset.pickName = plain(name).slice(0, 80);
    if (info) el.dataset.pickInfo = info;
  };

  const headline = (item: Extract<BoardItem, { kind: 'headline' }>): Built => {
    const el = markup('rtg-headline', item.text, true);
    if (item.color) el.style.color = colorOf(item.color).stroke;
    pickable(el, item.text, item.info);
    const words = Number(el.style.getPropertyValue('--words') || 0);
    return { el, parts: new Map(), enter: () => words * 90 + 250 };
  };

  const card = (item: Extract<BoardItem, { kind: 'card' }>): Built => {
    const el = div('rtg-bcard');
    const sw = colorOf(item.color, 'yellow');
    el.style.setProperty('--tape', sw.fill);
    const icon = sticker(item.icon);
    if (icon) el.append(icon);
    el.append(markup('rtg-bcard-text', item.text));
    if (item.aside) el.append(div('rtg-aside', item.aside));
    pickable(el, item.text, item.info);
    return { el, parts: new Map() };
  };

  const stat = (item: Extract<BoardItem, { kind: 'stat' }>): Built => {
    const el = div('rtg-stat');
    const num = div('rtg-stat-value', item.value);
    num.style.color = colorOf(item.color, 'red').stroke;
    el.append(num);
    if (item.label) el.append(markup('rtg-stat-label', item.label));
    pickable(el, `${item.value} ${item.label ?? ''}`, item.info);
    const parsed = parseStat(item.value);
    const enter = () => {
      if (!parsed || !animate) return 0;
      const fmt = (v: number) =>
        parsed.prefix +
        (parsed.commas
          ? v.toLocaleString('en-US', { minimumFractionDigits: parsed.decimals, maximumFractionDigits: parsed.decimals })
          : v.toFixed(parsed.decimals)) +
        parsed.suffix;
      const start = performance.now();
      const step = () => {
        if (disposed) return;
        const t = Math.min(1, (performance.now() - start) / 1300);
        num.textContent = fmt(parsed.n * (1 - Math.pow(1 - t, 4)));
        if (t < 1) requestAnimationFrame(step);
        else num.textContent = item.value;
      };
      num.textContent = fmt(0);
      requestAnimationFrame(step);
      return 1300;
    };
    if (parsed && animate) num.textContent = parsed.prefix + '0' + parsed.suffix;
    return { el, parts: new Map(), enter };
  };

  const split = (item: Extract<BoardItem, { kind: 'split' }>): Built => {
    const el = div('rtg-split');
    const side = (s: typeof item.left, which: 'left' | 'right') => {
      const box = div(`rtg-split-side rtg-split-${which}`);
      if (which === 'right') box.style.setProperty('--side', colorOf(item.color, 'blue').fill);
      const icon = sticker(s.icon, 'rtg-sticker rtg-sticker-sm');
      if (icon) box.append(icon);
      box.append(markup('rtg-split-title', s.title));
      for (const line of (s.lines ?? []).slice(0, 4)) box.append(markup('rtg-split-line', line));
      pickable(box, s.title, item.info);
      return box;
    };
    el.append(side(item.left, 'left'), div('rtg-vs', 'vs'), side(item.right, 'right'));
    let stamp: HTMLElement | null = null;
    if (item.verdict) {
      stamp = div('rtg-stamp', item.verdict);
      el.append(stamp);
      el.classList.add('rtg-split-stamped');
    }
    return { el, parts: new Map(), enter: () => (stamp && later(900, () => stamp!.classList.add('rtg-on')), 1100) };
  };

  const quote = (item: Extract<BoardItem, { kind: 'quote' }>): Built => {
    const el = div('rtg-quote');
    el.append(markup('rtg-quote-text', item.text));
    if (item.who) el.append(div('rtg-quote-who', `— ${item.who}`));
    pickable(el, item.who ? `${item.who}'s words` : item.text, item.info);
    return { el, parts: new Map() };
  };

  const timeline = (item: Extract<BoardItem, { kind: 'timeline' }>): Built => {
    const el = div('rtg-timeline');
    el.append(div('rtg-timeline-line'));
    const parts = new Map<string, Element>();
    const events = item.events.slice(0, 8).map((ev, i) => {
      const box = div(`rtg-event ${i % 2 ? 'rtg-event-low' : 'rtg-event-high'}`);
      const icon = sticker(ev.icon, 'rtg-sticker rtg-sticker-sm');
      if (icon) box.append(icon);
      box.append(div('rtg-event-when', ev.when), markup('rtg-event-text', ev.text), div('rtg-event-dot'));
      box.style.setProperty('--c', colorOf(item.color, 'red').stroke);
      pickable(box, `${ev.when}: ${ev.text}`, item.info);
      if (ev.id) parts.set(ev.id, box);
      el.append(box);
      return { box, id: ev.id };
    });
    const enter = () => {
      let k = 0;
      for (const { box, id } of events) if (!(id && shownByCue.has(id))) later(150 + k++ * 380, () => box.classList.add('rtg-on'));
      return 150 + k * 380;
    };
    return { el, parts, enter };
  };

  const map = (item: Extract<BoardItem, { kind: 'map' }>): Built => {
    const el = div('rtg-map');
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'rtg-map-svg');
    svg.setAttribute('role', 'img');
    el.append(svg);
    const parts = new Map<string, Element>();
    const pins = (item.pins ?? []).slice(0, 12);
    // Pin groups exist up front so cues can find them; they're placed once the map data arrives.
    const pinEls = pins.map((pin) => {
      const g = document.createElementNS(SVG_NS, 'g');
      g.setAttribute('class', 'rtg-pin');
      if (pin.id) parts.set(pin.id, g);
      pickable(g, pin.label ?? 'this place', item.info);
      return g;
    });
    let world: WorldMap | null = null;
    let entered = false;
    let view: [number, number, number, number] | null = null;
    let target: [number, number, number, number] | null = null;

    const setView = (v: [number, number, number, number]) => {
      view = v;
      svg.setAttribute('viewBox', v.map((n) => n.toFixed(1)).join(' '));
      // Pins and labels keep the same size on screen whatever the zoom.
      svg.style.setProperty('--u', String(v[2] / 560));
      for (const g of pinEls) {
        const [x, y] = (g as unknown as { _at?: [number, number] })._at ?? [0, 0];
        g.setAttribute('transform', `translate(${x} ${y}) scale(${v[2] / 560})`);
      }
    };

    const fly = (to: [number, number, number, number]) => {
      const from = view ?? to;
      if (!animate) return setView(to);
      const start = performance.now();
      const step = () => {
        if (disposed) return;
        const t = Math.min(1, (performance.now() - start) / 1400);
        const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        setView(from.map((a, i) => a + (to[i] - a) * e) as [number, number, number, number]);
        if (t < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };

    void loadWorld().then((w) => {
      if (disposed) return;
      world = w;
      const highlighted = new Set((item.countries ?? []).map((n) => w.find(n)).filter((c) => c));
      const fill = colorOf(item.color, 'red').solid;
      const land = document.createElementNS(SVG_NS, 'g');
      land.setAttribute('class', 'rtg-land');
      for (const c of w.countries) {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', c.d);
        if (highlighted.has(c)) {
          path.setAttribute('class', 'rtg-country-on');
          path.style.setProperty('--fill', fill);
          pickable(path, c.name, item.info);
        }
        land.append(path);
      }
      svg.append(land);
      // The area that matters: the pins and the shaded countries, with room around them.
      const pts = pins.map((p) => w.project(p.at[0], p.at[1]));
      pinEls.forEach((g, i) => {
        (g as unknown as { _at: [number, number] })._at = pts[i];
        const pin = document.createElementNS(SVG_NS, 'path');
        pin.setAttribute('d', 'M0,0 C-4,-7 -8,-11 -8,-16 A8,8 0 1 1 8,-16 C8,-11 4,-7 0,0 Z');
        pin.setAttribute('class', 'rtg-pin-head');
        const dot = document.createElementNS(SVG_NS, 'circle');
        dot.setAttribute('cx', '0');
        dot.setAttribute('cy', '-16');
        dot.setAttribute('r', '3');
        dot.setAttribute('fill', '#fff');
        g.append(pin, dot);
        if (pins[i].label) {
          const label = document.createElementNS(SVG_NS, 'text');
          label.setAttribute('class', 'rtg-pin-label');
          label.setAttribute('x', '11');
          label.setAttribute('y', '-14');
          label.textContent = pins[i].label!;
          g.append(label);
        }
        svg.append(g);
      });
      let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of pts) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
      for (const c of highlighted) {
        [x0, y0, x1, y1] = [Math.min(x0, c!.box[0]), Math.min(y0, c!.box[1]), Math.max(x1, c!.box[2]), Math.max(y1, c!.box[3])];
      }
      const [wx0, wy0, wx1, wy1] = w.box;
      const whole: [number, number, number, number] = [wx0 - 4, wy0 - 4, wx1 - wx0 + 8, (wx1 - wx0 + 8) / 2];
      whole[1] = (wy0 + wy1) / 2 - whole[3] / 2;
      if (Number.isFinite(x0)) {
        const pad = Math.max(24, (x1 - x0) * 0.25, (y1 - y0) * 0.25);
        let vw = Math.max(110, x1 - x0 + pad * 2, (y1 - y0 + pad * 2) * 2);
        vw = Math.min(vw, whole[2]);
        const vh = vw / 2;
        const cx = Math.max(whole[0] + vw / 2, Math.min((x0 + x1) / 2, whole[0] + whole[2] - vw / 2));
        const cy = (y0 + y1) / 2 + vh * 0.08; // a little extra room above, for the pins' heads
        target = [cx - vw / 2, cy - vh / 2, vw, vh];
      }
      setView(whole);
      if (entered) startMap();
    });

    const startMap = () => {
      if (target) later(500, () => fly(target!));
      let k = 0;
      pins.forEach((p, i) => {
        if (!(p.id && shownByCue.has(p.id))) later(target ? 1700 + k++ * 350 : 300 + k++ * 350, () => pinEls[i].classList.add('rtg-on'));
      });
    };
    const enter = () => {
      entered = true;
      if (world) startMap();
      return target ? 1900 : 600;
    };
    return { el, parts, enter };
  };

  const build = (item: BoardItem): Built | null => {
    switch (item.kind) {
      case 'headline': return headline(item);
      case 'card': return card(item);
      case 'stat': return stat(item);
      case 'split': return split(item);
      case 'quote': return quote(item);
      case 'timeline': return item.events?.length ? timeline(item) : null;
      case 'map': return map(item);
      default: return null;
    }
  };

  // Cards and numbers sit side by side in rows; everything else gets the full width.
  let row: HTMLElement | null = null;
  let tilt = 0;
  for (const item of panel.items ?? []) {
    let built: Built | null = null;
    try {
      built = build(item);
    } catch (err) {
      console.warn('[realtime-graphics] skipped board item', item, err);
    }
    if (!built) continue;
    built.el.classList.add('rtg-bi', `rtg-bi-${item.kind}`);
    if (item.kind === 'card' || item.kind === 'stat' || item.kind === 'quote') {
      built.el.style.setProperty('--tilt', `${TILT[tilt++ % TILT.length]}deg`);
    }
    if (WIDE.has(item.kind)) {
      row = null;
      stage.append(built.el);
    } else {
      if (!row || row.childElementCount >= 3) {
        row = div('rtg-brow');
        stage.append(row);
      }
      row.append(built.el);
    }
    if (item.id) targets.set(item.id, built.el);
    for (const [id, part] of built.parts) {
      targets.set(id, part);
      owner.set(part, built.el);
    }
    items.push({ item, built });
  }

  // ---- appearing, highlights, zoom ----

  const shown = new Set<HTMLElement>();
  const highlight = (el: Element) => el.querySelectorAll('.rtg-hl').forEach((m) => m.classList.add('rtg-hl-on'));

  const reveal = (el: HTMLElement) => {
    if (shown.has(el)) return 0;
    shown.add(el);
    el.classList.add('rtg-on');
    const entry = items.find((i) => i.built.el === el);
    const took = entry?.built.enter?.() ?? 0;
    if (entry && !(entry.item.id && highlightByCue.has(entry.item.id))) later(Math.max(350, took), () => highlight(el));
    return took;
  };

  /** Show a cue target: a pin or an event shows its item first. */
  const showTarget = (t: Element) => {
    const item = owner.get(t);
    if (item) {
      reveal(item);
      t.classList.add('rtg-on');
    } else reveal(t as HTMLElement);
  };

  let zoomed: Element | null = null;
  const zoomTo = (t: Element | null) => {
    zoomed = t;
    if (!t) {
      stage.style.transform = '';
      return;
    }
    const k = board.getBoundingClientRect().width / (board.clientWidth || 1); // the card may be scaled to fit
    const s0 = Number(stage.dataset.s || 1);
    const sr = stage.getBoundingClientRect();
    const r = t.getBoundingClientRect();
    const x = (r.left - sr.left) / k / s0;
    const y = (r.top - sr.top) / k / s0;
    const w = r.width / k / s0;
    const h = r.height / k / s0;
    const W = board.clientWidth;
    const H = board.clientHeight;
    // Always a real push-in (Vox-style), even on wide items whose sides then go off the edge.
    const s = Math.max(1.35, Math.min(2.2, (0.92 * W) / w, (0.85 * H) / h));
    const tx = Math.min(0, Math.max(W - stage.offsetWidth * s, W / 2 - (x + w / 2) * s));
    const ty = Math.min(0, Math.max(H - stage.offsetHeight * s, H / 2 - (y + h / 2) * s));
    stage.dataset.s = String(s);
    stage.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
  };

  const wiggle = (t: Element) => {
    t.classList.remove('rtg-wiggle');
    void (t as HTMLElement).offsetWidth;
    t.classList.add('rtg-wiggle');
    later(900, () => t.classList.remove('rtg-wiggle'));
  };

  const run = (c: Cue3D) => {
    if (c.do === 'overview') return zoomTo(null);
    const t = c.target ? targets.get(c.target) : undefined;
    if (!t) return;
    showTarget(t);
    if (c.do === 'highlight') highlight(t);
    else if (c.do === 'zoom') later(120, () => zoomTo(t));
    else if (c.do === 'wiggle') wiggle(t);
  };

  // Items that no cue waits for come in one after another.
  let at = 150;
  for (const { item, built } of items) {
    if (item.id && shownByCue.has(item.id)) continue;
    later(at, () => {
      const took = reveal(built.el);
      void took;
    });
    at += item.kind === 'headline' ? Math.min(1400, 300 + (Number(built.el.style.getPropertyValue('--words')) || 4) * 90) : 450;
  }
  for (const c of cues) if (c.at <= 0) run(c);

  return {
    cue(mark: number) {
      for (const c of cues) if (c.at === mark) run(c);
    },
    dispose() {
      disposed = true;
      timers.forEach((t) => clearTimeout(t));
      void zoomed;
      board.remove();
    },
  };
}
