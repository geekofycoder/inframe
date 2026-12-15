// The panel the bookmark adds to Meet: whether it is working, the presentation controls (deck-panel.ts), a small copy of the
// video everyone else sees (the right way round, as Meet's own preview is a mirror), and the keys. It is in a shadow root so
// Meet's styles do not touch it, and made with the DOM's own calls (no HTML strings) because Meet requires Trusted Types.
//
// Keys work only while the panel has focus (click on it), so typing in Meet's chat never changes a slide; a "Keys on" badge in
// the title bar shows when they do. Drag the title bar to move the panel (the arrow keys on it move it too); click it to fold.
// The × at its right closes the tool (main.ts lets everything go); the bookmark opens a fresh one.
//
// Five tabs: Slides (deck-panel.ts), Text and Picture (paste-panel.ts), Screen (screen-panel.ts) and Terminal (terminal-panel.ts). The main card shows the slides,
// the picture or a shared window (the last shown); the text is its own card, which can show beside it. A dot on a tab marks what is in the video. A paste on the panel (and only on the panel, so Meet's chat is untouched) goes to Text when the clipboard has
// words, else to Picture when it has a picture; a dropped picture goes to Picture, a dropped .pptx or .xlsx to Slides. Pasted
// or dropped text or pictures are never shown until Show: if that tab is in the video, the card is taken out first.

import { BRAND } from '../brand.ts';
import { icon } from './icons.ts';
import { createDeckSection } from './deck-panel.ts';
import type { DeckActions } from './deck-panel.ts';
import type { DeckInfo, Source } from './deck.ts';
import { createFold, createPictureSection, createTextSection } from './paste-panel.ts';
import { createLaserRow, createModeSwitch, createPresenterSection } from './presenter-panel.ts';
import type { FaceStatus, PresenterActions } from './presenter-panel.ts';
import type { LaserInfo } from './laser.ts';
import type { PresenterInfo } from './presenter.ts';
import { createScreenSection } from './screen-panel.ts';
import type { ScreenActions } from './screen-panel.ts';
import { createTerminalSection } from './terminal-panel.ts';
import type { PasteActions, TextCardActions } from './paste-panel.ts';
import type { TextCardInfo } from './text-card.ts';
import { looksLikePicture } from './clip.ts';

export interface PanelInfo {
  state: 'busy' | 'warn' | 'live' | 'error';
  status: string;
  hint: string;
  /** "Lock my gestures" is on: the hands do nothing. */
  locked: boolean;
  deck: DeckInfo;
  text: TextCardInfo;
  /** Presentation mode and the presenter bubble, and what the face model is doing. */
  presenter: PresenterInfo;
  face: FaceStatus;
  /** The finger laser pointer (presentation mode). */
  laser: LaserInfo;
}

/** The text card: the Text tab's controls, and the preview's drag and scroll. */
export interface TextActions extends TextCardActions {
  dragBy(dxShare: number, dyShare: number): void;
  resizeShown(factor: number): void;
}

export interface PanelActions extends DeckActions, PasteActions, ScreenActions {
  /** The address of the site this script came from (the bookmark's data-base); the Terminal tab names the helper package on it. */
  siteBase: string;
  /** The × in the title bar. */
  close(): void;
  /** "Lock my gestures" / "Unlock my gestures" (and the L key). */
  toggleLock(): void;
  /** The text card (its own card, beside the slide or picture). */
  text: TextActions;
  /** Presentation mode: the switch at the top, and the "You" tab (the bubble). */
  presenter: PresenterActions;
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
  /** Where the main card is in the sent frame right now (it eases into place), so the handles on the preview stay on it. */
  cardAt(card: { x: number; y: number; w: number; h: number } | null, frame: { w: number; h: number } | null): void;
  /** Whether the panel has focus, so its keys work. */
  keysActive(): boolean;
  /** The live copy of the camera on the You tab: draw a frame on it a few times a second while `cameraShown()`, then call `camera`. */
  cameraCanvas: HTMLCanvasElement;
  cameraShown(): boolean;
  camera(info: PresenterInfo): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const POSITION_KEY = `${BRAND.id}:panel-position`;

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

  // only what needs attention is said here (the camera is not ready, a hand is moving a card, the hands are locked)
  const statusText = el('span', 'status-text');
  statusText.setAttribute('aria-live', 'polite');
  statusText.hidden = true;
  const head = el('button', 'head');
  head.type = 'button';
  head.setAttribute('aria-expanded', 'true');
  head.title = 'Drag to move. Click to fold. Arrow keys move it too.';
  head.append(icon('mark', 18), el('span', 'title', BRAND.name), statusText);
  const closeButton = el('button', 'close');
  closeButton.type = 'button';
  closeButton.append(icon('close', 14));
  closeButton.setAttribute('aria-label', `Close ${BRAND.name}`);
  closeButton.title = `Close ${BRAND.name}: your video goes back to the camera and the file is let go. Click the bookmark to start again.`;
  closeButton.addEventListener('click', () => actions.close());
  // minimise: folds the panel to its title bar, as a click on the title bar does; pressed again it opens
  const minButton = el('button', 'min');
  minButton.type = 'button';
  const bar = el('div', 'bar');
  bar.append(head, minButton, closeButton);

