// The Terminal tab of the Meet panel: one terminal that people work in together. The host presses "Share your terminal" (it talks to
// the helper running on their own computer: terminal/host.mjs) and sends the link; a guest pastes the link and presses "Join a
// session". Everyone sees the same screen live. Only the host can type to begin with; the host's "Let others type" switch lets
// guests type too, one at a time. The helper decides who may type; this tab only draws the screen it is sent and sends keys back.
//
// The screen is drawn from lines of coloured text (term-protocol.ts), made with the DOM's own calls (Meet requires Trusted Types).
// Keys typed on it never reach Meet's own shortcuts.

import { BRAND } from '../brand.ts';
import { button, el } from './paste-panel.ts';
import type { TabSection } from './paste-panel.ts';
import { TermClient, helperStale, mayType, typistName } from './term-client.ts';
import type { Change } from './term-client.ts';
import { keyData } from './term-keys.ts';
import { cssColour, FLAG, HELPER_VERSION, helperCommand, parseJoin } from './term-protocol.ts';
import type { Run } from './term-protocol.ts';

const NAME_KEY = `${BRAND.id}:terminal:name`;
/** Where the host's tab finds its helper. A different port (the helper's --admin-port N) is set by this storage key. */
const HELPER_KEY = `${BRAND.id}:terminal:helper`;
const HELPER_URL = 'ws://127.0.0.1:7682/admin';
const FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
const DEFAULT_FG = '#e8eaed';
const DEFAULT_BG = '#0e0f11';

function helperUrl(): string {
  try {
    const v = localStorage.getItem(HELPER_KEY);
    if (v && /^ws:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/admin$/.test(v)) return v;
  } catch {
    // storage blocked: the usual address
  }
  return HELPER_URL;
}
const savedName = (): string => {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
};

