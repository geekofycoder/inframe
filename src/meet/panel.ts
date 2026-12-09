// The panel the bookmark adds to Meet: whether it is working, the presentation controls (deck-panel.ts), a small copy of the
// video everyone else sees (the right way round, as Meet's own preview is a mirror), and the keys. It is in a shadow root so
// Meet's styles do not touch it, and made with the DOM's own calls (no HTML strings) because Meet requires Trusted Types.
//
// Keys work only while the panel has focus (click on it), so typing in Meet's chat never changes a slide; a "Keys on" badge in
// the title bar shows when they do. Drag the title bar to move the panel (the arrow keys on it move it too); click it to fold.
// The × at its right closes the tool (main.ts lets everything go); the bookmark opens a fresh one.
//
// Four tabs: Slides (deck-panel.ts), Text, Picture and Caption (paste-panel.ts). The main card shows one of Slides, Text and
// Picture at a time; the caption is a second card that can show beside it. A dot on a tab marks what is in the video. A paste on the panel (and only on the panel, so Meet's chat is untouched) goes to Text when the clipboard has
// words, else to Picture when it has a picture; a dropped picture goes to Picture, a dropped .pptx or .xlsx to Slides. Pasted
// or dropped text or pictures are never shown until Show: if that tab is in the video, the card is taken out first.

import { BRAND } from '../brand.ts';
import { createDeckSection } from './deck-panel.ts';
import type { DeckActions } from './deck-panel.ts';
import type { DeckInfo, Source } from './deck.ts';
import { createPictureSection, createTextSection } from './paste-panel.ts';
import type { PasteActions, TextCardActions } from './paste-panel.ts';
import type { CaptionInfo } from './caption.ts';
import { looksLikePicture } from './clip.ts';

export interface PanelInfo {
  state: 'busy' | 'warn' | 'live' | 'error';
  status: string;
  hint: string;
  /** "Lock my gestures" is on: the hands do nothing. */
  locked: boolean;
  deck: DeckInfo;
  caption: CaptionInfo;
}

/** The Caption tab's card: its text controls, and the preview's drag and scroll. */
export interface CaptionActions extends TextCardActions {
  dragBy(dxShare: number, dyShare: number): void;
  resizeShown(factor: number): void;
}

export interface PanelActions extends DeckActions, PasteActions {
  /** The × in the title bar. */
  close(): void;
  /** "Lock my gestures" / "Unlock my gestures" (and the L key). */
  toggleLock(): void;
  /** Scrolling on the card in the preview: the text's size while text is shown, else the card's size. */
  resizeShown(factor: number): void;
  /** The caption: a second, small text card. */
  caption: CaptionActions;
}

export interface Panel {
  host: HTMLElement;
  /** Takes the panel off the page and stops listening to the window. */
  destroy(): void;
  update(info: PanelInfo): void;
  setOpen(open: boolean): void;
  /** The small copy of the video others see. Draw on it a few times a second while it is shown. */
  preview: HTMLCanvasElement;
  previewShown(): boolean;
  /** Whether the panel has focus, so its keys work. */
  keysActive(): boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const POSITION_KEY = `${BRAND.id}:panel-position`;
const PREVIEW_KEY = `${BRAND.id}:preview-open`;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage blocked: the setting lasts until the page reloads
  }
}

