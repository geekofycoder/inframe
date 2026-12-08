// The presentation part of the Meet panel. Drop or choose a .pptx or .xlsx (or try a sample), switch between the Entire
// presentation and Specific parts (snapshots), step through slides or snapshots, take a snapshot of part of a slide in a large
// picker and present it at once or keep it for later, size and place the card, and show or hide it. Built with the DOM's own
// calls, because Meet requires Trusted Types. The keys are handled by the panel (panel.ts calls `onKey` while it has focus).

import type { DeckInfo, Mode, Place } from './deck.ts';
import type { Rect } from '../sheet/types.ts';

export interface DeckActions {
  openFile(file: File): void;
  openSample(kind: 'deck' | 'dashboard'): void;
  toggle(): void;
  prev(): void;
  next(): void;
  goTo(i: number): void;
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
  setMode(m: Mode): void;
  addSnapshot(slide: number, rect: Rect, present: boolean): number;
  showSnapshot(i: number): void;
  removeSnapshot(i: number): void;
  stepSnapshot(d: number): void;
  fullPicture(i: number): Promise<{ bitmap: ImageBitmap; scale: number; width: number; height: number } | null>;
  smallPicture(i: number): Promise<{ bitmap: ImageBitmap; scale: number } | null>;
}

export interface DeckSection {
  section: HTMLElement;
  update(info: DeckInfo): void;
  /** A key pressed while the panel has focus; true when it was used. */
  onKey(e: KeyboardEvent): boolean;
  /** Whether the snapshot picker is open (it takes the keys while it is). */
  pickerOpen(): boolean;
  /** Closing the tool: shuts the picker and stops listening to the window. */
  destroy(): void;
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

/** `overlayRoot` is where the snapshot picker goes (the panel's shadow root), so it can cover the window. */
export function createDeckSection(actions: DeckActions, overlayRoot: ShadowRoot): DeckSection {
  const section = el('div', 'deck');
  let last: DeckInfo | null = null;

  // ---- no file yet (or a file that could not be read)
  const input = el('input');
  input.type = 'file';
  input.accept = '.pptx,.xlsx,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  input.hidden = true;
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    if (f) actions.openFile(f);
    input.value = '';
  });
  const drop = el('div', 'drop');
  const dropRow = el('div', 'row');
  dropRow.append(button('Choose a file', 'small', () => input.click()), button('Sample deck', 'small', () => actions.openSample('deck')), button('Sample dashboard', 'small', () => actions.openSample('dashboard')));
  drop.append(el('p', 'drop-title', 'Drop a PowerPoint or Excel file here'), el('p', 'drop-text', 'Each slide (or sheet) can be shown beside you in your video. The file is read in this browser and is not uploaded.'), dropRow);
  const message = el('p', 'hint');
  message.hidden = true;

  // ---- a file is open
  const ready = el('div', 'ready');
  const modeEntire = button('Entire presentation', 'seg', () => actions.setMode('entire'));
  const modeSpecific = button('Specific part', 'seg', () => actions.setMode('specific'));
  const modes = el('div', 'segs');
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', 'What to show');
  modes.append(modeEntire, modeSpecific);

  const prev = button('‹', 'small nav-btn', () => actions.prev(), 'Previous');
  const next = button('›', 'small nav-btn', () => actions.next(), 'Next');
  const where = el('span', 'slide-name');
  where.setAttribute('aria-live', 'polite');
  const nav = el('div', 'nav');
  nav.append(prev, where, next);

  // Entire: the slide with a box round the part in the video (drag it, scroll to zoom), chart buttons, the zoom
  const thumb = el('canvas', 'thumb');
  thumb.tabIndex = 0;
  thumb.setAttribute('role', 'img');
  thumb.title = 'Drag the box to move round the slide. Scroll to zoom.';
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
  const zoomRow = el('label', 'field');
  zoomRow.append(el('span', undefined, 'Zoom'), zoom);
  const entireView = el('div', 'view');
  entireView.append(thumbBox, chips, zoomRow);

  // Specific: the snapshots, as a strip
  const strip = el('div', 'strip');
  strip.setAttribute('role', 'list');
  const empty = el('p', 'note', 'No snapshots yet. Take one: box the part of a slide you want, then present it.');
  const specificView = el('div', 'view');
  specificView.append(strip, empty);

  const snap = button('Take a snapshot', 'small wide', () => openPicker(last?.index ?? 0), 'Take a snapshot of part of a slide (S)');

  const size = el('input');
  size.type = 'range';
  size.min = '0.3';
  size.max = '0.96';
  size.step = '0.01';
  size.setAttribute('aria-label', 'Size of the card in the video');
  size.addEventListener('input', () => actions.size(Number(size.value)));
  const sizeRow = el('label', 'field');
  sizeRow.append(el('span', undefined, 'Size'), size);
  const placeButtons = new Map<Place, HTMLButtonElement>();
  const places = el('div', 'row');
  for (const [text, p] of [['Left', 'left'], ['Centre', 'centre'], ['Right', 'right']] as const) {
    const b = button(text, 'small', () => actions.place(p));
    placeButtons.set(p, b);
    places.append(b);
  }
  const placeRow = el('div', 'field');
  placeRow.append(el('span', undefined, 'Place'), places);

  const main = button('Show in my video', 'main', () => actions.toggle());
  const fileName = el('span', 'file-name');
  const fileRow = el('div', 'file-row');
  fileRow.append(fileName, button('Change file', 'link', () => input.click()));
  const notes = el('p', 'note');

  ready.append(modes, nav, entireView, specificView, snap, sizeRow, placeRow, main, fileRow, notes);
  ready.hidden = true; // until a file is open (and so the panel is short from the start)
  section.append(input, message, drop, ready);

  // ---- the thumbnail: dragging and scrolling on it (Entire mode)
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
  let chipsFor = '';
  function drawThumb(info: DeckInfo): void {
    const s = info.slides[info.index];
    if (!s) return;
    // only when what it shows has changed: the panel refreshes often, and the hands are read on this same thread
    const c0 = info.crop;
    const key = `${info.file}|${info.index}|${!!info.picture}|${c0 ? [c0.x, c0.y, c0.w, c0.h].map((v) => v.toFixed(1)).join(',') : ''}|${window.devicePixelRatio}`;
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
      thumbFor = ''; // draw again when the picture arrives
      ctx.fillStyle = '#6b6878';
      ctx.font = `${12 * dpr}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Drawing the slide…', cw / 2, ch / 2);
    }
    const c = info.crop;
    if (!c) return;
    const k = cw / s.width;
    const box = { x: c.x * k, y: c.y * k, w: c.w * k, h: c.h * k };
    const whole = c.w >= s.width - 0.5 && c.h >= s.height - 0.5;
    if (!whole) {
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

  // ---- the snapshot strip
  const stripCache = new Map<string, HTMLCanvasElement>();
  let stripFor = '';
  function drawStrip(info: DeckInfo): void {
    const key = `${info.file}|${info.snapshots.map((s) => `${s.slide}:${[s.rect.x, s.rect.y, s.rect.w, s.rect.h].map((v) => v.toFixed(0)).join(',')}`).join(';')}|${info.snapshot}`;
    if (key === stripFor) return;
    stripFor = key;
    strip.replaceChildren(
      ...info.snapshots.map((sn, i) => {
        const item = el('div', 'snap');
        item.setAttribute('role', 'listitem');
        const show = button('', 'snap-show', () => actions.showSnapshot(i), `Show snapshot ${i + 1}, from ${info.slides[sn.slide]?.name ?? 'a slide'}`);
        const ckey = `${info.file}|${sn.slide}|${sn.rect.x},${sn.rect.y},${sn.rect.w},${sn.rect.h}`;
        let canvas = stripCache.get(ckey);
        if (!canvas) {
          const c = el('canvas', 'snap-pic');
          c.width = 120;
          c.height = 72;
          canvas = c;
          stripCache.set(ckey, c);
          void actions.smallPicture(sn.slide).then((pic) => {
            if (!pic) return;
            const ctx = c.getContext('2d')!;
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, c.width, c.height);
            const r = sn.rect;
            const fit = Math.min(c.width / r.w, c.height / r.h);
            const dw = r.w * fit;
            const dh = r.h * fit;
            try {
              ctx.drawImage(pic.bitmap, r.x * pic.scale, r.y * pic.scale, r.w * pic.scale, r.h * pic.scale, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
            } catch {
              // the picture was let go meanwhile; it is drawn again next time
              stripCache.delete(ckey);
            }
          });
        }
        show.append(canvas, el('span', 'snap-num', String(i + 1)));
        const remove = button('×', 'snap-del', () => actions.removeSnapshot(i), `Delete snapshot ${i + 1}`);
        item.classList.toggle('on', info.snapshot === i);
        item.append(show, remove);
        return item;
      }),
    );
  }

  // ---- the snapshot picker: the slide large, over Meet (only the presenter sees it); drag to box a part
  const overlay = el('div', 'picker');
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Take a snapshot');
  overlay.tabIndex = -1;
  const pickerCard = el('div', 'picker-card');
  const pPrev = button('‹', 'small nav-btn', () => pickerGo(pickSlide - 1), 'Previous slide');
  const pNext = button('›', 'small nav-btn', () => pickerGo(pickSlide + 1), 'Next slide');
  const pName = el('span', 'slide-name');
  const pClose = button('×', 'icon', () => closePicker(), 'Close');
  const pHead = el('div', 'picker-head');
  pHead.append(el('span', 'picker-title', 'Take a snapshot'), pPrev, pName, pNext, pClose);
  const stage = el('div', 'stage');
  const stageCanvas = el('canvas', 'stage-pic');
  const sel = el('div', 'sel');
  sel.hidden = true;
  stage.append(stageCanvas, sel);
  const pHint = el('p', 'note', 'Drag on the slide to box the part you want. Drag inside the box to move it.');
  const present = button('Present this part', 'main', () => finish(true));
  const keep = button('Save for later', 'small', () => finish(false));
  const cancel = button('Cancel', 'small', () => closePicker());
  const pFoot = el('div', 'picker-foot');
  pFoot.append(pHint, keep, cancel, present);
  pickerCard.append(pHead, stage, pFoot);
  overlay.append(pickerCard);
  overlayRoot.append(overlay);

  let pickSlide = 0;
  let pickSize = { w: 1, h: 1 };
  let box: Rect | null = null; // in slide pixels
  let returnFocus: HTMLElement | null = null;

  function stageScale(): number {
    const r = stageCanvas.getBoundingClientRect();
    return r.width / pickSize.w;
  }
  function placeSel(): void {
    sel.hidden = !box;
    present.disabled = keep.disabled = !box;
    if (!box) return;
    const k = stageScale();
    sel.style.left = `${box.x * k}px`;
    sel.style.top = `${box.y * k}px`;
    sel.style.width = `${box.w * k}px`;
    sel.style.height = `${box.h * k}px`;
  }
  async function pickerGo(i: number): Promise<void> {
    const n = last?.slides.length ?? 0;
    if (!n) return;
    pickSlide = ((i % n) + n) % n;
    const s = last!.slides[pickSlide];
    pName.textContent = `${s.name} · ${pickSlide + 1} of ${n}`;
    box = null;
    placeSel();
    pickSize = { w: s.width, h: s.height };
    // the stage: as big as the window allows, in the slide's shape
    const maxW = Math.min(window.innerWidth * 0.9, 1280) - 32;
    const maxH = window.innerHeight * 0.92 - 150;
    const k = Math.min(maxW / s.width, maxH / s.height);
    const w = Math.max(200, s.width * k);
    const h = Math.max(120, s.height * k);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    stageCanvas.width = Math.round(w * dpr);
    stageCanvas.height = Math.round(h * dpr);
    stageCanvas.style.width = `${w}px`;
    stageCanvas.style.height = `${h}px`;
    stage.style.width = `${w}px`;
    stage.style.height = `${h}px`;
    const ctx = stageCanvas.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, stageCanvas.width, stageCanvas.height);
    const pic = await actions.fullPicture(pickSlide);
    if (!pic || overlay.hidden) return;
    ctx.imageSmoothingQuality = 'high';
    try {
      ctx.drawImage(pic.bitmap, 0, 0, stageCanvas.width, stageCanvas.height); // once per slide, not on every move
    } catch {
      // the picture was let go meanwhile
    }
  }
  function openPicker(i: number): void {
    if (!last || last.state !== 'ready') return;
    returnFocus = (overlayRoot.activeElement as HTMLElement | null) ?? null;
    overlay.hidden = false;
    void pickerGo(i);
    overlay.focus({ preventScroll: true });
  }
  function closePicker(): void {
    overlay.hidden = true;
    box = null;
    returnFocus?.focus({ preventScroll: true });
  }
  function finish(presentIt: boolean): void {
    if (!box) return;
    actions.addSnapshot(pickSlide, box, presentIt);
    closePicker();
  }

  let drag: { id: number; mode: 'new' | 'move'; x0: number; y0: number; start: Rect | null } | null = null;
  const stagePoint = (e: PointerEvent): { x: number; y: number } => {
    const r = stageCanvas.getBoundingClientRect();
    const k = stageScale();
    return { x: Math.max(0, Math.min(pickSize.w, (e.clientX - r.left) / k)), y: Math.max(0, Math.min(pickSize.h, (e.clientY - r.top) / k)) };
  };
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const p = stagePoint(e);
    const inside = !!box && p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
    drag = { id: e.pointerId, mode: inside ? 'move' : 'new', x0: p.x, y0: p.y, start: box ? { ...box } : null };
    if (!inside) box = { x: p.x, y: p.y, w: 0, h: 0 };
    try {
      stage.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is already gone
    }
    placeSel();
    e.preventDefault();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id || !box) return;
    const p = stagePoint(e);
    if (drag.mode === 'new') {
      box = { x: Math.min(drag.x0, p.x), y: Math.min(drag.y0, p.y), w: Math.abs(p.x - drag.x0), h: Math.abs(p.y - drag.y0) };
    } else if (drag.start) {
      const s = drag.start;
      box = { ...s, x: Math.max(0, Math.min(pickSize.w - s.w, s.x + p.x - drag.x0)), y: Math.max(0, Math.min(pickSize.h - s.h, s.y + p.y - drag.y0)) };
    }
    placeSel(); // a positioned box: the slide's picture is not redrawn while dragging
  });
  const endDrag = (e: PointerEvent): void => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    if (box && (box.w < 12 || box.h < 12)) box = null; // a click, not a box
    placeSel();
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  overlay.addEventListener('keydown', (e) => {
    e.stopPropagation(); // keys here are the picker's, never Meet's
    if (e.key === 'Escape') closePicker();
    else if (e.key === 'ArrowLeft') void pickerGo(pickSlide - 1);
    else if (e.key === 'ArrowRight') void pickerGo(pickSlide + 1);
    else if (e.key === 'Enter' && box && !(e.target instanceof HTMLButtonElement)) finish(true);
    else return;
    e.preventDefault();
  });
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) closePicker(); // a click on the dimmed backdrop
  });
  const gone = new AbortController();
  window.addEventListener(
    'resize',
    () => {
      if (!overlay.hidden) void pickerGo(pickSlide);
    },
    { signal: gone.signal },
  );

  return {
    section,
    pickerOpen: () => !overlay.hidden,
    destroy() {
      overlay.hidden = true;
      box = null;
      gone.abort();
    },
    onKey(e) {
      if (!last || last.state !== 'ready' || e.metaKey || e.ctrlKey || e.altKey) return false;
      const specific = last.mode === 'specific';
      const keys: Record<string, () => void> = {
        ArrowLeft: () => actions.prev(),
        ArrowRight: () => actions.next(),
        PageUp: () => actions.prev(),
        PageDown: () => actions.next(),
        ArrowUp: () => actions.resizeBy(1.08),
        ArrowDown: () => actions.resizeBy(1 / 1.08),
        p: () => actions.toggle(),
        P: () => actions.toggle(),
        s: () => openPicker(last?.index ?? 0),
        S: () => openPicker(last?.index ?? 0),
        e: () => actions.setMode(specific ? 'entire' : 'specific'),
        E: () => actions.setMode(specific ? 'entire' : 'specific'),
      };
      if (!specific) {
        keys['+'] = () => actions.zoomBy(1.25);
        keys['='] = () => actions.zoomBy(1.25);
        keys['-'] = () => actions.zoomBy(0.8);
        keys['0'] = () => actions.home();
      }
      const k = keys[e.key];
      if (!k) return false;
      k();
      return true;
    },
    update(info) {
      last = info;
      const open = info.state === 'ready';
      drop.hidden = open || info.state === 'reading';
      ready.hidden = !open;
      message.hidden = !info.error && info.state !== 'reading';
      message.textContent = info.state === 'reading' ? `Reading ${info.file}…` : info.error;
      message.classList.toggle('busy', info.state === 'reading');
      if (!open) {
        if (!overlay.hidden) closePicker();
        return;
      }
      const s = info.slides[info.index];
      const specific = info.mode === 'specific';
      modeEntire.setAttribute('aria-pressed', String(!specific));
      modeSpecific.setAttribute('aria-pressed', String(specific));
      entireView.hidden = specific;
      specificView.hidden = !specific;
      empty.hidden = info.snapshots.length > 0;
      if (specific) {
        const k = info.snapshot;
        where.textContent = k >= 0 ? `Snapshot ${k + 1} of ${info.snapshots.length} · ${s.name}` : info.snapshots.length ? 'Pick a snapshot' : 'No snapshots yet';
        prev.disabled = next.disabled = info.snapshots.length < 2 && k >= 0;
        drawStrip(info);
      } else {
        where.textContent = `${s.name} · ${info.index + 1} of ${info.slides.length}`;
        prev.disabled = next.disabled = info.slides.length < 2;
        thumb.setAttribute('aria-label', `${s.name}. The box shows the part in your video.`);
        drawThumb(info);
        const key = `${info.file}|${info.index}|${s.charts.map((c) => c.label).join('|')}`;
        if (key !== chipsFor) {
          chipsFor = key;
          chips.replaceChildren(button('Whole slide', 'chip', () => actions.home()), ...s.charts.map((c, i) => Object.assign(button(c.label, 'chip', () => actions.chart(i)), { title: `Zoom to ${c.label}` })));
        }
        const c = info.crop;
        const whole = !!c && c.w >= s.width - 0.5 && c.h >= s.height - 0.5;
        [...chips.children].forEach((b, i) => {
          const on = i === 0 ? whole : !!c && sameRect(c, s.charts[i - 1].rect);
          b.classList.toggle('on', on);
          b.setAttribute('aria-pressed', String(on));
        });
        chips.hidden = s.charts.length === 0;
        const focused = (section.getRootNode() as ShadowRoot).activeElement ?? null;
        if (focused !== zoom) zoom.value = String(info.zoom);
      }
      const focused = (section.getRootNode() as ShadowRoot).activeElement ?? null;
      if (focused !== size) size.value = String(info.size);
      for (const [p, b] of placeButtons) {
        b.classList.toggle('on', info.place === p);
        b.setAttribute('aria-pressed', String(info.place === p));
      }
      const on = info.visible && info.shown === 'slides'; // the card may be showing the Text or Picture tab's instead
      main.textContent = on ? 'Hide from my video' : 'Show in my video';
      main.setAttribute('aria-pressed', String(on));
      fileName.textContent = info.file;
      fileName.title = info.file;
      const bits: string[] = [];
      if (s.truncated) bits.push('This sheet is large, so only its top-left part is shown.');
      if (s.missing.length) bits.push(`Not shown on this ${info.kind === 'pptx' ? 'slide' : 'sheet'}: ${s.missing.join(', ')}.`);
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
