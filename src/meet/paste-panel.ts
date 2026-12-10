// The Text and Picture tabs of the Meet panel. Text drives its own card (text-card.ts), beside the slide or picture, placed
// with Left, Centre and Right and Top, Middle and Bottom. Text: a box to paste or type into, a font, a size, a small preview of the card.
// Picture: paste a screenshot or a copied image (or drop or choose one), a thumbnail with a box round the part in the video
// (drag it, scroll to zoom), the zoom and the card's size. Both: place the card, show it or hide it. A paste only fills the tab;
// "Show in my video" puts it in the video, as a clipboard can hold something private. Built with the DOM's own calls (Meet
// requires Trusted Types). Pastes and drops reach these through panel.ts, which listens on the panel only.

import type { Rect } from '../sheet/types.ts';
import type { DeckInfo, Place } from './deck.ts';
import type { TextInfo, VPlace } from './text-card.ts';
import { availableFonts, TEXT_SIZE } from './clip.ts';
import type { TextAlign } from './clip.ts';

export interface PasteActions {
  /** Takes the card out of the video if it shows this: new pasted content waits for Show. */
  hideIf(source: 'picture'): void;
  openPicture(blob: Blob, name: string): void;
  togglePicture(): void;
  pictureZoomTo(z: number): void;
  pictureZoomBy(factor: number, at?: { x: number; y: number }): void;
  pictureCentreOn(x: number, y: number): void;
  pictureHome(): void;
  size(s: number): void;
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
  const places = el('div', 'row');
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

export function focusedIn(node: Node): Element | null {
  return (node.getRootNode() as ShadowRoot).activeElement ?? null;
}

// ------------------------------------------------------------------ Text

export interface TextSection {
  section: HTMLElement;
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
  box.placeholder = `Paste (${PASTE_KEY}) or type text here`;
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
  const fontRow = el('label', 'field');
  fontRow.append(el('span', undefined, 'Font'), font);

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
  const aligns = el('div', 'row');
  for (const [label, a] of [['Left', 'left'], ['Centre', 'centre'], ['Right', 'right']] as const) {
    const b = button(label, 'small', () => actions.setText({ align: a }), `Align the text ${label.toLowerCase()}`);
    alignButtons.set(a, b);
    aligns.append(b);
  }
  const alignRow = el('div', 'field');
  alignRow.append(el('span', undefined, 'Align'), aligns);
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
  const who = el('span', 'file-name', 'Only you see the text until you show it.');
  const foot = el('div', 'file-row');
  foot.append(who, clear);
  section.append(box, fontRow, sizeRow, alignRow, preview, fit, place.row, vplace.row, main, foot);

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
      who.textContent = on ? 'Everyone in the call sees this text.' : 'Only you see the text until you show it.';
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
}

/** The small picture with the box: drag the box to move round the picture, scroll to zoom. Used by Picture and Screen. */
export function createZoomThumb(actions: { centreOn(x: number, y: number): void; zoomBy(factor: number, at: { x: number; y: number }): void }, title: string): { box: HTMLElement; thumb: HTMLCanvasElement; draw(view: ZoomView): void } {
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
  let grab: { id: number; dx: number; dy: number } | null = null;
  thumb.addEventListener('pointerdown', (e) => {
    const p = toPicture(e);
    const c = last?.crop;
    if (!p || !c || e.button !== 0) return;
    const inside = p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h;
    grab = { id: e.pointerId, dx: inside ? p.x - (c.x + c.w / 2) : 0, dy: inside ? p.y - (c.y + c.h / 2) : 0 };
    if (!inside) actions.centreOn(p.x, p.y);
    try {
      thumb.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is already gone
    }
    e.preventDefault();
  });
  thumb.addEventListener('pointermove', (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    const p = toPicture(e);
    if (p) actions.centreOn(p.x - grab.dx, p.y - grab.dy);
  });
  const release = (e: PointerEvent): void => {
    if (grab && e.pointerId === grab.id) grab = null;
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
    ctx.strokeStyle = '#46c2b4';
    ctx.lineWidth = 2 * dpr;
    ctx.strokeRect(b.x + dpr, b.y + dpr, Math.max(2, b.w - 2 * dpr), Math.max(2, b.h - 2 * dpr));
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
    el('p', 'drop-title', 'Paste a screenshot or picture here'),
    el('p', 'drop-text', `Click here and press ${PASTE_KEY}, or drop a picture. ${shot}. It stays in this browser and is not saved.`),
  );
  const dropRow = el('div', 'row');
  dropRow.append(button('Choose a picture', 'small', () => input.click()));
  drop.append(dropRow);
  const message = el('p', 'hint');
  message.hidden = true;

  const zt = createZoomThumb({ centreOn: (x, y) => actions.pictureCentreOn(x, y), zoomBy: (f, at) => actions.pictureZoomBy(f, at) }, 'Drag the box to move round the picture. Scroll to zoom.');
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
  const place = placeRow<Place>((p) => actions.place(p));
  const main = button('Show in my video', 'main', () => actions.togglePicture());
  const name = el('span', 'file-name');
  const fileRow = el('div', 'file-row');
  fileRow.append(name, button('Change picture', 'link', () => input.click()));
  const ready = el('div', 'ready');
  ready.hidden = true;
  ready.append(thumbBox, zoomRow, sizeRow, place.row, main, fileRow);
  section.append(input, message, drop, ready);

  let last: DeckInfo['pic'] | null = null;

  return {
    section,
    choose: () => input.click(),
    update(info) {
      const pic = info.pic;
      last = pic;
      const open = pic.state === 'ready';
      drop.hidden = open || pic.state === 'reading';
      ready.hidden = !open;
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
