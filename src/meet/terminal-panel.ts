// The Terminal tab of the Meet panel: a terminal in your video. The host runs the InFrame helper on their own computer (terminal/host.mjs:
// it runs a program, such as a shell or Claude Code, in one real terminal), and this tab connects to it and puts its screen on the card
// beside you, like slides. You type here, in the tab: the helper's own window only shows messages. Nobody else connects to anything,
// so there is no link to send and no tunnel to set up; everyone on the call just sees it in your video.
//
// The tab draws the screen as lines of coloured text (term-protocol.ts), made with the DOM's own calls (Meet requires Trusted Types),
// for you to type into. The card in the video is drawn from the same screen by terminal-card.ts. Keys typed here never reach Meet's
// own shortcuts.

import { BRAND } from '../brand.ts';
import type { DeckInfo, Place } from './deck.ts';
import { button, createFold, el, focusedIn, placeRow } from './paste-panel.ts';
import type { TabSection } from './paste-panel.ts';
import { TermClient, helperStale } from './term-client.ts';
import type { Change, TermState } from './term-client.ts';
import { keyData } from './term-keys.ts';
import { DEFAULT_BG, DEFAULT_FG, TERMINAL_FONT } from './term-draw.ts';
import { cssColour, FLAG, HELPER_VERSION, helperCommand } from './term-protocol.ts';
import type { Run } from './term-protocol.ts';

/** What the Terminal tab asks of the rest of the tool. */
export interface TerminalActions {
  /** Hands the card the tab's screen (null: none). Called on every change, and when the tab lets go of it. */
  terminalFeed(state: TermState | null): void;
  /** Puts the terminal in the video (only once a screen has arrived). */
  terminalShow(): void;
  terminalToggle(): void;
  terminalHide(): void;
  size(s: number): void;
  place(p: Place): void;
}

/** Where the tab finds its helper. A different port (the helper's --admin-port N) is set by this storage key. */
const HELPER_KEY = `${BRAND.id}:terminal:helper`;
const HELPER_URL = 'ws://127.0.0.1:7682/admin';

function helperUrl(): string {
  try {
    const v = localStorage.getItem(HELPER_KEY);
    if (v && /^ws:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/admin$/.test(v)) return v;
  } catch {
    // storage blocked: the usual address
  }
  return HELPER_URL;
}

/** How wide one character is, as a share of the font size, in the terminal's font. */
let ratioCache = 0;
function charRatio(): number {
  if (ratioCache) return ratioCache;
  const ctx = document.createElement('canvas').getContext('2d');
  let r = 0.6;
  if (ctx) {
    ctx.font = `100px ${TERMINAL_FONT}`;
    const w = ctx.measureText('MMMMMMMMMM').width / 1000;
    if (w > 0.3 && w < 1) r = w;
  }
  return (ratioCache = r);
}

function runSpan(run: Run): HTMLSpanElement {
  const span = document.createElement('span');
  span.textContent = run[0];
  const flags = run[3];
  let fg = cssColour(run[1]);
  let bg = cssColour(run[2]);
  if (flags & FLAG.inverse) {
    const was = fg ?? DEFAULT_FG;
    fg = bg ?? DEFAULT_BG;
    bg = was;
  }
  if (flags & FLAG.hidden) fg = 'transparent';
  if (fg) span.style.color = fg;
  if (bg) span.style.backgroundColor = bg;
  if (flags & FLAG.bold) span.style.fontWeight = '700';
  if (flags & FLAG.dim) span.style.opacity = '.6';
  if (flags & FLAG.italic) span.style.fontStyle = 'italic';
  const deco = [flags & FLAG.underline ? 'underline' : '', flags & FLAG.strike ? 'line-through' : ''].filter(Boolean).join(' ');
  if (deco) span.style.textDecoration = deco;
  return span;
}

