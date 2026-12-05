// The Dashboard tab of the Meet panel: drop or choose an .xlsx (or try the sample), step through its sheets, see the whole
// sheet with a box round the part that is in your video (drag the box, scroll to zoom), jump to a chart, size and place the
// card, and show or hide it. Built with the DOM's own calls, because Meet requires Trusted Types.

import type { DeckInfo, Place } from './deck.ts';

export interface DeckActions {
  openFile(file: File): void;
  openSample(): void;
  toggle(): void;
  prev(): void;
  next(): void;
  home(): void;
  chart(i: number): void;
  zoomTo(z: number): void;
  zoomBy(factor: number, at?: { x: number; y: number }): void;
  centreOn(x: number, y: number): void;
  size(s: number): void;
  place(p: Place): void;
  /** Move the card by a share of the frame's width and height (dragging it on the preview). */
  dragBy(dx: number, dy: number): void;
  resizeBy(factor: number): void;
}

export interface DeckSection {
  section: HTMLElement;
  update(info: DeckInfo): void;
  /** Asks for a file, as the "Choose a file" button does. */
  choose(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, className: string, onClick: () => void, label?: string): HTMLButtonElement {
  const b = el('button', className, text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  b.addEventListener('click', onClick);
  return b;
}

const THUMB_W = 262;
const THUMB_MAX_H = 160;

export function createDeckSection(actions: DeckActions): DeckSection {
  const section = el('div', 'deck');

  // ---- no file yet (or a file that could not be read)
  const input = el('input');
  input.type = 'file';
  input.accept = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  input.hidden = true;
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    if (f) actions.openFile(f);
    input.value = '';
  });
  const drop = el('div', 'drop');
  const dropTitle = el('p', 'drop-title', 'Drop an Excel file here');
  const dropText = el('p', 'drop-text', 'Each sheet becomes a slide in your video. The file is read in this browser and is not uploaded.');
  const dropRow = el('div', 'row');
  dropRow.append(button('Choose a file', 'small', () => input.click()), button('Try the sample', 'small', () => actions.openSample()));
  drop.append(dropTitle, dropText, dropRow);
  const message = el('p', 'hint');
  message.hidden = true;

  // ---- a file is open
  const ready = el('div', 'ready');
  const fileName = el('span', 'file-name');
  const fileRow = el('div', 'file-row');
  fileRow.append(fileName, button('Change file', 'link', () => input.click()));

  const prev = button('‹', 'small nav-btn', () => actions.prev(), 'Previous sheet');
  const next = button('›', 'small nav-btn', () => actions.next(), 'Next sheet');
  const slideName = el('span', 'slide-name');
  slideName.setAttribute('aria-live', 'polite');
  const nav = el('div', 'nav');
  nav.append(prev, slideName, next);

  const thumb = el('canvas', 'thumb');
  thumb.tabIndex = 0;
  thumb.setAttribute('role', 'img');
  thumb.title = 'Drag the box to move round the sheet. Scroll to zoom.';
  const thumbBox = el('div', 'thumb-box');
  thumbBox.append(thumb);

  const chips = el('div', 'chips');

  const zoom = el('input');
  zoom.type = 'range';
  zoom.min = '1';
  zoom.max = '8';
  zoom.step = '0.05';
  zoom.setAttribute('aria-label', 'Zoom');
  zoom.addEventListener('input', () => actions.zoomTo(Number(zoom.value)));
  const zoomRow = el('label', 'stack');
  zoomRow.append(el('span', undefined, 'Zoom'), zoom);

  const size = el('input');
  size.type = 'range';
  size.min = '0.3';
  size.max = '0.96';
  size.step = '0.01';
  size.setAttribute('aria-label', 'Size of the dashboard in the video');
  size.addEventListener('input', () => actions.size(Number(size.value)));
  const sizeRow = el('label', 'stack');
  sizeRow.append(el('span', undefined, 'Size'), size);
  const sliders = el('div', 'sliders');
  sliders.append(zoomRow, sizeRow);

  const placeButtons = new Map<Place, HTMLButtonElement>();
  const places = el('div', 'row');
  for (const [text, where] of [['Left', 'left'], ['Centre', 'centre'], ['Right', 'right']] as const) {
    const b = button(text, 'small', () => actions.place(where));
    placeButtons.set(where, b);
    places.append(b);
  }
  const placeRow = el('div', 'field');
  placeRow.append(el('span', undefined, 'Place'), places);

  const main = button('Show dashboard in my video', 'main', () => actions.toggle());
  const notes = el('p', 'note');

  ready.append(nav, thumbBox, chips, sliders, placeRow, main, fileRow, notes);
  section.append(input, message, drop, ready);

