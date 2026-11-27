import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Quiz3D } from './types';

/**
 * Clicking and tapping things in a picture. 3D objects glow and show their name on hover; a click opens a small
 * menu (tell me about this, look inside, take it apart, make it move, carry on). Small children get tap-and-hear
 * instead of a menu, and quizzes are answered by tapping the right object. Diagram boxes and graph points are
 * clickable too (attachExplore2D).
 */

/** What the page hosting a picture does when the learner explores it. All optional. */
export interface ExploreHooks {
  /** Explain something in the picture ("Tell me about this"). */
  onAsk?: (question: string) => void;
  /** Say a short line aloud: what a tapped thing is, or quiz feedback. */
  onSay?: (text: string) => void;
  /** The learner opened a menu: pause the narration. */
  onPause?: () => void;
  /** When set, menus offer "Carry on", which calls this. */
  onResume?: () => void;
  /** A quiz was answered correctly. */
  onSolved?: () => void;
  /** Small children: a tap says what it is and makes it move, with no menu. */
  simple?: () => boolean;
}

/** Kept on each pickable object's userData.pick by the 3D view. */
export interface PickInfo {
  id?: string;
  name: string;
  info?: string;
  motion?: string;
  /** Arrows and the like: no motion, nothing to take apart. */
  still?: boolean;
}

export interface StageView {
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  content: THREE.Group;
}

const MOTIONS = new Set(['spin', 'pulse', 'bob', 'drive', 'orbit', 'swing']);

function div(className: string, text?: string): HTMLDivElement {
  const node = document.createElement('div');
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

/** Plain words for a label that may hold LaTeX ("$F = ma$" → "F = ma"). */
export function plainName(text: string): string {
  return text.replace(/\$+/g, '').replace(/\\[a-zA-Z]+/g, '').replace(/[{}]/g, '').trim();
}

// ---------- menu and hover tag, shared by the 3D and 2D explorers ----------

interface Action {
  label: string;
  run: () => void;
  primary?: boolean;
}

class Popups {
  private tip = div('rtg-explore-tip');
  private menu: HTMLDivElement | null = null;

  constructor(private readonly host: HTMLElement) {
    this.tip.hidden = true;
    host.appendChild(this.tip);
  }

  /** Host-local CSS pixels for a pointer position; the card may be scaled down on small screens. */
  local(clientX: number, clientY: number): [number, number] {
    const rect = this.host.getBoundingClientRect();
    const scale = rect.width / Math.max(1, this.host.offsetWidth) || 1;
    return [(clientX - rect.left) / scale, (clientY - rect.top) / scale];
  }

  showTip(text: string, clientX: number, clientY: number): void {
    const [x, y] = this.local(clientX, clientY);
    this.tip.textContent = text;
    this.tip.hidden = false;
    this.tip.style.left = `${Math.min(x + 14, this.host.offsetWidth - this.tip.offsetWidth - 4)}px`;
    this.tip.style.top = `${Math.max(4, y - 30)}px`;
  }

  hideTip(): void {
    this.tip.hidden = true;
  }

  get open(): boolean {
    return !!this.menu;
  }

  openMenu(clientX: number, clientY: number, title: string, info: string | undefined, actions: Action[]): void {
    this.closeMenu();
    this.hideTip();
    const menu = div('rtg-explore-menu');
    const head = div('rtg-explore-head');
    head.appendChild(div('rtg-explore-title', title));
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'rtg-close';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', () => this.closeMenu());
    head.appendChild(close);
    menu.appendChild(head);
    if (info) menu.appendChild(div('rtg-explore-info', info));
    for (const action of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `rtg-btn${action.primary ? ' rtg-btn-primary' : ''}`;
      button.textContent = action.label;
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        action.run();
      });
      menu.appendChild(button);
    }
    // Stop clicks inside the menu from reaching whatever is under it.
    menu.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.host.appendChild(menu);
    this.menu = menu;
    const [x, y] = this.local(clientX, clientY);
    const left = Math.max(6, Math.min(x + 10, this.host.offsetWidth - menu.offsetWidth - 6));
    const top = Math.max(6, Math.min(y - 10, this.host.offsetHeight - menu.offsetHeight - 6));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  closeMenu(): void {
    this.menu?.remove();
    this.menu = null;
  }

  /** A little burst of dots where the learner tapped the right answer. */
  sparkle(clientX: number, clientY: number): void {
    const [x, y] = this.local(clientX, clientY);
    const colors = ['#e5484d', '#f6c343', '#4cac69', '#4f86df', '#946fd9'];
    for (let i = 0; i < 14; i++) {
      const dot = div('rtg-sparkle');
      const angle = (i / 14) * Math.PI * 2;
      dot.style.left = `${x}px`;
      dot.style.top = `${y}px`;
      dot.style.background = colors[i % colors.length];
      dot.style.setProperty('--dx', `${Math.cos(angle) * 60}px`);
      dot.style.setProperty('--dy', `${Math.sin(angle) * 60}px`);
      this.host.appendChild(dot);
      setTimeout(() => dot.remove(), 800);
    }
  }

  dispose(): void {
    this.closeMenu();
    this.tip.remove();
  }
}