  const hint = el('p', 'hint');
  hint.setAttribute('role', 'status');
  hint.hidden = true;
  const deck = createDeckSection(actions, root);
  const text = createTextSection(actions.text);
  const picture = createPictureSection(actions);
  const screen = createScreenSection(actions);
  const terminal = createTerminalSection(actions.siteBase);
  const you = createPresenterSection(actions.presenter);
  const laserRow = createLaserRow(actions.presenter);
  const modeSwitch = createModeSwitch((presentation) => {
    actions.presenter.setOn(presentation);
    setTab(presentation ? 'you' : tab === 'you' ? 'text' : tab); // into presentation mode: set up the bubble; back: the tabs as they were
  });

  // ---- the tabs: what the controls below are for (not what is in the video: that is whatever was last shown)
  const tabList = el('div', 'tabs');
  tabList.setAttribute('role', 'tablist');
  type Tab = Source | 'text' | 'you' | 'terminal';
  const tabs = new Map<Tab, { button: HTMLButtonElement; section: HTMLElement; folds: HTMLElement }>();
  let tab: Tab = 'text';
  let stackReady = false; // the stack of folds is made below
  for (const [name, key, section, folds] of [['Text', 'text', text.section, text.folds], ['Screen', 'screen', screen.section, screen.folds], ['Picture', 'picture', picture.section, picture.folds], ['Slides', 'slides', deck.section, deck.folds], ['Terminal', 'terminal', terminal.section, terminal.folds], ['You', 'you', you.section, you.folds]] as const) {
    const b = el('button', 'tab', name);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => setTab(key));
    tabList.append(b);
    tabs.set(key, { button: b, section, folds });
  }
  function setTab(t: Tab): void {
    tab = t;
    for (const [k, { button, section, folds }] of tabs) {
      button.setAttribute('aria-selected', String(k === t));
      section.hidden = k !== t;
      folds.hidden = k !== t;
    }
    if (stackReady) {
      card.dataset.tab = t; // the Terminal tab makes the panel wider (CSS)
      hint.hidden = !hintOn || t === 'terminal';
      previewBlock.hidden = t === 'terminal' || !(deckNow?.visible || textNow?.visible); // "What others see" has nothing to say about a terminal
    }
    syncStack();
  }
  /** The stack of "What others see" and the folds takes no room (and no gap) when there is nothing in it. */
  function syncStack(): void {
    if (!stackReady) return;
    let any = !previewBlock.hidden;
    for (const { folds } of tabs.values()) if (!folds.hidden && !folds.classList.contains('empty')) any = true;
    stack.hidden = !any;
  }
  setTab('text');

  // ---- what others see: the video that is sent, not mirrored
  const preview = el('canvas', 'preview');
  preview.width = 256;
  preview.height = 144;
  preview.setAttribute('role', 'img');
  preview.setAttribute('aria-label', 'What others in the call see');
  let previewOpen = true;
  let gripsReady = false; // the handles are made below
  // the main card on the preview has a handle on each corner (resize it, keeping its shape) and each side (change its shape)
  const outline = el('div', 'outline');
  const handles = el('div', 'handles');
  handles.hidden = true;
  type Grip = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
  const gripEls = new Map<Grip, HTMLElement>();
  for (const g of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const) {
    const h = el('div', `grip ${g}`);
    h.dataset.grip = g;
    gripEls.set(g, h);
    handles.append(h);
  }
  handles.prepend(outline);
  const previewFrame = el('div', 'preview-frame');
  previewFrame.append(preview, handles);
  // "What others see" is the one picture to go by (Meet's own preview of you is a mirror), so it is the fold that is open at first: right under
  // the tab's main button, with the controls in folds below it
  const previewFold = createFold('preview', 'What others see', [previewFrame], true, (open) => {
    previewOpen = open;
    if (gripsReady) placeGrips();
  });
  const previewBlock = previewFold.fold;
  previewBlock.classList.add('preview-block');
  previewBlock.hidden = true; // shown only while something is in the video

  // the card can be dragged on the preview, and resized by scrolling on it; the preview is not mirrored, so it moves the way the mouse does
  // (the text is drawn on top, so it is the one under the mouse where they overlap)
  let deckNow: DeckInfo | null = null;
  let presenterNow: PresenterInfo | null = null;
  let textNow: TextCardInfo | null = null;
  let hintOn = false; // the panel has a hint to show (not shown on the Terminal tab: a terminal does not need the camera)
  const overCard = (e: PointerEvent | WheelEvent): 'text' | 'deck' | 'bubble' | null => {
    const b = preview.getBoundingClientRect();
    const hit = (c: { x: number; y: number; w: number; h: number } | null, f: { w: number; h: number } | null): boolean => {
      if (!c || !f) return false;
      const x = ((e.clientX - b.left) / b.width) * f.w;
      const y = ((e.clientY - b.top) / b.height) * f.h;
      return x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h;
    };
    if (textNow?.visible && hit(textNow.card, textNow.frame)) return 'text';
    if (deckNow?.visible && !deckNow.presenting && hit(deckNow.card, deckNow.frame)) return 'deck'; // in presentation mode it fills the video: nothing to drag
    // you, in your bubble (drawn over what is shown, under the text): grab it anywhere on it and put it anywhere in the video
    const you = presenterNow;
    if (you?.on && you.layout > 0.9 && you.bubble && hit(you.bubble, deckNow?.frame ?? null) && deckNow?.frame) {
      if (you.shape === 'rounded') return 'bubble';
      const f = deckNow.frame;
      const cx = ((e.clientX - b.left) / b.width) * f.w - (you.bubble.x + you.bubble.w / 2);
      const cy = ((e.clientY - b.top) / b.height) * f.h - (you.bubble.y + you.bubble.h / 2);
      if (Math.hypot(cx, cy) <= you.bubble.w / 2) return 'bubble'; // a circle: not the square's corners
    }
    return null;
  };
  let previewDrag: { id: number; x: number; y: number; card: 'text' | 'deck' | 'bubble' } | null = null;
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
    const dx = (e.clientX - previewDrag.x) / b.width;
    const dy = (e.clientY - previewDrag.y) / b.height;
    if (previewDrag.card === 'bubble') actions.presenter.moveBy(dx, dy);
    else (previewDrag.card === 'text' ? actions.text : actions).dragBy(dx, dy);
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
      if (!over || over === 'bubble') return; // scrolling over the bubble scrolls the panel as usual
      e.preventDefault();
      (over === 'text' ? actions.text.resizeShown : actions.resizeBy)(Math.exp(-e.deltaY * 0.0025));
    },
    { passive: false },
  );

  /** Puts the handles on the main card as the preview shows it. */
  function placeGrips(): void {
    const d = deckNow;
    const c = d?.visible && !d.presenting && d.card && d.frame ? d.card : null;
    handles.hidden = !c || !previewOpen;
    if (!c || !d?.frame) return;
    const f = d.frame;
    const pct = (v: number, of: number): string => `${(v / of) * 100}%`;
    const left = pct(c.x, f.w);
    const top = pct(c.y, f.h);
    outline.style.left = left;
    outline.style.top = top;
    outline.style.width = pct(c.w, f.w);
    outline.style.height = pct(c.h, f.h);
    const at: Record<Grip, [number, number]> = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] };
    const sideShapeless = d.mode === 'specific' && d.shown === 'slides'; // a snapshot is its own shape: only the corners work
    for (const [g, node] of gripEls) {
      node.style.left = pct(c.x + c.w * at[g][0], f.w);
      node.style.top = pct(c.y + c.h * at[g][1], f.h);
      node.hidden = g.length === 1 && sideShapeless;
    }
  }
  let gripDrag: { id: number; grip: Grip; card: { x: number; y: number; w: number; h: number }; frame: { w: number; h: number }; size: number; start: { x: number; y: number } } | null = null;
  /** The pointer on the sent frame, in its own pixels. */
  const onFrame = (e: PointerEvent, f: { w: number; h: number }): { x: number; y: number } => {
    const b = preview.getBoundingClientRect();
    return { x: ((e.clientX - b.left) / b.width) * f.w, y: ((e.clientY - b.top) / b.height) * f.h };
  };
  for (const [g, node] of gripEls) {
    node.addEventListener('pointerdown', (e) => {
      const d = deckNow;
      if (e.button !== 0 || !d?.card || !d.frame || gripDrag) return;
      actions.unpin(); // from here the mouse places it
      gripDrag = { id: e.pointerId, grip: g, card: { ...d.card }, frame: { ...d.frame }, size: d.size, start: onFrame(e, d.frame) };
      try {
        node.setPointerCapture(e.pointerId);
      } catch {
        // the pointer is already gone
      }
      e.preventDefault();
      e.stopPropagation();
    });
    node.addEventListener('pointermove', (e) => {
      if (!gripDrag || e.pointerId !== gripDrag.id) return;
      const { card: c, frame: f, size } = gripDrag;
      const p = onFrame(e, f);
      const cx = c.x + c.w / 2;
      const cy = c.y + c.h / 2;
      if (gripDrag.grip.length === 2) {
        // a corner: bigger or smaller about the middle, the shape kept
        const d0 = Math.hypot(gripDrag.start.x - cx, gripDrag.start.y - cy) || 1;
        actions.size(size * (Math.hypot(p.x - cx, p.y - cy) / d0));
      } else if (gripDrag.grip === 'e' || gripDrag.grip === 'w') {
        actions.shape((2 * Math.abs(p.x - cx)) / c.h); // wider or narrower, as tall as it was
      } else {
        const sizeNow = Math.max(0.3, Math.min(0.96, (2 * Math.abs(p.y - cy)) / f.h)); // taller or shorter, as wide as it was
        actions.size(sizeNow);
        actions.shape(c.w / (sizeNow * f.h));
      }
    });
    const end = (e: PointerEvent): void => {
      if (gripDrag && e.pointerId === gripDrag.id) gripDrag = null;
    };
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
  }

  gripsReady = true;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const foot = el('details', 'foot');
  foot.append(el('summary', undefined, 'Keys and hands'));
  const help = el('ul', 'help');
  for (const line of [
    `Click the panel to use the keys: ← → slide, ↑ ↓ size, + − zoom, P show or hide, S snapshot, E mode, L lock your hands. ${mac ? '⌘V' : 'Ctrl+V'} pastes text or a picture.`,
    'Hold up two fingers and move your hand to move the card nearest it. Pinch with both hands and spread them to make it bigger. In presentation mode, Laser pointer puts a red dot in the video that follows your hand (and locks the other gestures).',
    'Your own Meet preview is a mirror. Others see everything the right way round.',
  ]) help.append(el('li', undefined, line));
  foot.append(help);
  const body = el('div', 'body');
  // lock the hands while presenting, so talking with your hands never moves or resizes the card; unlock to use them again
  const lock = el('button', 'lock');
  lock.type = 'button';
  lock.title = 'Stops your hands moving or resizing a card (L). Press again to use them.';
  const lockLabel = el('span');
  let lockedShown: boolean | null = null;
  lock.addEventListener('click', () => actions.toggleLock());
  const stack = el('div', 'stack');
  stack.append(previewBlock, deck.folds, text.folds, picture.folds, screen.folds, terminal.folds, you.folds);
  stackReady = true;
  syncStack();
  body.append(modeSwitch.row, laserRow.row, tabList, hint, deck.section, text.section, picture.section, screen.section, terminal.section, you.section, stack, lock, foot);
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
    if (t === head || t === closeButton || t === minButton) return; // the title bar's arrow keys move the panel (its own handler)
    if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement) {
      if (t.type === 'range' || t instanceof HTMLSelectElement) e.stopPropagation(); // a slider or list keeps its own arrow keys
      return;
    }
    if (t instanceof HTMLTextAreaElement || t.isContentEditable) return; // typing (it stops its own keys going further)
    const lockKey = (e.key === 'l' || e.key === 'L') && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (lockKey) actions.toggleLock();
    const used = lockKey || (tab === 'slides' ? deck.onKey(e) : tab === 'text' ? text.onKey(e) : tab === 'screen' ? screen.onKey(e) : tab === 'you' || tab === 'terminal' ? false : picture.onKey(e));
    if (used) {
      e.preventDefault();
      e.stopPropagation(); // keys used here are not Meet's shortcuts
    }
  });

  // typing in the text box: the "Keys on" badge would be wrong (the keys type)
  text.box.addEventListener('focus', () => card.classList.add('typing'));
  text.box.addEventListener('blur', () => card.classList.remove('typing'));

  // a paste on the panel: words go to Text (in place of what is there), else a picture goes to Picture. Neither is shown in
  // the video until the person presses Show. A paste into the text box itself goes in at the cursor, as in any text box.
  card.addEventListener('paste', (e) => {
    const data = e.clipboardData;
    if (!data) return;
    const words = data.getData('text/plain');
    const file = [...data.files].find((f) => looksLikePicture(f)) ?? [...data.items].find((i) => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile() ?? null;
    const inBox = e.composedPath()[0] === text.box;
    if (words.trim()) {
      actions.text.hideIf(); // what is pasted is not in the video until the person presses Show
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
    actions.text.hideIf();
    if (e.composedPath()[0] === text.box) return; // dropped on the box: it goes in where it lands
    e.preventDefault();
    setOpen(true);
    setTab('text');
    text.fill(words);
  });

  const setOpen = (open: boolean): void => {
    card.classList.toggle('closed', !open);
    head.setAttribute('aria-expanded', String(open));
    minButton.replaceChildren(icon(open ? 'minimize' : 'chevron', 14));
    const say = open ? `Minimise ${BRAND.name}: fold it up to its title bar` : `Open ${BRAND.name}`;
    minButton.setAttribute('aria-label', say);
    minButton.title = say;
    keepInView();
  };
  minButton.addEventListener('click', () => setOpen(card.classList.contains('closed')));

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
      screen.destroy();
      terminal.destroy();
      you.destroy();
      gone.abort();
      sizeWatch.disconnect();
      host.remove();
    },
    preview,
    previewShown: () => !card.classList.contains('closed') && !previewBlock.hidden && previewOpen,
    cardAt(card, frame) {
      if (!deckNow || !deckNow.visible) return;
      deckNow = { ...deckNow, card, frame };
      placeGrips();
    },
    keysActive: () => card.matches(':focus-within') && !deck.pickerOpen() && !card.classList.contains('typing'),
    cameraCanvas: you.cameraCanvas,
    cameraShown: () => !card.classList.contains('closed') && tab === 'you' && !!presenterNow?.on,
    camera: (info) => you.drawCamera(info),
    update(info) {
      presenterNow = info.presenter;
      modeSwitch.update(info.presenter.on);
      card.dataset.mode = info.presenter.on ? 'presentation' : 'normal';
      tabs.get('you')!.button.hidden = !info.presenter.on;
      if (!info.presenter.on && tab === 'you') setTab('text'); // closed by another way (the tool restarted)
      you.update(info.presenter, info.face);
      laserRow.update(info.laser);
      deck.update(info.deck);
      text.update({ text: info.text.text, on: info.text.visible, place: info.text.place, vplace: info.text.vplace });
      picture.update(info.deck);
      screen.update(info.deck);
      terminal.update(info.deck);
      const anyVisible = info.deck.visible || info.text.visible;
      if (lockedShown !== info.locked) {
        lockedShown = info.locked;
        lockLabel.textContent = info.locked ? 'Unlock my gestures' : 'Lock my gestures';
        lock.replaceChildren(icon(info.locked ? 'unlock' : 'lock', 14), lockLabel);
      }
      lock.setAttribute('aria-pressed', String(info.locked));
      lock.classList.toggle('on', info.locked);
      lock.hidden = (!anyVisible && !info.locked) || (info.presenter.on && info.laser.on); // only while something is in the video (the panel stays short); with the laser on the hands are the laser, nothing to lock
      for (const [k, { button }] of tabs) button.classList.toggle('live', k === 'text' ? info.text.visible : k === 'terminal' ? terminal.live() : k === 'you' ? info.presenter.on && info.deck.visible : info.deck.visible && info.deck.shown === k);
      deckNow = info.deck;
      textNow = info.text;
      previewBlock.hidden = !anyVisible || tab === 'terminal';
      syncStack();
      preview.title = !anyVisible
        ? ''
        : info.presenter.on
          ? info.text.visible
            ? 'Drag the text card or your bubble to move it. Scroll on the text card to resize it.'
            : 'What others see. Drag your bubble to put it anywhere in the video.'
          : 'Drag a card here to move it. Scroll on it to resize it. Drag the dots on its corners and sides to resize it or change its shape.';
      placeGrips();
      card.dataset.state = info.state;
      statusText.textContent = info.status;
      statusText.hidden = !info.status;
      hintOn = !!info.hint;
      hint.hidden = !hintOn || tab === 'terminal';
      hint.textContent = info.hint;
    },
  };
}