  // ---- keys: arrows change sheet, + and - zoom, 0 shows the whole sheet. Sliders keep their own arrow keys.
  section.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement && t.type === 'range') {
      e.stopPropagation();
      return;
    }
    if (t instanceof HTMLInputElement) return;
    const keys: Record<string, () => void> = {
      ArrowLeft: () => actions.prev(),
      ArrowRight: () => actions.next(),
      PageUp: () => actions.prev(),
      PageDown: () => actions.next(),
      '+': () => actions.zoomBy(1.25),
      '=': () => actions.zoomBy(1.25),
      '-': () => actions.zoomBy(0.8),
      '0': () => actions.home(),
    };
    const k = keys[e.key];
    if (!k || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation(); // keys pressed here are not Meet's shortcuts
    k();
  });

  // ---- the thumbnail: where things are, and dragging and scrolling on it
  let last: DeckInfo | null = null;
  const toSlide = (e: PointerEvent | WheelEvent): { x: number; y: number } | null => {
    const s = last?.slides[last.index];
    if (!s) return null;
    const r = thumb.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * s.width, y: ((e.clientY - r.top) / r.height) * s.height };
  };
  let grab: { id: number; dx: number; dy: number } | null = null;
  thumb.addEventListener('pointerdown', (e) => {
    const p = toSlide(e);
    const c = last?.crop;
    if (!p || !c || e.button !== 0) return;
    const inside = p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h;
    const mid = { x: c.x + c.w / 2, y: c.y + c.h / 2 };
    grab = { id: e.pointerId, dx: inside ? p.x - mid.x : 0, dy: inside ? p.y - mid.y : 0 };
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
    const p = toSlide(e);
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
      const p = toSlide(e);
      if (!p) return;
      e.preventDefault();
      actions.zoomBy(Math.exp(-e.deltaY * 0.0025), p);
    },
    { passive: false },
  );

  let thumbFor = '';
  function drawThumb(info: DeckInfo): void {
    const s = info.slides[info.index];
    if (!s) return;
    // only when what it shows has changed: the panel refreshes often, and the hands are read on this same thread
    const c0 = info.crop;
    const key = `${info.index}|${s.width}|${!!info.picture}|${info.picture?.width ?? 0}|${c0 ? [c0.x, c0.y, c0.w, c0.h].map((v) => v.toFixed(1)).join(',') : ''}|${window.devicePixelRatio}`;
    if (key === thumbFor) return;
    thumbFor = key;
    let w = THUMB_W;
    let h = (w * s.height) / s.width;
    if (h > THUMB_MAX_H) {
      h = THUMB_MAX_H;
      w = (h * s.width) / s.height;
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
    if (info.picture) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(info.picture, 0, 0, cw, ch);
    } else {
      ctx.fillStyle = '#6b6878';
      ctx.font = `${12 * dpr}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Drawing the sheet…', cw / 2, ch / 2);
    }
    const c = info.crop;
    if (!c) return;
    const k = cw / s.width;
    const box = { x: c.x * k, y: c.y * k, w: c.w * k, h: c.h * k };
    const whole = c.w >= s.width - 0.5 && c.h >= s.height - 0.5;
    if (!whole) {
      // dim what is not in the video
      ctx.fillStyle = 'rgba(20,20,28,0.45)';
      ctx.beginPath();
      ctx.rect(0, 0, cw, ch);
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.fill('evenodd');
    }
    ctx.strokeStyle = '#46c2b4';
    ctx.lineWidth = 2 * dpr;
    ctx.strokeRect(box.x + dpr, box.y + dpr, Math.max(2, box.w - 2 * dpr), Math.max(2, box.h - 2 * dpr));
  }

  let chipsFor = '';
  return {
    section,
    choose: () => input.click(),
    update(info) {
      last = info;
      const open = info.state === 'ready';
      drop.hidden = open || info.state === 'reading';
      ready.hidden = !open;
      message.hidden = !info.error && info.state !== 'reading';
      message.textContent = info.state === 'reading' ? `Reading ${info.file}…` : info.error;
      message.classList.toggle('busy', info.state === 'reading');
      if (!open) return;
      const s = info.slides[info.index];
      fileName.textContent = info.file;
      fileName.title = info.file;
      slideName.textContent = `${s.name} · ${info.index + 1} of ${info.slides.length}`;
      prev.disabled = next.disabled = info.slides.length < 2;
      thumb.setAttribute('aria-label', `${s.name}, the sheet. The box shows the part in your video.`);
      drawThumb(info);
      // the chips: the whole sheet, and each chart on it
      const key = `${info.index}:${s.charts.map((c) => c.label).join('|')}`;
      if (key !== chipsFor) {
        chipsFor = key;
        chips.replaceChildren(button('Whole sheet', 'chip', () => actions.home()), ...s.charts.map((c, i) => Object.assign(button(c.label, 'chip', () => actions.chart(i)), { title: `Zoom to ${c.label}` })));
      }
      const c = info.crop;
      const whole = !!c && c.w >= s.width - 0.5 && c.h >= s.height - 0.5;
      [...chips.children].forEach((b, i) => {
        const on = i === 0 ? whole : !!c && sameRect(c, s.charts[i - 1].rect);
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      });
      const active = (x: Element | null): boolean => x === zoom || x === size;
      const focused = (section.getRootNode() as ShadowRoot).activeElement ?? null;
      if (!active(focused) || focused !== zoom) zoom.value = String(info.zoom);
      if (!active(focused) || focused !== size) size.value = String(info.size);
      for (const [p, b] of placeButtons) {
        b.classList.toggle('on', info.place === p);
        b.setAttribute('aria-pressed', String(info.place === p));
      }
      main.textContent = info.visible ? 'Hide dashboard' : 'Show dashboard in my video';
      main.setAttribute('aria-pressed', String(info.visible));
      const bits: string[] = [];
      if (s.truncated) bits.push('This sheet is large, so only its top-left part is shown.');
      if (s.missing.length) bits.push(`Not shown on this sheet: ${s.missing.join(', ')}.`);
      if (info.skipped.length) bits.push(`Left out: ${info.skipped.map((k) => `${k.name} (${k.why})`).join(', ')}.`);
      notes.textContent = bits.join(' ');
      notes.hidden = bits.length === 0;
    },
  };
}

/** Whether the crop is (nearly) a chart's own rectangle, padded as zoomToChart pads it. */
function sameRect(c: { x: number; y: number; w: number; h: number }, r: { x: number; y: number; w: number; h: number }): boolean {
  const cx = c.x + c.w / 2;
  const cy = c.y + c.h / 2;
  const rx = r.x + r.w / 2;
  const ry = r.y + r.h / 2;
  return Math.abs(cx - rx) < 3 && Math.abs(cy - ry) < 3 && c.w >= r.w && c.w <= r.w * 1.2 + 20;
}