// ---------- 3D ----------

interface Tween {
  start: number;
  duration: number;
  step: (k: number) => void;
}

interface Moving {
  kind: string;
  t: number;
  until: number;
  base: { position: THREE.Vector3; rotation: THREE.Euler; scale: THREE.Vector3 };
  size: number;
  center: THREE.Vector3;
}

const ease = (k: number) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);

/** A double "lub-dub" for pulsing things. */
function heartbeat(t: number): number {
  const p = (t * 1.1) % 1;
  return Math.exp(-(((p - 0.1) / 0.05) ** 2)) + 0.6 * Math.exp(-(((p - 0.32) / 0.05) ** 2));
}

/** Makes a 3D view explorable. `update` runs every frame; the view calls `dispose` with its own. */
export function attachExplore3D(view: StageView, quiz: Quiz3D | undefined, hooks: ExploreHooks) {
  const { host, canvas, camera, controls, content } = view;
  const popups = new Popups(host);
  const raycaster = new THREE.Raycaster();
  const glow = new Map<THREE.MeshStandardMaterial, { color: THREE.Color; intensity: number }>();
  const tweens: Tween[] = [];
  const moving = new Map<THREE.Object3D, Moving>();
  const apart = new Map<THREE.Object3D, Map<THREE.Object3D, THREE.Vector3>>(); // original positions of moved parts
  const opened = new Map<THREE.MeshStandardMaterial, { opacity: number; transparent: boolean; depthWrite: boolean }>();
  let hovered: THREE.Object3D | null = null;
  let solved = !quiz;

  let banner: HTMLDivElement | null = null;
  if (quiz) {
    banner = div('rtg-quiz', quiz.ask);
    host.appendChild(banner);
  }

  const pickInfo = (node: THREE.Object3D) => node.userData.pick as PickInfo;
  /** Hidden until a cue shows it: not clickable either. */
  const shown = (o: THREE.Object3D) => {
    for (let n: THREE.Object3D | null = o; n && n !== content; n = n.parent) if (!n.visible) return false;
    return true;
  };
  const home = { position: camera.position.clone(), target: controls.target.clone() };
  const kidsOf = (node: THREE.Object3D) => node.children.filter((c) => c.userData.pick);

  /** The parts that "Take it apart" moves: child objects, or the pieces of a ready-made model. */
  function partsOf(node: THREE.Object3D): THREE.Object3D[] {
    const kids = kidsOf(node);
    if (kids.length >= 2) return kids;
    const inner = node.userData.model ? node.children[0] : null;
    return inner && inner.children.length >= 2 ? inner.children : [];
  }

  /** Objects that sit inside this one: its child objects, or smaller objects whose middle is within its bounds. */
  function insideOf(node: THREE.Object3D): THREE.Object3D[] {
    const kids = kidsOf(node);
    if (kids.length) return kids;
    const box = new THREE.Box3().setFromObject(node);
    const size = box.getSize(new THREE.Vector3()).length();
    const out: THREE.Object3D[] = [];
    content.traverse((o) => {
      if (o === node || !o.userData.pick || pickInfo(o).still) return;
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === node) return;
      for (let p: THREE.Object3D | null = node; p; p = p.parent) if (p === o) return;
      const b = new THREE.Box3().setFromObject(o);
      if (box.containsPoint(b.getCenter(new THREE.Vector3())) && b.getSize(new THREE.Vector3()).length() < size * 0.8) out.push(o);
    });
    return out;
  }

  function pickAt(clientX: number, clientY: number): { node: THREE.Object3D; part?: string } | null {
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    let shell: { node: THREE.Object3D; part?: string } | null = null;
    for (const hit of raycaster.intersectObjects(content.children, true)) {
      const mesh = hit.object as THREE.Mesh;
      if (!mesh.isMesh || !shown(mesh)) continue;
      let part: string | undefined;
      for (let n: THREE.Object3D | null = mesh; n && n !== content; n = n.parent) {
        if (!part && n.userData.part) part = n.userData.part;
        if (n.userData.pick) {
          // An opened shell lets clicks through to what's inside; it's only picked when nothing else is there.
          if (opened.has(mesh.material as THREE.MeshStandardMaterial)) shell ??= { node: n, part };
          else return { node: n, part };
          break;
        }
      }
    }
    return shell;
  }

  function materials(node: THREE.Object3D): THREE.MeshStandardMaterial[] {
    const out: THREE.MeshStandardMaterial[] = [];
    node.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (m && 'emissive' in m) out.push(m);
    });
    return out;
  }

  function setHover(node: THREE.Object3D | null): void {
    if (node === hovered) return;
    for (const [m, was] of glow) {
      m.emissive.copy(was.color);
      m.emissiveIntensity = was.intensity;
    }
    glow.clear();
    hovered = node;
    canvas.style.cursor = node ? 'pointer' : '';
    if (!node) return;
    for (const m of materials(node)) {
      glow.set(m, { color: m.emissive.clone(), intensity: m.emissiveIntensity });
      m.emissive.set('#ffb340');
      m.emissiveIntensity = 0.32;
    }
  }

  function tween(duration: number, step: (k: number) => void): void {
    tweens.push({ start: performance.now(), duration, step });
  }

  function flyTo(node: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(node);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const distance = Math.max(box.getSize(new THREE.Vector3()).length() * 1.5, 1.5);
    const fromPos = camera.position.clone();
    const fromTarget = controls.target.clone();
    const toPos = center.clone().add(fromPos.clone().sub(fromTarget).normalize().multiplyScalar(distance));
    controls.autoRotate = false;
    tween(700, (k) => {
      camera.position.lerpVectors(fromPos, toPos, k);
      controls.target.lerpVectors(fromTarget, center, k);
    });
  }

  /** Back to the whole scene, as it was framed at the start. */
  function overview(): void {
    const fromPos = camera.position.clone();
    const fromTarget = controls.target.clone();
    tween(700, (k) => {
      camera.position.lerpVectors(fromPos, home.position, ease(k));
      controls.target.lerpVectors(fromTarget, home.target, ease(k));
    });
  }

  /** Light it up for a moment (a cue), without disturbing the hover glow. */
  function flash(node: THREE.Object3D): void {
    const lit = materials(node).map((m) => ({ m, color: m.emissive.clone(), intensity: m.emissiveIntensity }));
    tween(1300, (k) => {
      for (const { m, color, intensity } of lit) {
        if (k >= 1) {
          m.emissive.copy(color);
          m.emissiveIntensity = intensity;
        } else {
          m.emissive.set('#ffd27a');
          m.emissiveIntensity = Math.sin(k * Math.PI) * 0.6;
        }
      }
    });
  }

  function bounce(node: THREE.Object3D): void {
    const base = node.scale.clone();
    tween(520, (k) => node.scale.copy(base).multiplyScalar(1 + Math.sin(k * Math.PI) * 0.22));
  }

  function wobble(node: THREE.Object3D): void {
    const base = node.rotation.z;
    tween(500, (k) => (node.rotation.z = base + Math.sin(k * Math.PI * 4) * 0.12 * (1 - k)));
  }

  function motionOf(node: THREE.Object3D): string {
    const m = pickInfo(node).motion;
    return m && MOTIONS.has(m) ? m : 'spin';
  }

  function startMoving(node: THREE.Object3D, seconds = Infinity): void {
    if (moving.has(node)) return;
    content.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(node);
    const all = new THREE.Box3().setFromObject(content);
    moving.set(node, {
      kind: motionOf(node),
      t: 0,
      until: seconds,
      base: { position: node.position.clone(), rotation: node.rotation.clone(), scale: node.scale.clone() },
      size: Math.max(0.5, box.getSize(new THREE.Vector3()).length() / 2),
      center: node.parent ? node.parent.worldToLocal(all.getCenter(new THREE.Vector3())) : new THREE.Vector3(),
    });
  }

  function stopMoving(node: THREE.Object3D): void {
    const m = moving.get(node);
    if (!m) return;
    node.position.copy(m.base.position);
    node.rotation.copy(m.base.rotation);
    node.scale.copy(m.base.scale);
    moving.delete(node);
  }

  function toggleApart(node: THREE.Object3D): void {
    const parts = partsOf(node);
    const saved = apart.get(node);
    if (saved) {
      apart.delete(node);
      for (const [part, original] of saved) {
        const from = part.position.clone();
        tween(450, (k) => part.position.lerpVectors(from, original, ease(k)));
      }
      return;
    }
    const centroid = new THREE.Vector3();
    for (const p of parts) centroid.add(p.position);
    centroid.divideScalar(parts.length);
    const reach = Math.max(0.3, ...parts.map((p) => p.position.distanceTo(centroid)));
    const originals = new Map<THREE.Object3D, THREE.Vector3>();
    parts.forEach((part, i) => {
      originals.set(part, part.position.clone());
      const away = part.position.clone().sub(centroid);
      // Parts sitting at the middle still need somewhere to go: fan them out around it.
      if (away.length() < reach * 0.15) away.set(Math.cos(i * 2.4), 0.6, Math.sin(i * 2.4)).multiplyScalar(reach * 0.5);
      const to = part.position.clone().add(away.multiplyScalar(0.9));
      const from = part.position.clone();
      tween(500, (k) => part.position.lerpVectors(from, to, ease(k)));
    });
    apart.set(node, originals);
  }

  /** The object's own materials, not those of child objects (which stay solid when it's opened). */
  function ownMaterials(node: THREE.Object3D): THREE.MeshStandardMaterial[] {
    const out: THREE.MeshStandardMaterial[] = [];
    const visit = (o: THREE.Object3D) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (m && 'emissive' in m) out.push(m);
      for (const c of o.children) if (!c.userData.pick) visit(c);
    };
    visit(node);
    return out;
  }

  const isOpen = (node: THREE.Object3D) => ownMaterials(node).some((m) => opened.has(m));

  function toggleInside(node: THREE.Object3D): void {
    const open = isOpen(node);
    for (const material of ownMaterials(node)) {
      const was = opened.get(material);
      if (open && was) {
        Object.assign(material, was);
        opened.delete(material);
      } else if (!open && !was) {
        opened.set(material, { opacity: material.opacity, transparent: material.transparent, depthWrite: material.depthWrite });
        Object.assign(material, { opacity: 0.14, transparent: true, depthWrite: false });
      }
      material.needsUpdate = true;
    }
  }

  function describe(node: THREE.Object3D, part?: string): string {
    const name = pickInfo(node).name;
    return part && part !== name ? `${part} (${name})` : name;
  }

  function answerQuiz(node: THREE.Object3D, clientX: number, clientY: number): void {
    if (!quiz || !banner) return;
    const ids = new Set(quiz.answer);
    let right = false;
    for (let n: THREE.Object3D | null = node; n && n !== content; n = n.parent) if (ids.has(pickInfo(n)?.id ?? '')) right = true;
    if (right) {
      solved = true;
      const praise = quiz.praise || 'Yes! You found it!';
      banner.textContent = praise;
      banner.classList.add('is-solved');
      popups.sparkle(clientX, clientY);
      bounce(node);
      // Solved first, so the page can stop a hint that's still playing before the praise is said.
      hooks.onSolved?.();
      hooks.onSay?.(praise);
    } else {
      const hint = quiz.hint || 'Not that one. Try again!';
      banner.textContent = `${quiz.ask} ${hint}`;
      banner.classList.remove('is-wrong');
      void banner.offsetWidth; // restart the shake
      banner.classList.add('is-wrong');
      wobble(node);
      hooks.onSay?.(hint);
    }
  }

  function openMenu(node: THREE.Object3D, part: string | undefined, clientX: number, clientY: number): void {
    const info = pickInfo(node);
    const label = describe(node, part);
    const actions: Action[] = [];
    if (hooks.onAsk) {
      actions.push({
        label: 'Tell me about this',
        primary: true,
        run: () => {
          popups.closeMenu();
          flyTo(node);
          hooks.onAsk?.(`Tell me about this: ${label}.`);
        },
      });
    }
    if (!info.still && (isOpen(node) || insideOf(node).length)) {
      actions.push({ label: isOpen(node) ? 'Close it up' : 'Look inside', run: () => (toggleInside(node), popups.closeMenu()) });
    }
    if (!info.still && partsOf(node).length >= 2) {
      actions.push({ label: apart.has(node) ? 'Put it back' : 'Take it apart', run: () => (toggleApart(node), popups.closeMenu()) });
    }
    if (!info.still) {
      const label = moving.has(node) ? 'Stop' : info.motion && MOTIONS.has(info.motion) ? 'Make it move' : 'Spin it';
      actions.push({ label, run: () => ((moving.has(node) ? stopMoving(node) : startMoving(node)), popups.closeMenu()) });
    }
    if (hooks.onResume) actions.push({ label: 'Carry on ▶', run: () => (popups.closeMenu(), hooks.onResume?.()) });
    popups.openMenu(clientX, clientY, label, info.info, actions);
    hooks.onPause?.();
  }

  // ---- pointer handling: a click is a press and release without dragging (dragging turns the view) ----

  let down: { x: number; y: number; t: number } | null = null;
  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch' || down) return;
    const hit = pickAt(e.clientX, e.clientY);
    setHover(hit?.node ?? null);
    if (hit) popups.showTip(describe(hit.node, hit.part), e.clientX, e.clientY);
    else popups.hideTip();
  };
  const onDown = (e: PointerEvent) => {
    down = { x: e.clientX, y: e.clientY, t: performance.now() };
  };
  const onUp = (e: PointerEvent) => {
    const start = down;
    down = null;
    if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6 || performance.now() - start.t > 600) return;
    const hit = pickAt(e.clientX, e.clientY);
    if (!hit) {
      popups.closeMenu();
      return;
    }
    if (!solved) return answerQuiz(hit.node, e.clientX, e.clientY);
    if (hooks.simple?.()) {
      // Tap and hear: say what it is, bounce, and move for a moment.
      const info = pickInfo(hit.node);
      bounce(hit.node);
      if (!info.still) startMoving(hit.node, 3);
      hooks.onSay?.(info.info || `This is ${describe(hit.node, hit.part)}!`);
      return;
    }
    openMenu(hit.node, hit.part, e.clientX, e.clientY);
  };
  const onLeave = () => {
    setHover(null);
    popups.hideTip();
  };
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointerleave', onLeave);

  return {
    /** A cue from the narration acting on an object (or the whole view for "overview"). */
    act(action: string, node: THREE.Object3D | null): void {
      if (action === 'overview') return overview();
      if (!node) return;
      switch (action) {
        case 'show':
          if (!node.visible) {
            node.visible = true;
            bounce(node);
          }
          break;
        case 'focus':
          flyTo(node);
          break;
        case 'move':
          if (!pickInfo(node)?.still) startMoving(node);
          break;
        case 'inside':
          if (!isOpen(node)) toggleInside(node);
          break;
        case 'apart':
          if (!apart.has(node) && partsOf(node).length >= 2) toggleApart(node);
          break;
        case 'glow':
          flash(node);
          break;
      }
    },
    update(dt: number): void {
      const now = performance.now();
      for (let i = tweens.length - 1; i >= 0; i--) {
        const tw = tweens[i];
        const k = Math.min(1, (now - tw.start) / tw.duration);
        tw.step(k);
        if (k >= 1) tweens.splice(i, 1);
      }
      for (const [node, m] of moving) {
        m.t += dt;
        if (m.t > m.until) {
          stopMoving(node);
          continue;
        }
        const { base } = m;
        switch (m.kind) {
          case 'pulse':
            node.scale.copy(base.scale).multiplyScalar(1 + 0.14 * heartbeat(m.t));
            break;
          case 'bob':
            node.position.y = base.position.y + Math.abs(Math.sin(m.t * 3)) * 0.35 * m.size;
            break;
          case 'drive': {
            const along = new THREE.Vector3(1, 0, 0).applyEuler(base.rotation);
            node.position.copy(base.position).addScaledVector(along, Math.sin(m.t * 1.3) * 0.9 * m.size);
            break;
          }
          case 'orbit': {
            const offset = base.position.clone().sub(m.center).applyAxisAngle(new THREE.Vector3(0, 1, 0), m.t * 0.8);
            node.position.copy(m.center).add(offset);
            break;
          }
          case 'swing':
            node.rotation.z = base.rotation.z + Math.sin(m.t * 2.4) * 0.18;
            break;
          default:
            node.rotation.y = base.rotation.y + m.t * 1.6;
        }
      }
    },
    dispose(): void {
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      popups.dispose();
      banner?.remove();
    },
  };
}