export function createPanel(actions: PanelActions): Panel {
  const host = el('div');
  host.id = `${BRAND.id}-panel`;
  const root = host.attachShadow({ mode: 'open' });
  const style = el('style', undefined, CSS);

  const statusText = el('span', 'status-text', 'Starting…');
  const keysBadge = el('span', 'keys', 'Keys on');
  keysBadge.title = 'The panel has focus: paste text or a picture, ← → change slide, ↑ ↓ size, + − zoom, P show or hide, S snapshot, E switch Entire and Specific.';
  const head = el('button', 'head');
  head.type = 'button';
  head.setAttribute('aria-expanded', 'true');
  head.title = 'Drag to move. Click to show or hide. Arrow keys move it too.';
  head.append(el('span', 'dot'), el('span', 'title', BRAND.name), keysBadge, statusText);
  const closeButton = el('button', 'close', '×');
  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', `Close ${BRAND.name}`);
  closeButton.title = `Close ${BRAND.name}: the slide leaves your video and the file is let go. Click the bookmark to start again.`;
  closeButton.addEventListener('click', () => actions.close());
  const bar = el('div', 'bar');
  bar.append(head, closeButton);

  const hint = el('p', 'hint');
  hint.hidden = true;
  const deck = createDeckSection(actions, root);
  const text = createTextSection({ setText: (patch) => actions.setText(patch), toggle: () => actions.toggleText(), hideIf: () => actions.hideIf('text'), place: (p) => actions.place(p) });
  const picture = createPictureSection(actions);
  const captionTab = createTextSection(actions.caption, true);

  // ---- the tabs: what the controls below are for (not what is in the video: that is whatever was last shown)
  const tabList = el('div', 'tabs');
  tabList.setAttribute('role', 'tablist');
  type Tab = Source | 'caption';
  const tabs = new Map<Tab, { button: HTMLButtonElement; section: HTMLElement }>();
  let tab: Tab = 'slides';
  for (const [name, key, section] of [['Slides', 'slides', deck.section], ['Text', 'text', text.section], ['Picture', 'picture', picture.section], ['Caption', 'caption', captionTab.section]] as const) {
    const b = el('button', 'tab', name);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => setTab(key));
    tabList.append(b);
    tabs.set(key, { button: b, section });
  }
  function setTab(t: Tab): void {
    tab = t;
    for (const [k, { button, section }] of tabs) {
      button.setAttribute('aria-selected', String(k === t));
      section.hidden = k !== t;
    }
  }
  setTab('slides');

  // ---- what others see: the video that is sent, not mirrored
  const preview = el('canvas', 'preview');
  preview.width = 256;
  preview.height = 144;
  preview.setAttribute('role', 'img');
  preview.setAttribute('aria-label', 'What others in the call see');
  const previewToggle = el('button', 'preview-label', 'What others see');
  previewToggle.type = 'button';
  let previewOpen = read(PREVIEW_KEY, true);
  const setPreview = (open: boolean): void => {
    previewOpen = open;
    preview.hidden = !open;
    previewToggle.setAttribute('aria-expanded', String(open));
    write(PREVIEW_KEY, open);
  };
  previewToggle.addEventListener('click', () => setPreview(!previewOpen));
  setPreview(previewOpen);
  const previewBlock = el('div', 'preview-block');
  previewBlock.hidden = true; // shown only while something is in the video
  previewBlock.append(previewToggle, preview);

  // the card can be dragged on the preview, and resized by scrolling on it; the preview is not mirrored, so it moves the way the mouse does
  // (the caption is drawn on top, so it is the one under the mouse where they overlap)
  let deckNow: DeckInfo | null = null;
  let captionNow: CaptionInfo | null = null;
  const overCard = (e: PointerEvent | WheelEvent): 'caption' | 'deck' | null => {
    const b = preview.getBoundingClientRect();
    const hit = (c: { x: number; y: number; w: number; h: number } | null, f: { w: number; h: number } | null): boolean => {
      if (!c || !f) return false;
      const x = ((e.clientX - b.left) / b.width) * f.w;
      const y = ((e.clientY - b.top) / b.height) * f.h;
      return x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h;
    };
    if (captionNow?.visible && hit(captionNow.card, captionNow.frame)) return 'caption';
    if (deckNow?.visible && hit(deckNow.card, deckNow.frame)) return 'deck';
    return null;
  };
  let previewDrag: { id: number; x: number; y: number; card: 'caption' | 'deck' } | null = null;
  preview.addEventListener('pointerdown', (e) => {
    const over = e.button === 0 ? overCard(e) : null;
    if (!over) return;
    previewDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, card: over };
    preview.classList.add('dragging');
    try {
      preview.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is already gone
    }
    e.preventDefault();
  });
  preview.addEventListener('pointermove', (e) => {
    if (!previewDrag || e.pointerId !== previewDrag.id) {
      preview.classList.toggle('over-card', !!overCard(e));
      return;
    }
    const b = preview.getBoundingClientRect();
    (previewDrag.card === 'caption' ? actions.caption : actions).dragBy((e.clientX - previewDrag.x) / b.width, (e.clientY - previewDrag.y) / b.height);
    previewDrag.x = e.clientX;
    previewDrag.y = e.clientY;
  });
  const endPreviewDrag = (e: PointerEvent): void => {
    if (previewDrag && e.pointerId === previewDrag.id) {
      previewDrag = null;
      preview.classList.remove('dragging');
    }
  };
  preview.addEventListener('pointerup', endPreviewDrag);
  preview.addEventListener('pointercancel', endPreviewDrag);
  preview.addEventListener(
    'wheel',
    (e) => {
      const over = overCard(e);
      if (!over) return;
      e.preventDefault();
      (over === 'caption' ? actions.caption : actions).resizeShown(Math.exp(-e.deltaY * 0.0025));
    },
    { passive: false },
  );

  const foot = el('p', 'foot', `Click the panel, then: ${/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘V' : 'Ctrl+V'} paste text or a picture · ← → slide · ↑ ↓ size · + − zoom · P show or hide · S snapshot · E Entire or Specific. Hold up two fingers and move your hand to move the card nearest it in your video. Your own Meet preview is a mirror; others see the writing the right way round.`);
  const body = el('div', 'body');
  // lock the hands while presenting, so talking with your hands never moves or resizes the card; unlock to use them again
  const lock = el('button', 'small wide lock', 'Lock my gestures');
  lock.type = 'button';
  lock.title = 'Stops your hands moving or resizing the card (L). Press again to use them.';
  lock.addEventListener('click', () => actions.toggleLock());
  body.append(tabList, hint, deck.section, text.section, picture.section, captionTab.section, lock, previewBlock, foot);
  const card = el('section', 'panel');
  card.tabIndex = -1;
  card.setAttribute('aria-label', `${BRAND.name} panel`);
  card.append(bar, body);
  root.append(style, card);
  (document.body || document.documentElement).append(host);

  // ---- keys: only while the panel has focus. A click on the panel's background gives it focus.
  card.addEventListener('pointerdown', (e) => {
    const t = e.target as HTMLElement;
    if (t === card || t.classList.contains('body') || t.classList.contains('view') || t.classList.contains('ready') || t.classList.contains('note') || t.classList.contains('foot')) card.focus({ preventScroll: true });
  });
  card.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t === head || t === closeButton) return; // the title bar's arrow keys move the panel (its own handler)
    if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement) {
      if (t.type === 'range' || t instanceof HTMLSelectElement) e.stopPropagation(); // a slider or list keeps its own arrow keys
      return;
    }
    if (t instanceof HTMLTextAreaElement || t.isContentEditable) return; // typing (it stops its own keys going further)
    const lockKey = (e.key === 'l' || e.key === 'L') && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (lockKey) actions.toggleLock();
    const used = lockKey || (tab === 'slides' ? deck.onKey(e) : tab === 'text' ? text.onKey(e) : tab === 'caption' ? captionTab.onKey(e) : picture.onKey(e));
    if (used) {
      e.preventDefault();
      e.stopPropagation(); // keys used here are not Meet's shortcuts
    }
  });

  // typing in the text box: the "Keys on" badge would be wrong (the keys type)
  for (const box of [text.box, captionTab.box]) {
    box.addEventListener('focus', () => card.classList.add('typing'));
    box.addEventListener('blur', () => card.classList.remove('typing'));
  }

  // a paste on the panel: words go to Text (in place of what is there), else a picture goes to Picture. Neither is shown in
  // the video until the person presses Show. A paste into the text box itself goes in at the cursor, as in any text box.
  card.addEventListener('paste', (e) => {
    const data = e.clipboardData;
    if (!data) return;
    const words = data.getData('text/plain');
    const file = [...data.files].find((f) => looksLikePicture(f)) ?? [...data.items].find((i) => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile() ?? null;
    const inBox = e.composedPath()[0] === text.box;
    if (words.trim() && e.composedPath()[0] === captionTab.box) {
      actions.caption.hideIf(); // into the caption's own box, at the cursor; it waits for Show like any paste
      return;
    }
    if (words.trim()) {
      actions.hideIf('text'); // what is pasted is not in the video until the person presses Show
      if (inBox) return; // it goes in at the cursor, as in any text box
      e.preventDefault();
      setOpen(true);
      setTab('text');
      text.fill(words);
    } else if (file) {
      e.preventDefault();
      actions.hideIf('picture');
      setOpen(true);
      setTab('picture');
      actions.openPicture(file, file.name && !/^image\.\w+$/.test(file.name) ? file.name : 'Pasted picture');
    }
  });

  // a file dropped anywhere on the panel opens: a picture in Picture, a .pptx or .xlsx in Slides; dropped words go to Text
  card.addEventListener('dragover', (e) => {
    const types = e.dataTransfer?.types ?? [];
    if (!types.includes('Files') && !types.includes('text/plain')) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    card.classList.add('dropping');
  });
  card.addEventListener('dragleave', (e) => {
    if (!card.contains(e.relatedTarget as Node | null)) card.classList.remove('dropping');
  });
  card.addEventListener('drop', (e) => {
    card.classList.remove('dropping');
    const f = e.dataTransfer?.files?.[0];
    if (f) {
      e.preventDefault();
      setOpen(true);
      if (looksLikePicture(f)) {
        actions.hideIf('picture');
        setTab('picture');
        actions.openPicture(f, f.name);
      } else {
        setTab('slides');
        actions.openFile(f);
      }
      return;
    }
    const words = e.dataTransfer?.getData('text/plain') ?? '';
    if (!words.trim()) return;
    if (e.composedPath()[0] === captionTab.box) {
      actions.caption.hideIf();
      return; // dropped on the caption's box: it goes in where it lands
    }
    actions.hideIf('text');
    if (e.composedPath()[0] === text.box) return; // dropped on the box: it goes in where it lands
    e.preventDefault();
    setOpen(true);
    setTab('text');
    text.fill(words);
  });

  const setOpen = (open: boolean): void => {
    card.classList.toggle('closed', !open);
    head.setAttribute('aria-expanded', String(open));
    keepInView();
  };

  // ---- moving the panel: drag the title bar (or use the arrow keys on it). The spot is remembered, and the panel goes back
  // to it whenever its size changes (pushed in by the window's edge while it is tall, it returns when it is shorter again).
  const MARGIN = 8;
  let home: { x: number; y: number } | null = null;
  function place(x: number, y: number, save = false): void {
    const maxX = Math.max(MARGIN, window.innerWidth - card.offsetWidth - MARGIN);
    const maxY = Math.max(MARGIN, window.innerHeight - card.offsetHeight - MARGIN);
    const left = Math.round(Math.min(Math.max(x, MARGIN), maxX));
    const top = Math.round(Math.min(Math.max(y, MARGIN), maxY));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    if (save) {
      write(POSITION_KEY, { x: left, y: top });
      home = { x: left, y: top };
    }
  }
  function keepInView(): void {
    if (home) place(home.x, home.y);
    else place(card.offsetLeft, card.offsetTop);
  }

  let drag: { id: number; dx: number; dy: number; x0: number; y0: number } | null = null;
  let dragged = false; // a press that moved the panel is not also a click
  head.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { id: e.pointerId, dx: e.clientX - card.offsetLeft, dy: e.clientY - card.offsetTop, x0: e.clientX, y0: e.clientY };
    dragged = false;
    // take hold of the pointer at once: a quick flick can jump further in one step than the title bar is tall
    try {
      head.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is already gone
    }
  });
  head.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!dragged) {
      if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return; // still a click
      dragged = true;
      card.classList.add('dragging');
    }
    place(e.clientX - drag.dx, e.clientY - drag.dy);
  });
  const endDrag = (e: PointerEvent): void => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    card.classList.remove('dragging');
    if (dragged) place(card.offsetLeft, card.offsetTop, true);
  };
  head.addEventListener('pointerup', endDrag);
  head.addEventListener('pointercancel', endDrag);
  head.addEventListener('click', (e) => {
    if (dragged) {
      dragged = false;
      e.preventDefault();
      return;
    }
    setOpen(card.classList.contains('closed'));
  });
  head.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 60 : 16;
    const move = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[e.key];
    if (!move) return;
    e.preventDefault();
    e.stopPropagation(); // arrow keys pressed here are not Meet's shortcuts
    place(card.offsetLeft + move[0], card.offsetTop + move[1], true);
  });
  const gone = new AbortController();
  window.addEventListener('resize', keepInView, { signal: gone.signal });
  const sizeWatch = new ResizeObserver(() => keepInView());
  sizeWatch.observe(card);

  const saved = read<{ x: number; y: number } | null>(POSITION_KEY, null);
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) home = { x: saved.x, y: saved.y };
  setOpen(true); // a click on the bookmark always shows the whole panel

  return {
    host,
    setOpen,
    destroy() {
      deck.destroy();
      text.destroy();
      picture.destroy();
      captionTab.destroy();
      gone.abort();
      sizeWatch.disconnect();
      host.remove();
    },
    preview,
    previewShown: () => !card.classList.contains('closed') && !previewBlock.hidden && previewOpen,
    keysActive: () => card.matches(':focus-within') && !deck.pickerOpen() && !card.classList.contains('typing'),
    update(info) {
      deck.update(info.deck);
      text.update({ text: info.deck.text, on: info.deck.visible && info.deck.shown === 'text', place: info.deck.place });
      picture.update(info.deck);
      captionTab.update({ text: info.caption.text, on: info.caption.visible, place: info.caption.place, vplace: info.caption.vplace });
      const anyVisible = info.deck.visible || info.caption.visible;
      lock.textContent = info.locked ? 'Unlock my gestures' : 'Lock my gestures';
      lock.setAttribute('aria-pressed', String(info.locked));
      lock.classList.toggle('on', info.locked);
      lock.hidden = !anyVisible && !info.locked; // only while something is in the video (the panel stays short)
      for (const [k, { button }] of tabs) button.classList.toggle('live', k === 'caption' ? info.caption.visible : info.deck.visible && info.deck.shown === k);
      deckNow = info.deck;
      captionNow = info.caption;
      previewBlock.hidden = !anyVisible;
      preview.title = anyVisible ? 'Drag a card here to move it. Scroll on it to resize it.' : '';
      card.dataset.state = info.state;
      statusText.textContent = info.status;
      hint.hidden = !info.hint;
      hint.textContent = info.hint;
    },
  };
}