/** `siteBase` is the address of the InFrame site (where this script came from): the helper package is served from there. */
export function createTerminalSection(actions: TerminalActions, siteBase: string): TabSection {
  const section = el('div', 'deck term');

  const message = el('p', 'hint');
  message.setAttribute('role', 'status');
  message.hidden = true;

  // ---- before a session: start the helper, then Show
  const start = el('div', 'drop term-start');
  const showButton = button('Show in my video', 'main', () => begin());
  const command = helperCommand(siteBase);
  const commandText = el('code', 'term-cmd-text', command ?? '');
  const copyCommandButton = button('Copy command', 'small', () => void copyCommand());
  const commandRow = el('div', 'term-cmd');
  commandRow.append(commandText, copyCommandButton);
  commandRow.hidden = !command;
  start.append(
    el('p', 'drop-title', 'Show a terminal in your video'),
    showButton,
    el(
      'p',
      'drop-text',
      command
        ? 'Start the helper first: in a terminal window, in the folder you want to show, run this (it needs Node.js). Add a program after it to show that instead of a shell, for example: claude. You type here, in this tab.'
        : 'It needs the InFrame helper running on your computer (see the instructions page). You type here, in this tab.',
    ),
    commandRow,
    el('p', 'drop-text', 'Everything on the terminal goes into your video, and into any recording of the call, from when you press Show until you press Hide.'),
  );

  // ---- in a session
  const live = el('div', 'term-live');
  live.hidden = true;
  const bar = el('div', 'term-bar');
  const toggleButton = button('Show in my video', 'main', () => actions.terminalToggle());
  const leaveButton = button('Disconnect', 'link', () => leave());
  const closeButton = button('Close', 'link', () => leave());
  bar.append(toggleButton, el('span', 'term-spacer'), leaveButton, closeButton);

  const screen = el('div', 'term-screen');
  screen.tabIndex = 0;
  screen.setAttribute('role', 'application');
  screen.setAttribute('aria-label', 'Terminal. Keys you type here go to the program, and what it shows is in your video while it is shown. Ctrl+Shift+M leaves it.');
  const grid = el('div', 'term-grid');
  const cursor = el('div', 'term-cursor');
  grid.append(cursor);
  screen.append(grid);
  const note = el('p', 'note term-note');
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  const warn = el('p', 'note term-warn');
  warn.hidden = true;
  warn.textContent = 'Everything on this terminal, including prompts, file names and anything you paste, is in your video and in any recording of the call.';
  const stale = el('p', 'note term-warn');
  stale.hidden = true;
  // how to end it all: the helper's own window gets the Ctrl+C, and you type here (a Ctrl+C typed on the screen above goes to the program)
  const endHint = el('p', 'note term-end', 'To end the helper, press Ctrl+C in the terminal window where you ran the helper command. You type here, in this tab: that window only shows messages, and a Ctrl+C typed on the screen above goes to the program.');
  endHint.hidden = true;
  live.append(bar, screen, note, warn, stale, endHint);

  // ---- size and place of the card (not in presentation mode: there the terminal fills the video)
  const folds = el('div', 'folds empty');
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
  const cardFold = createFold('termcard', 'Size and place', [sizeRow, place.row]);
  cardFold.fold.classList.add('normal-only');
  folds.append(cardFold.fold);

  section.append(message, start, live);

  // ---- the connection
  const client = new TermClient((c) => changed(c));
  let rowEls: HTMLDivElement[] = [];
  let builtFor = '';
  let cell = { w: 0, h: 0 };
  let pendingShow = false; // "Show in my video" was pressed: it goes on the card as soon as the first screen arrives
  let inVideo = false;
  let handedBack = false; // the card has been told the session is over

  const failHelp = command
    ? 'Could not reach the helper on this computer. Start it first: run the command below the button in the folder you want to show, then press Show in my video again. If it is already running, check that Chrome allows this page to connect to apps on your device (the lock icon next to the address, then Site settings).'
    : 'Could not reach the helper on this computer. Start the InFrame helper first (see the instructions page), then press Show in my video again.';

  function begin(): void {
    pendingShow = true;
    handedBack = false;
    message.hidden = true;
    client.connect(helperUrl(), failHelp);
  }
  function leave(): void {
    client.close();
    pendingShow = false;
    message.hidden = true;
    rowEls = [];
    builtFor = '';
    actions.terminalFeed(null);
    actions.terminalHide();
    sync();
  }
  async function copyCommand(): Promise<void> {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      copyCommandButton.textContent = 'Copied';
    } catch {
      copyCommandButton.textContent = 'Not copied';
    }
    window.setTimeout(() => (copyCommandButton.textContent = 'Copy command'), 1600);
  }

  // ---- drawing the screen to type into
  function build(): void {
    const s = client.state;
    const key = `${s.cols}x${s.rows}`;
    if (key === builtFor) return;
    builtFor = key;
    rowEls = [];
    grid.replaceChildren(cursor);
    for (let y = 0; y < s.rows; y++) {
      const row = el('div', 'term-row');
      rowEls.push(row);
      grid.insertBefore(row, cursor);
    }
    fit();
  }
  /** The text is as big as lets every column fit the tab's width. */
  function fit(): void {
    const s = client.state;
    const avail = screen.clientWidth - 16;
    if (avail <= 0 || !rowEls.length) return;
    const fs = Math.max(6, Math.min(15, Math.floor((avail / (s.cols * charRatio())) * 10) / 10));
    const lh = Math.round(fs * 1.3);
    cell = { w: fs * charRatio(), h: lh };
    grid.style.setProperty('--fs', `${fs}px`);
    grid.style.setProperty('--lh', `${lh}px`);
    grid.style.width = `${s.cols * cell.w}px`;
    grid.style.height = `${s.rows * lh}px`;
    cursor.style.width = `${cell.w}px`;
    cursor.style.height = `${lh}px`;
    placeCursor();
  }
  function placeCursor(): void {
    const { cur } = client.state;
    cursor.hidden = !cur.visible;
    cursor.style.transform = `translate(${cur.x * cell.w}px, ${cur.y * cell.h}px)`;
  }
  function drawRows(rows: number[] | 'all'): void {
    const lines = client.state.lines;
    for (const y of rows === 'all' ? rowEls.keys() : rows) {
      const rowEl = rowEls[y];
      if (!rowEl) continue;
      rowEl.replaceChildren(...(lines[y] ?? []).map(runSpan));
    }
    placeCursor();
  }
  const resize = new ResizeObserver(() => fit());
  resize.observe(screen);

  function changed(c: Change): void {
    actions.terminalFeed(client.state); // the card draws from the same screen
    if (c.rows) {
      build();
      drawRows(c.rows);
    }
    if (c.state || c.rows === 'all') sync();
  }

  /** What the line under the terminal says. */
  function paintNote(): void {
    const s = client.state;
    const over = s.status === 'ended';
    if (over) note.textContent = s.message;
    else if (inVideo) note.textContent = 'In your video: everyone on the call sees this screen, and whatever you type here.';
    else note.textContent = 'Only you can see this. Press Show in my video to put it on the call.';
    warn.hidden = !(inVideo && !over);
  }

  /** Which view, which buttons. */
  function sync(): void {
    const s = client.state;
    const inSession = s.status === 'live' || (s.status === 'ended' && !s.failed);
    const connecting = s.status === 'connecting';
    start.hidden = inSession;
    live.hidden = !inSession;
    folds.classList.toggle('empty', !inSession || s.status === 'ended');
    showButton.disabled = connecting;
    showButton.textContent = connecting ? 'Connecting…' : 'Show in my video';
    if (s.status === 'ended' && s.failed) {
      message.hidden = false;
      message.textContent = s.message;
    } else if (s.status === 'live' || s.status === 'connecting') {
      message.hidden = true;
    }
    if (!inSession) return;

    const over = s.status === 'ended';
    if (over && !handedBack) {
      handedBack = true;
      pendingShow = false;
      actions.terminalHide(); // a program that has ended is never left in the video
    }
    if (s.status === 'live' && s.seen && pendingShow) {
      pendingShow = false;
      actions.terminalShow(); // "Show in my video": it goes on the card once there is a screen
    }
    toggleButton.hidden = over;
    leaveButton.hidden = over;
    closeButton.hidden = !over;
    endHint.hidden = over;
    stale.hidden = !(helperStale(s) && !over);
    stale.textContent = `Your helper is ${s.helper ? `version ${s.helper}` : 'an older version'} and this page expects ${HELPER_VERSION}. Stop the helper (Ctrl+C in its window) and run the command again to update it.`;
    paintNote();
  }

  // ---- keys and pastes on the screen
  const quiet = (e: Event): void => e.stopPropagation();
  screen.addEventListener('keyup', quiet);
  screen.addEventListener('keypress', quiet);
  screen.addEventListener('keydown', (e) => {
    e.stopPropagation(); // Meet's shortcuts never see what is typed here
    if (e.ctrlKey && e.shiftKey && (e.key === 'M' || e.key === 'm')) {
      e.preventDefault();
      screen.blur(); // the way out for a keyboard: Tab is the terminal's
      return;
    }
    if (e.ctrlKey && e.shiftKey && /^[cCvV]$/.test(e.key)) return; // copy and paste on Windows and Linux
    const d = keyData(e, client.state.modes.appCursor);
    if (d === null) return; // not the terminal's (⌘C and the like): the browser keeps it
    e.preventDefault();
    client.key(d);
  });
  screen.addEventListener('paste', (e) => {
    e.preventDefault();
    e.stopPropagation(); // not the panel's paste to the Text tab
    const words = e.clipboardData?.getData('text/plain') ?? '';
    if (words) client.paste(words.replace(/\r\n?|\n/g, '\r'));
  });

  sync();
  return {
    section,
    folds,
    update(info: DeckInfo) {
      const on = info.visible && info.shown === 'terminal';
      if (on !== inVideo) {
        inVideo = on;
        paintNote();
      }
      toggleButton.textContent = on ? 'Hide from my video' : 'Show in my video';
      toggleButton.setAttribute('aria-pressed', String(on));
      const focused = focusedIn(section);
      if (focused !== size) size.value = String(info.size);
      place.update(info.place);
      if (!section.hidden && rowEls.length && !cell.w) fit(); // the first time the tab is open on a session that started while it was not
    },
    onKey: () => false,
    destroy() {
      resize.disconnect();
      client.close();
      actions.terminalFeed(null);
      actions.terminalHide();
    },
  };
}