// ---------- 2D: diagram boxes and circles, graph points ----------

/** Elements marked with data-pick-name (and optional data-pick-info / data-pick-tip) become clickable. */
export function attachExplore2D(card: HTMLElement, hooks: ExploreHooks): () => void {
  const popups = new Popups(card);
  const target = (e: Event) => (e.target as Element | null)?.closest?.('[data-pick-name]') as SVGElement | HTMLElement | null;
  const onOver = (e: PointerEvent) => {
    const t = target(e);
    if (t) popups.showTip(t.dataset.pickTip || t.dataset.pickName || '', e.clientX, e.clientY);
    else popups.hideTip();
  };
  const onClick = (e: MouseEvent) => {
    const t = target(e);
    if (!t) return;
    const name = t.dataset.pickName ?? '';
    const info = t.dataset.pickInfo || t.dataset.pickTip;
    if (hooks.simple?.()) {
      hooks.onSay?.(t.dataset.pickInfo || `This is ${name}!`);
      return;
    }
    const actions: Action[] = [];
    if (hooks.onAsk) {
      actions.push({ label: 'Tell me about this', primary: true, run: () => (popups.closeMenu(), hooks.onAsk?.(`Tell me about this: ${name}.`)) });
    }
    if (hooks.onResume) actions.push({ label: 'Carry on ▶', run: () => (popups.closeMenu(), hooks.onResume?.()) });
    popups.openMenu(e.clientX, e.clientY, name, info, actions);
    hooks.onPause?.();
  };
  card.addEventListener('pointerover', onOver);
  card.addEventListener('pointermove', onOver);
  card.addEventListener('click', onClick);
  return () => {
    card.removeEventListener('pointerover', onOver);
    card.removeEventListener('pointermove', onOver);
    card.removeEventListener('click', onClick);
    popups.dispose();
  };
}