const CSS = `
  :host { all: initial; color-scheme: dark; --bg: #1f2023; --raise: #2b2c30; --raise-2: #393b40; --line: rgba(255,255,255,.09); --ink: #e8eaed; --ink-2: #a6aab1; --ink-3: #9a9ea6; --accent: #8ab4f8; --accent-ink: #0a1a33; --accent-soft: rgba(138,180,248,.16); --danger: #f28b82; --ease: cubic-bezier(0.23, 1, 0.32, 1); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  button { font: inherit; color: inherit; touch-action: manipulation; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .panel { position: fixed; top: 16px; left: 16px; z-index: 2147483646; width: 296px; max-height: calc(100vh - 32px); overflow-x: hidden; overflow-y: auto; outline: none; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--raise-2) transparent;
    color: var(--ink); background: var(--bg); border-radius: 14px; box-shadow: 0 0 0 1px var(--line), 0 12px 32px rgba(0,0,0,.45), 0 2px 6px rgba(0,0,0,.3);
    font: 13px/1.45 "Google Sans", Roboto, system-ui, sans-serif; text-align: left; }
  .panel:focus-within { box-shadow: 0 0 0 1px rgba(138,180,248,.5), 0 12px 32px rgba(0,0,0,.45), 0 2px 6px rgba(0,0,0,.3); }
  .panel.dragging { box-shadow: 0 0 0 1px var(--line), 0 20px 44px rgba(0,0,0,.55), 0 2px 8px rgba(0,0,0,.4); }
  .panel.dropping { box-shadow: 0 0 0 2px var(--accent), 0 12px 32px rgba(0,0,0,.45); }
  .panel.closed .body { display: none; }
  /* presenting: the panel is there but lets the video behind it show until you reach for it (hover, or focus inside it) */
  .panel[data-mode="presentation"] { transition: opacity 120ms var(--ease); }
  .panel[data-mode="presentation"]:not(:hover):not(:focus-within):not(.dragging) { opacity: .34; transition: opacity 260ms var(--ease) 450ms; }

  .bar { display: flex; align-items: center; padding-right: 10px; }
  .head { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 9px; flex: 1; min-width: 0; padding: 13px 8px 13px 16px; cursor: grab; touch-action: none; user-select: none; border-radius: 14px; }
  .head:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .head svg { flex: none; color: var(--accent); }
  .panel.dragging .head { cursor: grabbing; }
  .title { font-weight: 600; font-size: 14px; letter-spacing: -.01em; }
  .status-text { margin-left: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-2); font-size: 12px; }
  .close, .min { all: unset; box-sizing: border-box; flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; color: var(--ink-2); cursor: pointer; transition: transform 140ms var(--ease), background-color 150ms, color 150ms; }
  .close:active, .min:active { transform: scale(.94); }
  .close:focus-visible, .min:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .min { margin-right: 2px; }

  /* one column that nothing can widen: a long label or a wide font shrinks inside it, it never pushes the panel's edge out (Meet's font is wider than the system's) */
  .body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 0 16px 16px; }
  .tabs { display: flex; border-bottom: 1px solid var(--line); }
  .tab { all: unset; box-sizing: border-box; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; padding: 7px 2px 9px; margin-bottom: -1px; border-bottom: 2px solid transparent; color: var(--ink-2); font-size: 13px; font-weight: 500; cursor: pointer; transition: color 150ms, border-color 150ms; }
  .tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: 4px; }
  .tab[aria-selected="true"] { color: var(--ink); border-bottom-color: var(--accent); }
  .tab.live:not([aria-selected="true"]) { color: var(--accent); }
  .modes { margin-top: 2px; }
  /* presentation mode: what you show fills the video, so the card's size, shape and place do not apply */
  .panel[data-mode="presentation"] .normal-only { display: none !important; }
  .panel:not([data-mode="presentation"]) .presenting-only { display: none !important; }
  .laser { display: grid; gap: 6px; }
  .laser-line { display: flex; gap: 6px; }
  .laser-line .small { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .laser-line .small:first-child { flex: 1 1 0; }
  .laser-line .small[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); }

  .deck, .ready, .view { display: grid; gap: 12px; }
  .hint { margin: 0; padding: 9px 11px; border-radius: 8px; background: var(--raise); color: var(--ink-2); font-size: 12px; }
  .panel[data-state="error"] .hint { color: var(--danger); }
  .note { margin: 0; color: var(--ink-2); font-size: 12px; }

  .main { height: 36px; padding: 0 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border: 0; border-radius: 8px; background: var(--accent); color: var(--accent-ink); font-weight: 600; cursor: pointer; transition: transform 140ms var(--ease), background-color 150ms, color 150ms; }
  .main[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); }
  .main:disabled { background: var(--raise); color: var(--ink-3); cursor: default; }
  .small { height: 28px; padding: 0 11px; border: 0; border-radius: 8px; background: var(--raise); color: var(--ink); font-size: 12.5px; font-weight: 500; cursor: pointer; transition: transform 140ms var(--ease), background-color 150ms, color 150ms; }
  .small.primary { background: var(--accent); color: var(--accent-ink); font-weight: 600; }
  .small:disabled { opacity: .4; cursor: default; }
  .small.wide { width: 100%; }
  .small.wide[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); }
  .main:active:not(:disabled), .small:active:not(:disabled), .lock:active, .seg:active { transform: scale(.97); }
  @media (hover: hover) and (pointer: fine) {
    .main:not(:disabled):hover { filter: brightness(1.07); }
    .small:not(:disabled):hover { background: var(--raise-2); }
    .small.primary:hover { background: var(--accent); filter: brightness(1.07); }
    .close:hover, .min:hover { background: var(--raise); color: var(--ink); }
    .fold-head:hover { color: var(--ink); }
    .tab:hover { color: var(--ink); }
    .group .small:hover, .seg:hover { color: var(--ink); background: transparent; }
    .link:hover { text-decoration: underline; }
    .lock:hover { color: var(--ink); }
  }

  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .group, .segs { display: flex; gap: 2px; padding: 2px; border-radius: 9px; background: var(--raise); }
  .group .small { flex: 1; height: 26px; padding: 0 6px; border-radius: 7px; background: transparent; color: var(--ink-2); display: grid; place-items: center; }
  .group .small[aria-pressed="true"], .seg[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); }
  .seg { all: unset; box-sizing: border-box; flex: 1; text-align: center; padding: 6px 6px; border-radius: 7px; color: var(--ink-2); font-size: 12.5px; font-weight: 500; cursor: pointer; transition: transform 140ms var(--ease), background-color 150ms, color 150ms; }
  .seg:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .adjust { display: grid; gap: 6px; }
  .tools { display: grid; grid-template-columns: 1fr auto; gap: 8px; align-items: center; }
  .group.icons .small { width: 30px; flex: none; padding: 0; }
  .field { display: grid; grid-template-columns: 40px 1fr; align-items: center; gap: 10px; min-height: 28px; }
  .field > span:first-child { color: var(--ink-2); font-size: 12px; }
  .field.with-value { grid-template-columns: 40px 1fr 28px; }
  .value { color: var(--ink-2); font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; }

  input[type="range"] { -webkit-appearance: none; appearance: none; width: 100%; height: 20px; margin: 0; background: transparent; cursor: pointer; }
  input[type="range"]::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: var(--raise-2); }
  input[type="range"]::-webkit-slider-thumb { -webkit-appearance: none; width: 14px; height: 14px; margin-top: -5px; border-radius: 50%; border: 0; background: var(--ink); box-shadow: 0 1px 3px rgba(0,0,0,.5); }
  input[type="range"]::-moz-range-track { height: 4px; border-radius: 2px; background: var(--raise-2); }
  input[type="range"]::-moz-range-thumb { width: 14px; height: 14px; border-radius: 50%; border: 0; background: var(--ink); box-shadow: 0 1px 3px rgba(0,0,0,.5); }

  .text-box { width: 100%; min-height: 72px; max-height: 220px; resize: vertical; padding: 9px 11px; border: 0; border-radius: 8px; background: var(--raise); color: var(--ink); font: 13px/1.45 "Google Sans", Roboto, system-ui, sans-serif; }
  .text-box::placeholder { color: var(--ink-3); }
  .text-box:focus { outline: 2px solid var(--accent); outline-offset: 0; }
  .select { width: 100%; height: 28px; padding: 0 8px; border: 0; border-radius: 8px; background: var(--raise); color: var(--ink); font: inherit; }
  .text-preview { display: block; justify-self: center; border-radius: 6px; box-shadow: 0 0 0 1px var(--line); }

  .drop > * { max-width: 100%; min-width: 0; }
  .drop { display: grid; justify-items: center; gap: 8px; padding: 18px 14px; border: 1px dashed rgba(255,255,255,.18); border-radius: 12px; text-align: center; transition: border-color 150ms, background-color 150ms; }
  .drop-title { margin: 0; font-weight: 600; text-wrap: balance; }
  .drop-text { margin: 0; color: var(--ink-2); font-size: 12px; text-wrap: pretty; }
  .drop .row { justify-content: center; }
  .drop .main { width: 100%; }
  .link { all: unset; cursor: pointer; color: var(--accent); font-size: 12px; font-weight: 500; border-radius: 4px; }
  .link:disabled { color: var(--ink-3); cursor: default; }
  .file-row.between { justify-content: space-between; }
  .link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .nav { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 6px; }
  .nav-btn { width: 28px; padding: 0; display: grid; place-items: center; }
  .slide-name { min-width: 0; text-align: center; font-size: 12.5px; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .thumb-box { display: flex; justify-content: center; }
  .thumb { display: block; max-width: 100%; border-radius: 8px; box-shadow: 0 0 0 1px var(--line); cursor: grab; touch-action: none; }
  .thumb:active { cursor: grabbing; }
  .strip { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
  .snap { position: relative; border-radius: 9px; background: var(--raise); }
  .snap.on { box-shadow: 0 0 0 2px var(--accent); }
  .snap-show { all: unset; box-sizing: border-box; display: block; width: 100%; padding: 4px; cursor: pointer; border-radius: 9px; }
  .snap-show:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .snap-pic { display: block; width: 100%; height: auto; aspect-ratio: 5 / 3; border-radius: 6px; background: #fff; }
  .snap-num { position: absolute; left: 9px; top: 9px; min-width: 18px; padding: 0 5px; border-radius: 999px; background: rgba(20,21,24,.78); color: #fff; font-size: 11px; font-weight: 600; text-align: center; }
  .snap-del { all: unset; box-sizing: border-box; position: absolute; right: 8px; top: 8px; display: grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: rgba(20,21,24,.78); color: #fff; cursor: pointer; transition: background-color 150ms; }
  .snap-del:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .snap-del:hover { background: #b3261e; }
  .file-row { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 12px; color: var(--ink-2); }
  .file-row.end { justify-content: flex-end; }
  .file-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .lock { display: flex; align-items: center; justify-content: center; gap: 7px; height: 30px; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: var(--ink-2); font-size: 12.5px; font-weight: 500; cursor: pointer; transition: transform 140ms var(--ease), background-color 150ms, color 150ms; }
  .lock[aria-pressed="true"] { background: var(--accent-soft); border-color: transparent; color: var(--accent); }

  /* "What others see" and the folds below it: one stack of titles with a hairline between, each opening to its controls */
  .stack { display: grid; }
  .folds { display: grid; }
  .folds.empty { display: none; }
  .fold { border-top: 1px solid var(--line); }
  .fold-head { all: unset; box-sizing: border-box; display: flex; align-items: center; justify-content: space-between; width: 100%; min-height: 36px; padding: 0 2px; border-radius: 6px; color: var(--ink-2); font-size: 12.5px; font-weight: 500; cursor: pointer; transition: color 150ms; }
  .fold[data-open="true"] > .fold-head { color: var(--ink); }
  .fold-head:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .fold-head svg { flex: none; transition: transform 160ms var(--ease); }
  .fold-head[aria-expanded="false"] svg { transform: rotate(-90deg); }
  .fold-body { display: grid; gap: 12px; padding: 2px 0 14px; }
  .folds > .file-row { padding-top: 10px; border-top: 1px solid var(--line); }
  .folds > .note { padding-top: 8px; }
  .preview-frame { position: relative; }
  .handles { position: absolute; inset: 0; pointer-events: none; }
  .outline { position: absolute; border: 1.5px solid var(--accent); border-radius: 3px; pointer-events: none; }
  .grip { position: absolute; width: 10px; height: 10px; transform: translate(-50%, -50%); border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 1.5px rgba(10,26,51,.85); pointer-events: auto; touch-action: none; }
  .grip.n, .grip.s { width: 16px; height: 6px; border-radius: 3px; }
  .grip.e, .grip.w { width: 6px; height: 16px; border-radius: 3px; }
  .grip.nw, .grip.se { cursor: nwse-resize; }
  .grip.ne, .grip.sw { cursor: nesw-resize; }
  .grip.n, .grip.s { cursor: ns-resize; }
  .grip.e, .grip.w { cursor: ew-resize; }
  .preview { display: block; width: 100%; aspect-ratio: 16 / 9; height: auto; border-radius: 8px; background: #111; box-shadow: 0 0 0 1px var(--line); touch-action: none; }
  .preview.over-card { cursor: grab; }
  .preview.dragging { cursor: grabbing; }

  .foot { color: var(--ink-2); font-size: 12px; }
  .foot summary { display: flex; align-items: center; gap: 8px; width: fit-content; cursor: pointer; list-style: none; border-radius: 4px; }
  .foot summary::-webkit-details-marker { display: none; }
  .foot summary::before { content: ''; width: 5px; height: 5px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(-45deg); transition: transform 160ms var(--ease); }
  .foot[open] summary::before { transform: rotate(45deg); }
  .foot summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .help { display: grid; gap: 8px; margin: 10px 0 0; padding-left: 14px; }

  /* the Terminal tab: a terminal needs its columns, so the panel is wider while it is open */
  .panel[data-tab="terminal"] { width: min(520px, calc(100vw - 32px)); }
  .term, .term-live { display: grid; gap: 10px; }
  .term-or { margin: 2px 0 0; display: flex; align-items: center; gap: 10px; color: var(--ink-3); font-size: 12px; }
  .term-or::before, .term-or::after { content: ''; flex: 1; height: 1px; background: var(--line); }
  .term-input { width: 100%; height: 32px; padding: 0 10px; border: 0; border-radius: 8px; background: var(--raise); color: var(--ink); font: inherit; font-size: 13px; }
  .term-input::placeholder { color: var(--ink-3); }
  .term-cmd { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .term-cmd-text { flex: 1; min-width: 0; padding: 7px 10px; border-radius: 8px; background: var(--raise); color: var(--ink); font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; overflow-wrap: anywhere; user-select: all; }
  .term-cmd .small { flex: none; }
  .term-bar { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .term-spacer { flex: 1; }
  .term-bar .small[aria-checked="true"] { background: var(--accent-soft); color: var(--accent); }
  .term-badge { padding: 3px 9px; border-radius: 999px; background: var(--raise); color: var(--ink-2); font-size: 12px; font-weight: 500; }
  .term-badge.on { background: var(--accent-soft); color: var(--accent); }
  .term-screen { position: relative; padding: 8px; border-radius: 8px; background: #0e0f11; box-shadow: 0 0 0 1px var(--line); overflow: hidden; cursor: text; }
  .term-screen.readonly { cursor: default; }
  .term-grid { position: relative; font: var(--fs, 11px)/var(--lh, 14px) ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; color: #e8eaed; font-variant-ligatures: none; }
  .term-row { height: var(--lh, 14px); white-space: pre; overflow: hidden; }
  .term-cursor { position: absolute; left: 0; top: 0; box-shadow: inset 0 0 0 1px var(--accent); pointer-events: none; }
  .term-screen:focus .term-cursor { background: rgba(138,180,248,.6); }
  .term-warn { padding: 8px 10px; border-radius: 8px; background: var(--raise); }

  .picker { position: fixed; inset: 0; overscroll-behavior: contain; z-index: 2147483647; display: grid; place-items: center; background: rgba(10,11,13,.66); outline: none; color: var(--ink); font: 13px/1.45 "Google Sans", Roboto, system-ui, sans-serif; }
  .picker-card { display: grid; gap: 12px; padding: 14px 16px 16px; border-radius: 14px; background: var(--bg); box-shadow: 0 0 0 1px var(--line), 0 24px 64px rgba(0,0,0,.6); max-width: 96vw; }
  .picker-head { display: grid; grid-template-columns: 1fr auto minmax(120px, 360px) auto auto; align-items: center; gap: 8px; }
  .picker-title { font-weight: 600; font-size: 14px; }
  .icon { all: unset; box-sizing: border-box; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; color: var(--ink-2); cursor: pointer; transition: background-color 150ms, color 150ms; }
  .icon:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .icon:hover { background: var(--raise); color: var(--ink); }
  .stage { position: relative; justify-self: center; cursor: crosshair; touch-action: none; user-select: none; border-radius: 6px; overflow: hidden; background: #fff; }
  .stage-pic { display: block; }
  .sel { position: absolute; border: 2px solid var(--accent); box-shadow: 0 0 0 9999px rgba(10,11,13,.5); cursor: move; pointer-events: none; border-radius: 2px; }
  .picker-foot { display: flex; align-items: center; gap: 8px; }
  .picker-foot .note { flex: 1; }
  .picker-foot .main { height: 32px; }

  @media (prefers-reduced-motion: reduce) { .main, .small, .lock, .seg, .close, .min, .fold-head svg, .foot summary::before { transition-property: background-color, color; } .main:active, .small:active, .lock:active, .seg:active, .close:active, .min:active { transform: none; } }
`;
