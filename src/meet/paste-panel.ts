// The Text and Picture tabs of the Meet panel. Text drives its own card (text-card.ts), beside the slide or picture, placed
// with Left, Centre and Right and Top, Middle and Bottom. Text: a box to paste or type into, a font, a size, a small preview of the card.
// Picture: paste a screenshot or a copied image (or drop or choose one), a thumbnail with a box round the part in the video
// (drag it, scroll to zoom), the zoom and the card's size. Both: place the card, show it or hide it. A paste only fills the tab;
// "Show in my video" puts it in the video, as a clipboard can hold something private. Built with the DOM's own calls (Meet
// requires Trusted Types). Pastes and drops reach these through panel.ts, which listens on the panel only.

import { BRAND } from '../brand.ts';
import type { Rect } from '../sheet/types.ts';
import type { DeckInfo, Place } from './deck.ts';
import type { TextInfo, VPlace } from './text-card.ts';
import { availableFonts, TEXT_SIZE } from './clip.ts';
import type { TextAlign } from './clip.ts';
import { icon } from './icons.ts';
import { ACCENT } from './theme.ts';
import { SHAPES, zoomOf } from './shape.ts';

export interface PasteActions {
  /** Takes the card out of the video if it shows this: new pasted content waits for Show. */
  hideIf(source: 'picture'): void;
  openPicture(blob: Blob, name: string): void;
  togglePicture(): void;
  pictureZoomTo(z: number, at?: { x: number; y: number }): void;
  pictureZoomBy(factor: number, at?: { x: number; y: number }): void;
  pictureCentreOn(x: number, y: number): void;
  pictureHome(): void;
  size(s: number): void;
  shape(s: number | null): void;
  place(p: Place): void;
}

/** What the Text tab can do to the text card. */
export interface TextCardActions {
  setText(patch: { text?: string; font?: string; size?: number; align?: TextAlign }): void;
  toggle(): void;
  /** Takes this text out of the video if it is in it (a paste into its box waits for Show). */
  hideIf(): void;
  place(p: Place): void;
  vplace(v: VPlace): void;
}

/** What a text tab shows: its words and settings, whether they are in the video, and where the card is pinned. */
export interface TextView {
  text: TextInfo;
  on: boolean;
  place: Place | null;
  vplace: VPlace | null;
}