/** How wide one character is, as a share of the font size, in the terminal's font. */
let ratioCache = 0;
function charRatio(): number {
  if (ratioCache) return ratioCache;
  const ctx = document.createElement('canvas').getContext('2d');
  let r = 0.6;
  if (ctx) {
    ctx.font = `100px ${FONT}`;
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

export interface TerminalSection extends TabSection {
  /** A session is open (the tab's name turns accent, as for a card that is in the video). */
  live(): boolean;
}

/** `siteBase` is the address of the InFrame site (where this script came from): the helper package is served from there. */
export function createTerminalSection(siteBase: string): TerminalSection {
  const section = el('div', 'deck term');
  const folds = el('div', 'folds empty'); // nothing folds away here: the terminal and its few controls are the whole tab

  const message = el('p', 'hint');
  message.setAttribute('role', 'status');
  message.hidden = true;

  // ---- before a session: share yours or join one
  const start = el('div', 'drop term-start');
  const shareButton = button('Share your terminal', 'main', () => beginShare());
  const nameInput = el('input', 'term-input');
  nameInput.type = 'text';
  nameInput.maxLength = 24;
  nameInput.placeholder = 'Your name';
  nameInput.autocomplete = 'off';
  nameInput.setAttribute('aria-label', 'Your name');
  nameInput.value = savedName();
  const linkInput = el('input', 'term-input');
  linkInput.type = 'text';
  linkInput.placeholder = 'Paste the session link';
  linkInput.autocomplete = 'off';
  linkInput.spellcheck = false;
  linkInput.setAttribute('aria-label', 'Session link');
  const joinButton = button('Join a session', 'small wide', () => beginJoin());
  for (const input of [nameInput, linkInput]) {
    // typing and pasting here is not Meet's shortcuts, and not the panel's paste to the Text tab
    for (const type of ['keydown', 'keyup', 'keypress', 'paste']) input.addEventListener(type, (e) => e.stopPropagation());
  }
  linkInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') beginJoin();
  });
  const command = helperCommand(siteBase);
  const commandText = el('code', 'term-cmd-text', command ?? '');
  const copyCommandButton = button('Copy command', 'small', () => void copyCommand());
  const commandRow = el('div', 'term-cmd');
  commandRow.append(commandText, copyCommandButton);
  commandRow.hidden = !command;
  start.append(
    el('p', 'drop-title', 'Work in one terminal together'),
    shareButton,
    el(
      'p',
      'drop-text',
      command
        ? 'You choose when others can type. Start the helper first: in a terminal, in the folder you want to share, run this (it needs Node.js). Add a program after it to share that instead of a shell, for example: claude.'
        : 'You choose when others can type. It needs the InFrame helper running on your computer (see the instructions page).',
    ),
    commandRow,
    el('p', 'term-or', 'or join a session'),
    linkInput,
    nameInput,
    joinButton,
  );

  // ---- in a session
  const live = el('div', 'term-live');
  live.hidden = true;
  const bar = el('div', 'term-bar');
  const allowButton = button('Let others type', 'small', () => client.setEveryone(!client.state.everyone));
  allowButton.setAttribute('role', 'switch');
  allowButton.title = 'Off: only you can type. On: everyone can, one at a time. Turn it off to take the keyboard back at once.';
  const copyButton = button('Copy link', 'small', () => void copyLink());
  const shareAgain = button('Share link', 'small primary', () => client.share(true));
  const stopButton = button('Stop sharing', 'link', () => client.share(false));
  stopButton.title = 'The guests leave and the link stops working. Your program keeps running.';
  const badge = el('span', 'term-badge');
  const leaveButton = button('Leave', 'link', () => leave());
  const closeButton = button('Close', 'link', () => leave());
  bar.append(allowButton, copyButton, shareAgain, badge, el('span', 'term-spacer'), stopButton, leaveButton, closeButton);

  const screen = el('div', 'term-screen');
  screen.tabIndex = 0;
  screen.setAttribute('role', 'application');
  screen.setAttribute('aria-label', 'Shared terminal. Keys you type here go to the shared session while you are allowed to type. Ctrl+Shift+M leaves it.');
  const grid = el('div', 'term-grid');
  const cursor = el('div', 'term-cursor');
  grid.append(cursor);
  screen.append(grid);
  const note = el('p', 'note term-note');
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  const warn = el('p', 'note term-warn');
  warn.hidden = true;
  const stale = el('p', 'note term-warn');
  stale.hidden = true;
  // the host's way to end everything: the helper's own terminal gets the Ctrl+C (one typed on the shared screen goes to the program)
  const endHint = el('p', 'note term-end', 'To end the session for everyone, press Ctrl+C in the terminal window where you ran the helper command (not on the shared screen above: that Ctrl+C goes to the program). Stop sharing only removes the guests, and the program keeps running.');
  endHint.hidden = true;
  live.append(bar, screen, note, warn, stale, endHint);

  section.append(message, start, live);

  // ---- the connection
  const client = new TermClient((c) => changed(c));
  let rowEls: HTMLDivElement[] = [];
  let builtFor = '';
  let cell = { w: 0, h: 0 };
  let askedToShare = false;
  let pendingShare = false;
  let blockedNote = 0;

  const failHelp = command
    ? 'Could not reach the helper on this computer. Start it first: run the command below the button in the folder you want to share, then press Share your terminal again. If it is already running, check that Chrome allows this page to connect to apps on your device (the lock icon next to the address, then Site settings).'
    : 'Could not reach the helper on this computer. Start the InFrame helper first (see the instructions page), then press Share your terminal again.';
  const failJoin = 'Could not join. Check the link, and that the host is still sharing.';

  function beginShare(): void {
    pendingShare = true;
    askedToShare = false;
    message.hidden = true;
    client.connect(helperUrl(), 'Host', failHelp);
  }
  function beginJoin(): void {
    const parsed = parseJoin(linkInput.value, location.protocol === 'https:');
    if ('error' in parsed) {
      message.hidden = false;
      message.textContent = parsed.error;
      return;
    }
    const name = nameInput.value.trim();
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {
      // storage blocked: the name is asked again next time
    }
    pendingShare = false;
    message.hidden = true;
    client.connect(parsed.url, name, failJoin);
  }
  function leave(): void {
    client.close();
    pendingShare = false;
    message.hidden = true;
    rowEls = [];
    builtFor = '';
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
  async function copyLink(): Promise<void> {
    const url = client.state.url;
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      copyButton.textContent = 'Copied';
    } catch {
      copyButton.textContent = 'Not copied';
    }
    window.setTimeout(() => (copyButton.textContent = 'Copy link'), 1600);
  }

  // ---- drawing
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
    if (c.rows) {
      build();
      drawRows(c.rows);
    }
    if (c.state || c.rows === 'all') sync();
  }

  /** Which view, which buttons, what the line under the terminal says. */
  function sync(): void {
    const s = client.state;
    const inSession = s.status === 'live' || (s.status === 'ended' && !s.failed);
    const connecting = s.status === 'connecting';
    start.hidden = inSession;
    live.hidden = !inSession;
    shareButton.disabled = joinButton.disabled = connecting;
    shareButton.textContent = connecting && pendingShare ? 'Connecting…' : 'Share your terminal';
    joinButton.textContent = connecting && !pendingShare ? 'Joining…' : 'Join a session';
    if (s.status === 'ended' && s.failed) {
      message.hidden = false;
      message.textContent = s.message;
    } else if (s.status === 'live' || s.status === 'connecting') {
      message.hidden = true;
    }
    if (!inSession) return;

    const host = s.you?.role === 'admin';
    const over = s.status === 'ended';
    if (host && s.status === 'live' && !s.sharing && pendingShare && !askedToShare) {
      askedToShare = true;
      client.share(true); // "Share your terminal": the link comes back a moment later
    }
    allowButton.hidden = !host || over || !s.sharing;
    allowButton.setAttribute('aria-checked', String(s.everyone));
    allowButton.classList.toggle('on', s.everyone);
    copyButton.hidden = !host || over || !s.sharing || !s.url;
    shareAgain.hidden = !host || over || s.sharing;
    stopButton.hidden = !host || over || !s.sharing;
    leaveButton.hidden = host || over;
    closeButton.hidden = !over;
    badge.hidden = host || over;
    badge.textContent = mayType(s) ? 'You can type' : 'Viewing only';
    badge.classList.toggle('on', mayType(s));
    screen.classList.toggle('readonly', !mayType(s));

    const typist = typistName(s);
    const others = s.people.filter((p) => p.id !== s.you?.id);
    let text: string;
    if (over) text = s.message;
    else if (typist && typist !== 'You') text = `${typist} is typing`;
    else if (host && s.sharing) text = others.length ? `${others.length} here: ${others.map((p) => p.name).join(', ')}` : 'Nobody has joined yet. Send them the link.';
    else if (host) text = 'Only you can see this. Press Share link to let others watch.';
    else text = mayType(s) ? 'You can type. One person types at a time.' : 'The host decides when you can type.';
    note.textContent = text;
    warn.hidden = !(host && s.sharing && s.local && !over);
    warn.textContent = 'This link works on this computer only. For other computers, run ngrok http 7681 first, then press Stop sharing and Share link.';
    endHint.hidden = !host || over;
    stale.hidden = !(host && helperStale(s) && !over);
    stale.textContent = `Your helper is ${s.helper ? `version ${s.helper}` : 'an older version'} and this page expects ${HELPER_VERSION}. Stop the helper (Ctrl+C) and run the command again to update it.`;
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
    if (!mayType(client.state)) {
      note.textContent = client.state.status === 'live' ? 'Viewing only: the host has not allowed typing.' : note.textContent;
      window.clearTimeout(blockedNote);
      blockedNote = window.setTimeout(() => sync(), 2500);
      return;
    }
    client.key(d);
  });
  screen.addEventListener('paste', (e) => {
    e.preventDefault();
    e.stopPropagation(); // not the panel's paste to the Text tab
    const words = e.clipboardData?.getData('text/plain') ?? '';
    if (words && mayType(client.state)) client.paste(words.replace(/\r\n?|\n/g, '\r'));
  });

  sync();
  return {
    section,
    folds,
    live: () => client.state.status === 'live',
    update() {
      if (!section.hidden && rowEls.length && !cell.w) fit(); // the first time the tab is open on a session that started while it was not
    },
    onKey: () => false,
    destroy() {
      resize.disconnect();
      window.clearTimeout(blockedNote);
      client.close();
    },
  };
}
