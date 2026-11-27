import rough from 'roughjs';
import * as THREE from 'three';
import { setRichText } from './math';
import { drawPlot } from './plot';
import { SVG_NS } from './svg';
import { colorOf } from './theme';
import type { Inset3D, Note3D, Vec3 } from './types';

/**
 * The hand-drawn 2D layer over a 3D view: circles around objects, curved arrows between them and handwritten
 * notes beside them. Each frame they're re-placed from where their objects are on screen, so they stay on them as
 * the camera moves. Marks waiting for a cue stay hidden until draw(id).
 */

type Anchor = THREE.Object3D | THREE.Vector3 | null;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Mark {
  note: Note3D;
  seed: number;
  shown: boolean;
  start: number;
  g: SVGGElement;
  text?: HTMLDivElement;
  key: string;
}

const DRAW_MS = 750;

export function createMarks(
  host: HTMLElement,
  camera: THREE.Camera,
  resolve: (ref: string | Vec3 | undefined) => Anchor,
  notes: Note3D[],
  hidden: Set<string>,
  animate: boolean,
) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'rtg-marks');
  host.appendChild(svg);
  const rc = rough.svg(svg);
  const now = () => performance.now();

  const marks: Mark[] = notes.map((note, i) => {
    const g = document.createElementNS(SVG_NS, 'g');
    svg.appendChild(g);
    let text: HTMLDivElement | undefined;
    if (note.text) {
      text = document.createElement('div');
      text.className = `rtg-note rtg-note-${note.kind}`;
      text.style.color = colorOf(note.color ?? 'red').stroke;
      setRichText(text, note.text);
      host.appendChild(text);
    }
    const shown = !(note.id && hidden.has(note.id));
    // Marks shown from the start draw on one after another, once the scene has popped in.
    return { note, seed: 7 + i * 13, shown, start: now() + (animate ? 500 + i * 280 : -DRAW_MS), g, text, key: '' };
  });

  const projected = new THREE.Vector3();
  function toScreen(v: THREE.Vector3): [number, number] | null {
    projected.copy(v).project(camera);
    if (projected.z > 1) return null;
    return [((projected.x + 1) / 2) * host.clientWidth, ((1 - projected.y) / 2) * host.clientHeight];
  }

  const box = new THREE.Box3();
  function rectOf(anchor: Anchor): Rect | null {
    if (!anchor) return null;
    if (anchor instanceof THREE.Vector3) {
      const p = toScreen(anchor);
      return p ? { x: p[0], y: p[1], w: 0, h: 0 } : null;
    }
    if (!anchor.visible) return null;
    box.setFromObject(anchor);
    if (box.isEmpty()) return null;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      const p = toScreen(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
      if (!p) return null;
      x0 = Math.min(x0, p[0]);
      y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]);
      y1 = Math.max(y1, p[1]);
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  const centre = (r: Rect): [number, number] => [r.x + r.w / 2, r.y + r.h / 2];

  /** Draw-on progress: strokes are pathLength 1, so the dash pattern reveals them from start to end. */
  function reveal(g: SVGGElement, p: number): void {
    for (const path of g.querySelectorAll('path')) {
      path.setAttribute('pathLength', '1');
      path.setAttribute('stroke-dasharray', p >= 1 ? 'none' : `${p} 1.01`);
    }
  }

  /**
   * Put a handwritten text at (x, y), or, if that would land on the corner graph, on the other side of its
   * anchor (`flipX`) or below it (`belowY`).
   */
  function place(text: HTMLDivElement | undefined, x: number, y: number, opacity: number, flipX?: number, belowY?: number): void {
    if (!text) return;
    const w = host.clientWidth;
    const h = host.clientHeight;
    const tw = text.offsetWidth;
    const th = text.offsetHeight;
    const inset = host.querySelector<HTMLElement>('.rtg-inset');
    const clampX = (v: number) => Math.max(4, Math.min(v, w - tw - 4));
    const clampY = (v: number) => Math.max(4, Math.min(v, h - th - 4));
    const hits = (px: number, py: number) =>
      !!inset &&
      px < inset.offsetLeft + inset.offsetWidth &&
      px + tw > inset.offsetLeft &&
      py < inset.offsetTop + inset.offsetHeight &&
      py + th > inset.offsetTop;
    const spots: [number, number][] = [[clampX(x), clampY(y)]];
    if (flipX !== undefined) spots.push([clampX(flipX - tw), clampY(y)]);
    if (belowY !== undefined) spots.push([clampX(x - tw / 2), clampY(belowY)]);
    const [left, top] = spots.find(([px, py]) => !hits(px, py)) ?? spots[0];
    text.style.left = `${left}px`;
    text.style.top = `${top}px`;
    text.style.opacity = String(opacity);
  }

  function drawMark(m: Mark, p: number): void {
    const { note } = m;
    const stroke = colorOf(note.color ?? 'red').stroke;
    const opts = { seed: m.seed, roughness: 1.3, bowing: 1.2, stroke, strokeWidth: 2.4 };
    if (note.kind === 'ring') {
      const r = rectOf(resolve(note.at));
      if (!r) return hide(m);
      const [cx, cy] = centre(r);
      const key = `${Math.round(cx)},${Math.round(cy)},${Math.round(r.w)},${Math.round(r.h)}`;
      if (key !== m.key) {
        m.g.replaceChildren(rc.ellipse(cx, cy, r.w * 1.2 + 22, r.h * 1.2 + 22, opts));
        m.key = key;
      }
      m.g.style.display = '';
      reveal(m.g, p);
      place(m.text, cx + r.w * 0.6 + 14, cy - r.h * 0.6 - 10, p, cx - r.w * 0.6 - 14, cy + r.h * 0.6 + 14);
      return;
    }
    if (note.kind === 'arrow') {
      const a = rectOf(resolve(note.from));
      const b = rectOf(resolve(note.to));
      if (!a || !b) return hide(m);
      let [x0, y0] = centre(a);
      let [x1, y1] = centre(b);
      const len = Math.hypot(x1 - x0, y1 - y0) || 1;
      const ux = (x1 - x0) / len;
      const uy = (y1 - y0) / len;
      // Stop short of the objects themselves, so the arrow points at them rather than through them.
      const trim0 = Math.min(Math.max(a.w, a.h) * 0.45, len * 0.3);
      const trim1 = Math.min(Math.max(b.w, b.h) * 0.45 + 6, len * 0.3);
      x0 += ux * trim0;
      y0 += uy * trim0;
      x1 -= ux * trim1;
      y1 -= uy * trim1;
      const bend = len * 0.16;
      const cx = (x0 + x1) / 2 - uy * bend;
      const cy = (y0 + y1) / 2 + ux * bend;
      const key = [x0, y0, x1, y1].map(Math.round).join(',');
      if (key !== m.key) {
        const angle = Math.atan2(y1 - cy, x1 - cx);
        const head = (side: number): [number, number] => [x1 - 13 * Math.cos(angle + side * 0.45), y1 - 13 * Math.sin(angle + side * 0.45)];
        m.g.replaceChildren(
          rc.curve([[x0, y0], [cx, cy], [x1, y1]], opts),
          rc.linearPath([head(1), [x1, y1], head(-1)], opts),
        );
        m.key = key;
      }
      m.g.style.display = '';
      reveal(m.g, p);
      place(m.text, cx + 8, cy - 12, p);
      return;
    }
    // A handwritten note beside its anchor.
    const r = rectOf(resolve(note.at));
    if (!r) return hide(m);
    m.g.style.display = 'none';
    place(m.text, r.x + r.w + 10, r.y - 6, p, r.x - 10, r.y + r.h + 8);
  }

  function hide(m: Mark): void {
    m.g.style.display = 'none';
    if (m.text) m.text.style.opacity = '0';
  }

  return {
    /** Re-place every mark for the current camera; called each frame. */
    update(): void {
      const t = now();
      for (const m of marks) {
        if (!m.shown || t < m.start) {
          hide(m);
          continue;
        }
        drawMark(m, Math.min(1, (t - m.start) / DRAW_MS));
      }
    },
    /** A cue: draw this mark on now. */
    draw(id: string | undefined): void {
      for (const m of marks) {
        if (m.note.id !== id || m.shown) continue;
        m.shown = true;
        m.start = now();
      }
    },
    dispose(): void {
      svg.remove();
      for (const m of marks) m.text?.remove();
    },
  };
}

/** A small graph in a corner of the 3D view. */
export function createInset(inset: Inset3D, animate: boolean): HTMLDivElement {
  const box = document.createElement('div');
  box.className = 'rtg-inset';
  if (inset.title) {
    const title = document.createElement('div');
    title.className = 'rtg-inset-title';
    setRichText(title, inset.title);
    box.appendChild(title);
  }
  box.appendChild(drawPlot(inset.plot, animate));
  return box;
}