export interface TabSection {
  section: HTMLElement;
  /** The tab's folds (zoom, size and shape, the file), shown under "What others see" when this tab is the open one. */
  folds: HTMLElement;
  update(info: DeckInfo): void;
  /** A key pressed while the panel has focus (not in the text box); true when it was used. */
  onKey(e: KeyboardEvent): boolean;
  destroy(): void;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(text: string, className: string, onClick: () => void, label?: string): HTMLButtonElement {
  const b = el('button', className, text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  b.addEventListener('click', onClick);
  return b;
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const PASTE_KEY = isMac ? '⌘V' : 'Ctrl+V';

/** Left, Centre and Right, as on the Slides tab (or Top, Middle and Bottom). */
export function placeRow<T extends string>(choose: (p: T) => void, options: readonly (readonly [string, T])[] = [['Left', 'left'], ['Centre', 'centre'], ['Right', 'right']] as unknown as [string, T][], label = 'Place'): { row: HTMLElement; update(place: T | null): void } {
  const buttons = new Map<T, HTMLButtonElement>();
  const places = el('div', 'group');
  for (const [text, p] of options) {
    const b = button(text, 'small', () => choose(p));
    if (label === 'Place') b.title = `${text} as you see yourself in Meet`;
    buttons.set(p, b);
    places.append(b);
  }
  const row = el('div', 'field');
  row.append(el('span', undefined, label), places);
  return {
    row,
    update(place) {
      for (const [p, b] of buttons) {
        b.classList.toggle('on', place === p);
        b.setAttribute('aria-pressed', String(place === p));
      }
    },
  };
}

/** Which shapes the buttons give: the picture's own, Landscape, Portrait and Square. */
const SHAPE_CHOICES = [
  ['Same shape as the picture', null, 'shape-original'],
  ['Landscape (16:9)', SHAPES.landscape, 'shape-landscape'],
  ['Portrait (9:16)', SHAPES.portrait, 'shape-portrait'],
  ['Square (1:1)', SHAPES.square, 'shape-square'],
] as const;

/** The card's shape, as buttons: what the card looks like is a part of the picture that has this shape (box on the thumbnail). */
export function shapeRow(choose: (shape: number | null) => void): { row: HTMLElement; update(shape: number | null): void } {
  const buttons: [number | null, HTMLButtonElement][] = [];
  const group = el('div', 'group');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Shape of the card');
  for (const [label, value, name] of SHAPE_CHOICES) {
    const b = button('', 'small', () => choose(value), label);
    b.title = label;
    b.append(icon(name, 14));
    buttons.push([value, b]);
    group.append(b);
  }
  const row = el('div', 'field');
  row.append(el('span', undefined, 'Shape'), group);
  return {
    row,
    update(shape) {
      for (const [value, b] of buttons) {
        const on = value === null ? shape === null : shape !== null && Math.abs(shape - value) < 0.01;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
    },
  };
}

export function focusedIn(node: Node): Element | null {
  return (node.getRootNode() as ShadowRoot).activeElement ?? null;
}

// ---- folds: a heading that opens and closes a group of controls, so the panel stays short and "What others see" stays in front.
// Whether one is open is remembered (in this browser) and shared by every fold with the same id, so Zoom and move is open or shut on
// every tab at once. Nothing animates: a fold is opened a few times a session and the chevron turning says what happened.
const foldViews = new Map<string, Set<{ node: HTMLElement; apply(open: boolean): void }>>();
const foldMemory = new Map<string, boolean>();
let foldCount = 0;
const foldKey = (id: string): string => `${BRAND.id}:fold:${id}`;

function foldStored(id: string): boolean | null {
  const known = foldMemory.get(id);
  if (known !== undefined) return known;
  try {
    const raw = localStorage.getItem(foldKey(id));
    return raw === null ? null : raw === '1';
  } catch {
    return null; // storage blocked: the default, and what was chosen since is kept in memory
  }
}

export interface Fold {
  fold: HTMLElement;
  open(): boolean;
  setOpen(open: boolean): void;
}

/** A fold: `title` (a button, with a chevron) over `content`. `id` says which setting it shares with the others of that name. */
export function createFold(id: string, title: string, content: readonly Node[], defaultOpen = false, onChange?: (open: boolean) => void): Fold {
  const fold = el('div', 'fold');
  const head = el('button', 'fold-head');
  head.type = 'button';
  head.append(el('span', undefined, title), icon('chevron', 14));
  const body = el('div', 'fold-body');
  body.append(...content);
  body.id = `${BRAND.id}-fold-${id}-${++foldCount}`;
  head.setAttribute('aria-controls', body.id);
  fold.append(head, body);
  let isOpen = foldStored(id) ?? defaultOpen;
  const view = {
    node: fold,
    apply(open: boolean): void {
      isOpen = open;
      fold.dataset.open = String(open);
      head.setAttribute('aria-expanded', String(open));
      body.hidden = !open;
      onChange?.(open);
    },
  };
  let views = foldViews.get(id);
  if (!views) foldViews.set(id, (views = new Set()));
  views.add(view);
  view.apply(isOpen);
  const setOpen = (open: boolean): void => {
    foldMemory.set(id, open);
    try {
      localStorage.setItem(foldKey(id), open ? '1' : '0');
    } catch {
      // storage blocked: it lasts until the page reloads
    }
    for (const v of [...views!]) {
      if (v !== view && !v.node.isConnected) views!.delete(v); // a panel that was closed
      else v.apply(open);
    }
  };
  head.addEventListener('click', () => setOpen(!isOpen));
  return { fold, open: () => isOpen, setOpen };
}

// ------------------------------------------------------------------ Text

export interface TextSection {
  section: HTMLElement;
  /** The font, size and place, in folds under "What others see". */
  folds: HTMLElement;
  update(view: TextView): void;
  onKey(e: KeyboardEvent): boolean;
  destroy(): void;
  /** Text pasted or dropped on the panel: it replaces what is in the box. */
  fill(text: string): void;
  box: HTMLTextAreaElement;
}

export function createTextSection(actions: TextCardActions): TextSection {
  const section = el('div', 'deck');
  const box = el('textarea', 'text-box');
  box.rows = 3;
  box.placeholder = `Paste (${PASTE_KEY}) or type text here…`;
  box.setAttribute('aria-label', 'Text to show in your video');
  box.spellcheck = true;
  let pending = 0;
  const send = (): void => {
    window.clearTimeout(pending);
    pending = 0;
    actions.setText({ text: box.value });
  };
  box.addEventListener('input', () => {
    window.clearTimeout(pending);
    pending = window.setTimeout(send, 150); // drawn after a pause in typing, not on every key
  });
  box.addEventListener('blur', () => {
    if (pending) send();
  });
  // typing here is only typing: no slide keys, and Meet's own shortcuts never see the keys
  for (const type of ['keydown', 'keyup', 'keypress'] as const) box.addEventListener(type, (e) => e.stopPropagation());

  const font = el('select', 'select');
  font.setAttribute('aria-label', 'Font');
  for (const f of availableFonts()) {
    const o = el('option', undefined, f);
    o.value = f;
    font.append(o);
  }
  font.addEventListener('change', () => actions.setText({ font: font.value }));
  for (const type of ['keydown', 'keyup', 'keypress'] as const) font.addEventListener(type, (e) => e.stopPropagation());

  const size = el('input');
  size.type = 'range';
  size.min = String(TEXT_SIZE.min);
  size.max = String(TEXT_SIZE.max);
  size.step = '1';
  size.setAttribute('aria-label', 'Text size');
  const sizeValue = el('span', 'value');
  size.addEventListener('input', () => {
    sizeValue.textContent = size.value;
    actions.setText({ size: Number(size.value) });
  });
  const sizeRow = el('label', 'field with-value');
  sizeRow.append(el('span', undefined, 'Size'), size, sizeValue);

  const preview = el('canvas', 'text-preview');
  preview.setAttribute('role', 'img');
  preview.setAttribute('aria-label', 'How the text will look');
  preview.hidden = true;
  const fit = el('p', 'note');
  fit.hidden = true;
  // where the lines sit in the card, as Instagram captions: left, centre (the start) or right
  const alignButtons = new Map<TextAlign, HTMLButtonElement>();
  const aligns = el('div', 'group icons');
  for (const [label, a] of [['Left', 'left'], ['Centre', 'centre'], ['Right', 'right']] as const) {
    const b = button('', 'small', () => actions.setText({ align: a }), `Align the text ${label.toLowerCase()}`);
    b.title = `Align ${label.toLowerCase()}`;
    b.append(icon(`align-${a}` as 'align-left', 14));
    alignButtons.set(a, b);
    aligns.append(b);
  }
  const look = el('div', 'tools');
  look.append(font, aligns);
  const place = placeRow<Place>((p) => actions.place(p));
  const vplace = placeRow<VPlace>((v) => actions.vplace(v), [['Top', 'top'], ['Middle', 'middle'], ['Bottom', 'bottom']], '');
  vplace.row.querySelector('span')!.setAttribute('aria-hidden', 'true');
  const main = button('Show in my video', 'main', () => {
    if (pending) send();
    actions.toggle();
  });
  const clear = button('Clear', 'link', () => {
    box.value = '';
    send();
  });
  const foot = el('div', 'file-row end');
  foot.append(clear);
  // the words, the Show button and what the card will look like stay in view; the font, size and place are in folds under "What others see"
  const folds = el('div', 'folds');
  const lookFold = createFold('font', 'Font and size', [look, sizeRow]);
  const placeFold = createFold('text-place', 'Place', [place.row, vplace.row]);
  folds.append(lookFold.fold, placeFold.fold, foot);
  section.append(box, preview, fit, main);

  let drawn: ImageBitmap | null = null;
  function drawPreview(pic: ImageBitmap | null): void {
    if (pic === drawn) return;
    drawn = pic;
    preview.hidden = !pic;
    if (!pic) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const k = Math.min(262 / pic.width, 110 / pic.height);
    const w = Math.max(1, pic.width * k);
    const h = Math.max(1, pic.height * k);
    preview.width = Math.round(w * dpr);
    preview.height = Math.round(h * dpr);
    preview.style.width = `${w}px`;
    preview.style.height = `${h}px`;
    const ctx = preview.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    try {
      ctx.drawImage(pic, 0, 0, preview.width, preview.height);
    } catch {
      drawn = null; // let go meanwhile: drawn again with the next
    }
  }

  return {
    section,
    folds,
    box,
    fill(text) {
      box.value = text;
      send();
    },
    update(view) {
      const t = view.text;
      const focused = focusedIn(section);
      if (focused !== box && !pending && box.value !== t.text) box.value = t.text;
      if (focused !== font && font.value !== t.font) font.value = t.font;
      if (focused !== size) size.value = String(t.size);
      sizeValue.textContent = String(t.size);
      drawPreview(t.picture);
      for (const [a, b] of alignButtons) {
        b.classList.toggle('on', t.align === a);
        b.setAttribute('aria-pressed', String(t.align === a));
      }
      const notes: string[] = [];
      if (t.fit === 'shrunk') notes.push(`Made smaller to fit the video (size ${t.sizeUsed}).`);
      if (t.fit === 'cut') notes.push('Too long to fit: only the start is shown. Show less text, or make it smaller.');
      fit.textContent = notes.join(' ');
      fit.hidden = !notes.length;
      place.update(view.place);
      vplace.update(view.vplace);
      const on = view.on;
      main.textContent = on ? 'Hide from my video' : 'Show in my video';
      main.setAttribute('aria-pressed', String(on));
      main.disabled = !t.ready && !on;
      foot.hidden = !t.text;
    },
    onKey(e) {
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      const keys: Record<string, () => void> = {
        ArrowUp: () => actions.setText({ size: Number(size.value) * 1.08 }),
        ArrowDown: () => actions.setText({ size: Number(size.value) / 1.08 }),
        p: () => actions.toggle(),
        P: () => actions.toggle(),
      };
      const k = keys[e.key];
      if (!k) return false;
      k();
      return true;
    },
    destroy() {
      window.clearTimeout(pending);
      pending = 0;
    },
  };
}

// ------------------------------------------------------------------ a small copy of a picture with a box round the part shown

export interface ZoomView {
  width: number;
  height: number;
  /** The part shown, in the picture's pixels. */
  crop: Rect | null;
  source: CanvasImageSource | null;
  /** A live picture (a shared window) is drawn on every update; a still one only when it changes. */
  live: boolean;
  /** Said in the box while the picture is still being drawn. */
  waiting?: string;
}

export interface ZoomActions {
  centreOn(x: number, y: number): void;
  zoomBy(factor: number, at: { x: number; y: number }): void;
  /** `at` stays where it is in the box: dragging a corner keeps the opposite corner still. */
  zoomTo(z: number, at: { x: number; y: number }): void;
}

const GRIP = 9; // the corner squares, in the thumbnail's own pixels

/**
 * The small picture with the box round the part shown: drag the box to move round the picture, drag a corner to make it bigger or
 * smaller (zoom), or scroll to zoom. Used by Slides, Picture and Screen.
 */
export function createZoomThumb(actions: ZoomActions, title: string): { box: HTMLElement; thumb: HTMLCanvasElement; draw(view: ZoomView): void } {
  const thumb = el('canvas', 'thumb');
  thumb.tabIndex = 0;
  thumb.setAttribute('role', 'img');
  thumb.title = title;
  const box = el('div', 'thumb-box');
  box.append(thumb);
  let last: ZoomView | null = null;
  const toPicture = (e: PointerEvent | WheelEvent): { x: number; y: number } | null => {
    if (!last?.width) return null;
    const r = thumb.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * last.width, y: ((e.clientY - r.top) / r.height) * last.height };
  };
  /** The corner of the box under the pointer, if any: which side it is on (-1 near, 1 far), judged in the thumbnail's pixels. */
  const cornerAt = (e: PointerEvent): { sx: -1 | 1; sy: -1 | 1 } | null => {
    const c = last?.crop;
    if (!c || !last?.width) return null;
    const r = thumb.getBoundingClientRect();
    const kx = r.width / last.width;
    const ky = r.height / last.height;
    let best: { sx: -1 | 1; sy: -1 | 1 } | null = null;
    let bestD = GRIP * 1.1;
    for (const sx of [-1, 1] as const) {
      for (const sy of [-1, 1] as const) {
        const gx = (c.x + (sx > 0 ? c.w : 0)) * kx - sx * (GRIP / 2 + 1);
        const gy = (c.y + (sy > 0 ? c.h : 0)) * ky - sy * (GRIP / 2 + 1);
        const d = Math.hypot(e.clientX - r.left - gx, e.clientY - r.top - gy);
        if (d < bestD) {
          bestD = d;
          best = { sx, sy };
        }
      }
    }
    return best;
  };
  let grab: { id: number; dx: number; dy: number } | null = null;
  let corner: { id: number; anchor: { x: number; y: number }; w0: number; z0: number; aspect: number } | null = null;
  thumb.addEventListener('pointerdown', (e) => {
    const p = toPicture(e);
    const c = last?.crop;
    if (!p || !c || !last || e.button !== 0) return;
    const hit = cornerAt(e);
    if (hit) {
      // a corner: the opposite corner stays where it is
      corner = { id: e.pointerId, anchor: { x: c.x + (hit.sx > 0 ? 0 : c.w), y: c.y + (hit.sy > 0 ? 0 : c.h) }, w0: c.w, z0: zoomOf(c, last.width, last.height), aspect: c.w / c.h };
    } else {
      const inside = p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h;
      grab = { id: e.pointerId, dx: inside ? p.x - (c.x + c.w / 2) : 0, dy: inside ? p.y - (c.y + c.h / 2) : 0 };
      if (!inside) actions.centreOn(p.x, p.y);
    }
    try {
      thumb.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is already gone
    }
    e.preventDefault();
  });
  thumb.addEventListener('pointermove', (e) => {
    if (corner && e.pointerId === corner.id) {
      const p = toPicture(e);
      if (!p) return;
      const w = Math.max(8, Math.abs(p.x - corner.anchor.x), Math.abs(p.y - corner.anchor.y) * corner.aspect);
      actions.zoomTo((corner.z0 * corner.w0) / w, corner.anchor);
      return;
    }
    if (!grab || e.pointerId !== grab.id) {
      const hit = cornerAt(e);
      thumb.style.cursor = hit ? (hit.sx === hit.sy ? 'nwse-resize' : 'nesw-resize') : '';
      return;
    }
    const p = toPicture(e);
    if (p) actions.centreOn(p.x - grab.dx, p.y - grab.dy);
  });
  const release = (e: PointerEvent): void => {
    if (grab && e.pointerId === grab.id) grab = null;
    if (corner && e.pointerId === corner.id) corner = null;
  };
  thumb.addEventListener('pointerup', release);
  thumb.addEventListener('pointercancel', release);
  thumb.addEventListener(
    'wheel',
    (e) => {
      const p = toPicture(e);
      if (!p) return;
      e.preventDefault();
      actions.zoomBy(Math.exp(-e.deltaY * 0.0025), p);
    },
    { passive: false },
  );

  let thumbFor = '';
  let thumbPic: CanvasImageSource | null = null;
  function draw(view: ZoomView): void {
    last = view;
    const c = view.crop;
    if (!view.width || !view.height) return;
    const key = `${view.width}x${view.height}|${c ? [c.x, c.y, c.w, c.h].map((v) => v.toFixed(1)).join(',') : ''}|${window.devicePixelRatio}`;
    if (!view.live && key === thumbFor && view.source === thumbPic) return; // only when it changes: the hands are read on this thread
    thumbFor = key;
    thumbPic = view.source;
    let w = 262;
    let h = (w * view.height) / view.width;
    if (h > 160) {
      h = 160;
      w = (h * view.width) / view.height;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.round(w * dpr);
    const ch = Math.round(h * dpr);
    if (thumb.width !== cw || thumb.height !== ch) {
      thumb.width = cw;
      thumb.height = ch;
      thumb.style.width = `${w}px`;
      thumb.style.height = `${h}px`;
    }
    const ctx = thumb.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cw, ch);
    if (view.source) {
      ctx.imageSmoothingQuality = 'high';
      try {
        ctx.drawImage(view.source, 0, 0, cw, ch);
      } catch {
        thumbFor = '';
      }
    } else if (view.waiting) {
      thumbFor = ''; // draw again when the picture arrives
      ctx.fillStyle = '#6b7078';
      ctx.font = `${12 * dpr}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(view.waiting, cw / 2, ch / 2);
    }
    if (!c) return;
    const k = cw / view.width;
    const b = { x: c.x * k, y: c.y * k, w: c.w * k, h: c.h * k };
    if (c.w < view.width - 0.5 || c.h < view.height - 0.5) {
      ctx.fillStyle = 'rgba(20,20,28,0.45)';
      ctx.beginPath();
      ctx.rect(0, 0, cw, ch);
      ctx.rect(b.x, b.y, b.w, b.h);
      ctx.fill('evenodd');
    }
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 2 * dpr;
    ctx.strokeRect(b.x + dpr, b.y + dpr, Math.max(2, b.w - 2 * dpr), Math.max(2, b.h - 2 * dpr));
    // a small square on each corner of the box: drag one to make the box bigger or smaller
    const g = GRIP * dpr;
    ctx.fillStyle = ACCENT;
    ctx.strokeStyle = 'rgba(10,26,51,0.85)';
    ctx.lineWidth = dpr;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const gx = b.x + (sx > 0 ? b.w : 0) - sx * (g / 2 + dpr);
        const gy = b.y + (sy > 0 ? b.h : 0) - sy * (g / 2 + dpr);
        ctx.fillRect(gx - g / 2, gy - g / 2, g, g);
        ctx.strokeRect(gx - g / 2, gy - g / 2, g, g);
      }
    }
  }
  return { box, thumb, draw };
}

// ------------------------------------------------------------------ Picture

export function createPictureSection(actions: PasteActions): TabSection & { choose(): void } {
  const section = el('div', 'deck');
  const input = el('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/*';
  input.hidden = true;
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    if (f) actions.openPicture(f, f.name);
    input.value = '';
  });
  const drop = el('div', 'drop');
  const shot = isMac ? '⌘⌃⇧4 copies part of your screen' : 'Windows key+Shift+S copies part of your screen';
  drop.append(
    el('p', 'drop-title', 'Paste a screenshot or picture'),
    button('Choose a picture', 'main', () => input.click()),
    el('p', 'drop-text', `${PASTE_KEY} to paste, or drop one here. ${shot}.`),
  );
  const message = el('p', 'hint');
  message.setAttribute('role', 'status');
  message.hidden = true;

  const zt = createZoomThumb({ centreOn: (x, y) => actions.pictureCentreOn(x, y), zoomBy: (f, at) => actions.pictureZoomBy(f, at), zoomTo: (z, at) => actions.pictureZoomTo(z, at) }, 'Drag the box to move round the picture. Drag a corner or scroll to zoom.');
  const thumbBox = zt.box;
  const zoom = el('input');
  zoom.type = 'range';
  zoom.min = '1';
  zoom.max = '8';
  zoom.step = '0.05';
  zoom.setAttribute('aria-label', 'Zoom');
  zoom.addEventListener('input', () => actions.pictureZoomTo(Number(zoom.value)));
  const zoomRow = el('label', 'field');
  zoomRow.append(el('span', undefined, 'Zoom'), zoom);
  const size = el('input');
  size.type = 'range';
  size.min = '0.3';
  size.max = '0.96';
  size.step = '0.01';
  size.setAttribute('aria-label', 'Size of the card in the video');
  size.addEventListener('input', () => actions.size(Number(size.value)));
  const sizeRow = el('label', 'field');
  sizeRow.append(el('span', undefined, 'Size'), size);
  const shape = shapeRow((v) => actions.shape(v));
  const place = placeRow<Place>((p) => actions.place(p));
  const main = button('Show in my video', 'main', () => actions.togglePicture());
  const name = el('span', 'file-name');
  const fileRow = el('div', 'file-row');
  fileRow.append(name, button('Change picture', 'link', () => input.click()));
  const ready = el('div', 'ready');
  ready.hidden = true;
  // the Show button stays in view; the zoom and the size, shape and place are in folds under "What others see"
  const folds = el('div', 'folds empty');
  const zoomFold = createFold('zoom', 'Zoom and move', [thumbBox, zoomRow]);
  const cardFold = createFold('card', 'Size, shape and place', [sizeRow, shape.row, place.row]);
  cardFold.fold.classList.add('normal-only'); // in presentation mode the picture fills the video: no size, shape or place
  folds.append(zoomFold.fold, cardFold.fold, fileRow);
  ready.append(main);
  section.append(input, message, drop, ready);

  let last: DeckInfo['pic'] | null = null;

  return {
    section,
    folds,
    choose: () => input.click(),
    update(info) {
      const pic = info.pic;
      last = pic;
      const open = pic.state === 'ready';
      drop.hidden = open || pic.state === 'reading';
      ready.hidden = !open;
      folds.classList.toggle('empty', !open);
      message.hidden = !pic.error && pic.state !== 'reading';
      message.textContent = pic.state === 'reading' ? `Opening ${pic.name}…` : pic.error;
      message.classList.toggle('busy', pic.state === 'reading');
      if (!open) return;
      zt.draw({ width: pic.width, height: pic.height, crop: pic.crop, source: pic.picture, live: false });
      zt.thumb.setAttribute('aria-label', `${pic.name}. The box shows the part in your video.`);
      const focused = focusedIn(section);
      if (focused !== zoom) zoom.value = String(pic.zoom);
      if (focused !== size) size.value = String(info.size);
      place.update(info.place);
      shape.update(info.shape);
      const on = info.visible && info.shown === 'picture';
      main.textContent = on ? 'Hide from my video' : 'Show in my video';
      main.setAttribute('aria-pressed', String(on));
      name.textContent = pic.name;
      name.title = pic.name;
    },
    onKey(e) {
      if (!last || last.state !== 'ready' || e.metaKey || e.ctrlKey || e.altKey) return false;
      const keys: Record<string, () => void> = {
        ArrowUp: () => actions.size(Number(size.value) * 1.08),
        ArrowDown: () => actions.size(Number(size.value) / 1.08),
        p: () => actions.togglePicture(),
        P: () => actions.togglePicture(),
        '+': () => actions.pictureZoomBy(1.25),
        '=': () => actions.pictureZoomBy(1.25),
        '-': () => actions.pictureZoomBy(0.8),
        '0': () => actions.pictureHome(),
      };
      const k = keys[e.key];
      if (!k) return false;
      k();
      return true;
    },
    destroy() {},
  };
}