const CSS = `
  :host { all: initial; --surface: #1f1e25; --surface-2: #2a2932; --ink: #ecebf2; --muted: #b3afc1; --line: #3a3843; --accent: #46c2b4; --ok: #6fd3a0; --warn: #f2c467; --danger: #ff9b8f; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .panel {
    position: fixed; top: 16px; left: 16px; z-index: 2147483646; width: 300px; max-height: calc(100vh - 32px); overflow: auto; outline: none;
    color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: 12px;
    box-shadow: 0 8px 28px rgba(0,0,0,.45), 0 1px 3px rgba(0,0,0,.4); font: 13px/1.45 "Google Sans", Roboto, system-ui, sans-serif; text-align: left; }
  .panel:focus-within { border-color: #4a6b67; }
  .panel.closed .body { display: none; }
  .panel.dropping { outline: 2px dashed var(--accent); outline-offset: -4px; }
  button { font: inherit; color: inherit; }
  .bar { display: flex; align-items: center; gap: 2px; padding-right: 6px; }
  .head { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; padding: 10px 6px 10px 12px; cursor: grab; touch-action: none; user-select: none; border-radius: 12px; }
  .close { all: unset; box-sizing: border-box; flex: none; width: 28px; height: 28px; border-radius: 8px; text-align: center; line-height: 27px; font-size: 19px; color: var(--muted); cursor: pointer; }
  .close:hover { background: var(--surface-2); color: var(--ink); }
  .close:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .panel.dragging { box-shadow: 0 16px 40px rgba(0,0,0,.55), 0 2px 6px rgba(0,0,0,.4); }
  .panel.dragging .head { cursor: grabbing; }
  .head:hover { background: var(--surface-2); }
  .head:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #8d889c; }
  .panel[data-state="live"] .dot { background: var(--ok); }
  .panel[data-state="busy"] .dot, .panel[data-state="warn"] .dot { background: var(--warn); }
  .panel[data-state="error"] .dot { background: var(--danger); }
  .title { font-weight: 600; font-size: 13.5px; }
  .keys { display: none; padding: 1px 6px; border-radius: 999px; background: #1d3b38; color: #c9f1ec; font-size: 11px; font-weight: 600; }
  .panel:focus-within .keys { display: inline-block; }
  .panel.typing .keys { display: none; }
  .tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--line); margin: 0 -2px; }
  .tab { all: unset; box-sizing: border-box; position: relative; padding: 6px 8px 7px; white-space: nowrap; margin-bottom: -1px; border-bottom: 2px solid transparent; color: var(--muted); font-size: 12.5px; font-weight: 600; cursor: pointer; border-radius: 6px 6px 0 0; }
  .tab:hover { color: var(--ink); }
  .tab[aria-selected="true"] { color: var(--ink); border-bottom-color: var(--accent); }
  .tab.live::after { content: ''; display: inline-block; width: 6px; height: 6px; margin-left: 6px; vertical-align: 2px; border-radius: 50%; background: var(--ok); }
  .text-box { box-sizing: border-box; width: 100%; min-height: 84px; max-height: 220px; resize: vertical; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface-2); color: var(--ink); font: 13px/1.45 "Google Sans", Roboto, system-ui, sans-serif; }
  .text-box.short { min-height: 52px; }
  .text-box::placeholder { color: #8d889c; }
  .text-box:focus { outline: 2px solid var(--accent); outline-offset: 0; border-color: transparent; }
  .select { width: 100%; padding: 5px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface-2); color: var(--ink); font: inherit; }
  .field.with-value { grid-template-columns: 48px 1fr 30px; }
  .value { color: var(--muted); font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; }
  .text-preview { display: block; justify-self: center; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,.4); }
  .status-text { margin-left: auto; color: var(--muted); font-size: 12px; text-align: right; }
  .body { display: grid; gap: 10px; padding: 0 12px 12px; }
  .hint { margin: 0; padding: 8px 10px; border-radius: 8px; background: #3a3020; color: var(--warn); font-size: 12px; }
  .hint.busy { background: var(--surface-2); color: var(--muted); }
  .main { padding: 9px 12px; border: 0; border-radius: 8px; background: var(--accent); color: #06201d; font-weight: 600; cursor: pointer; }
  .main:disabled { opacity: .45; cursor: default; }
  .main:active, .small:active, .chip:active, .seg:active { transform: scale(.97); }
  .main:focus-visible, .small:focus-visible, input:focus-visible, .tab:focus-visible, .select:focus-visible, .chip:focus-visible, .link:focus-visible, .thumb:focus-visible, .seg:focus-visible, .snap-show:focus-visible, .snap-del:focus-visible, .icon:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .field { display: grid; grid-template-columns: 48px 1fr; align-items: center; gap: 8px; }
  .field > span { color: var(--muted); font-size: 12px; }
  input[type="range"] { width: 100%; accent-color: var(--accent); }
  .row { display: flex; gap: 6px; flex-wrap: wrap; }
  .small { padding: 5px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface-2); cursor: pointer; }
  .small:hover { border-color: var(--accent); }
  .small:disabled { opacity: .45; cursor: default; }
  .small.wide { width: 100%; }
  .small.on, .chip.on { border-color: var(--accent); background: #1d3b38; color: #c9f1ec; }
  .deck, .ready, .view { display: grid; gap: 10px; }
  .drop { display: grid; gap: 8px; padding: 14px 12px; border: 1.5px dashed var(--line); border-radius: 10px; text-align: center; }
  .drop .row { justify-content: center; }
  .drop-title { margin: 0; font-weight: 600; }
  .drop-text { margin: 0; color: var(--muted); font-size: 12px; }
  .segs { display: grid; grid-template-columns: 1fr 1fr; gap: 2px; padding: 3px; border-radius: 9px; background: var(--surface-2); }
  .seg { all: unset; box-sizing: border-box; text-align: center; padding: 6px 6px; border-radius: 7px; color: var(--muted); font-size: 12px; font-weight: 600; cursor: pointer; }
  .seg:hover { color: var(--ink); }
  .seg[aria-pressed="true"] { background: var(--surface); color: var(--ink); box-shadow: 0 1px 2px rgba(0,0,0,.35); }
  .nav { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 6px; }
  .nav-btn { min-width: 32px; font-size: 16px; line-height: 1; padding: 4px 8px; }
  .slide-name { text-align: center; font-size: 12.5px; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .thumb-box { display: flex; justify-content: center; padding: 6px; border-radius: 10px; background: var(--surface-2); }
  .thumb { display: block; border-radius: 4px; cursor: grab; touch-action: none; }
  .thumb:active { cursor: grabbing; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chip { padding: 4px 9px; border: 1px solid var(--line); border-radius: 999px; background: transparent; font-size: 12px; cursor: pointer; max-width: calc(50% - 3px); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chip:hover { border-color: var(--accent); }
  .strip { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
  .snap { position: relative; border-radius: 8px; border: 1px solid var(--line); background: var(--surface-2); }
  .snap.on { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
  .snap-show { all: unset; box-sizing: border-box; display: block; width: 100%; padding: 4px; cursor: pointer; border-radius: 8px; }
  .snap-pic { display: block; width: 100%; height: auto; aspect-ratio: 5 / 3; border-radius: 4px; background: #fff; }
  .snap-num { position: absolute; left: 8px; top: 8px; min-width: 18px; padding: 0 5px; border-radius: 999px; background: rgba(32,33,36,.85); color: #fff; font-size: 11px; font-weight: 600; text-align: center; }
  .snap-del { all: unset; position: absolute; right: 6px; top: 6px; width: 20px; height: 20px; border-radius: 50%; background: rgba(32,33,36,.85); color: #fff; text-align: center; line-height: 20px; cursor: pointer; font-size: 14px; }
  .snap-del:hover { background: #b3261e; }
  .file-row { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 12px; color: var(--muted); }
  .file-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .link { all: unset; cursor: pointer; color: var(--accent); font-size: 12px; border-radius: 4px; }
  .link:hover { text-decoration: underline; }
  .note { margin: 0; color: var(--muted); font-size: 11.5px; }
  .foot { margin: 0; color: var(--muted); font-size: 11.5px; }
  .preview-block { display: grid; gap: 4px; }
  .preview-label { all: unset; cursor: pointer; color: var(--muted); font-size: 12px; border-radius: 4px; }
  .preview-label::after { content: ' ▾'; }
  .preview-label[aria-expanded="false"]::after { content: ' ▸'; }
  .preview-label:hover { color: var(--ink); }
  .preview { display: block; width: 100%; aspect-ratio: 16 / 9; height: auto; border-radius: 8px; background: #111; touch-action: none; }
  .preview.over-card { cursor: grab; }
  .preview.dragging { cursor: grabbing; }
  .picker { position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; background: rgba(10,10,14,.62); outline: none;
    font: 13px/1.45 "Google Sans", Roboto, system-ui, sans-serif; color: #ecebf2; }
  .picker-card { display: grid; gap: 10px; padding: 14px 16px 16px; border-radius: 14px; background: #1f1e25; border: 1px solid #3a3843; box-shadow: 0 20px 60px rgba(0,0,0,.6); max-width: 96vw; }
  .picker-head { display: grid; grid-template-columns: 1fr auto minmax(120px, 360px) auto auto; align-items: center; gap: 8px; }
  .picker-title { font-weight: 600; font-size: 14px; }
  .icon { all: unset; width: 28px; height: 28px; border-radius: 8px; text-align: center; line-height: 28px; font-size: 18px; cursor: pointer; }
  .icon:hover { background: #2a2932; }
  .stage { position: relative; justify-self: center; cursor: crosshair; touch-action: none; user-select: none; border-radius: 6px; overflow: hidden; background: #fff; }
  .stage-pic { display: block; }
  .sel { position: absolute; border: 2px solid #46c2b4; box-shadow: 0 0 0 9999px rgba(10,10,14,.45); cursor: move; pointer-events: none; border-radius: 2px; }
  .picker-foot { display: flex; align-items: center; gap: 8px; }
  .picker-foot .note { flex: 1; }
  .picker-foot .main { padding: 8px 14px; }
  @media (prefers-reduced-motion: reduce) { .main, .small, .chip, .seg { transition: none; } .main:active, .small:active, .chip:active, .seg:active { transform: none; } }
`;
