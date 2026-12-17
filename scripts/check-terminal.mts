// Offline checks for the terminal in your video: the key mapping, the screen keeper (each run knows its column), where the painter puts
// every run, and then a real helper (terminal/host.mjs) running a real program with your InFrame tab connected over a real websocket:
// the one door, who may use it, typing, pasting, the end of the program, the command line and Ctrl+C. The tab's own drawing and the
// card in the video are checked in the browser suite.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { keyData } from '../src/meet/term-keys.ts';
import { cssColour, DEFAULT_COLS, DEFAULT_ROWS, FLAG, HELPER_VERSION, helperCommand, helperFile, paletteColour } from '../src/meet/term-protocol.ts';
import type { Row, ServerMessage } from '../src/meet/term-protocol.ts';
import { applyMessage, helperStale, newState } from '../src/meet/term-client.ts';
import type { TermState } from '../src/meet/term-client.ts';
import { cellFor, DEFAULT_BG, DEFAULT_FG, layoutTerminal } from '../src/meet/term-draw.ts';
import { createScreen } from '../terminal/screen.mjs';
import { defaultShell, invokedFrom, startHost } from '../terminal/host.mjs';

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 4000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(15);
  }
  return fn();
}

// ------------------------------------------------------------------ keys
const k = (key: string, o: Partial<{ code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean; isComposing: boolean }> = {}, app = false): string | null =>
  keyData({ key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...o }, app);
check('keys: a letter is itself, and a capital, a symbol, an emoji', k('a') === 'a' && k('A', { shiftKey: true }) === 'A' && k('#') === '#' && k('😀') === '😀');
check('keys: Enter is a carriage return; Shift+Enter a newline', k('Enter') === '\r' && k('Enter', { shiftKey: true }) === '\n');
check('keys: Backspace, Tab, Shift+Tab, Escape', k('Backspace') === '\x7f' && k('Tab') === '\t' && k('Tab', { shiftKey: true }) === '\x1b[Z' && k('Escape') === '\x1b');
check('keys: Ctrl+C and Ctrl+D and Ctrl+[ are the control bytes', k('c', { ctrlKey: true }) === '\x03' && k('d', { ctrlKey: true }) === '\x04' && k('[', { ctrlKey: true }) === '\x1b' && k('C', { ctrlKey: true, shiftKey: true }) === '\x03');
check('keys: arrows, and in application form when the program asks', k('ArrowUp') === '\x1b[A' && k('ArrowLeft') === '\x1b[D' && k('ArrowUp', {}, true) === '\x1bOA' && k('Home') === '\x1b[H');
check('keys: Ctrl+arrow and Shift+arrow carry their modifier', k('ArrowRight', { ctrlKey: true }) === '\x1b[1;5C' && k('ArrowLeft', { shiftKey: true }) === '\x1b[1;2D');
check('keys: Delete, PageUp, F1, F5', k('Delete') === '\x1b[3~' && k('PageUp') === '\x1b[5~' && k('F1') === '\x1bOP' && k('F5') === '\x1b[15~');
check('keys: Alt+letter is Escape then the letter, from the physical key (a Mac gives a symbol for Option+B)', k('b', { altKey: true }) === '\x1bb' && k('∫', { altKey: true, code: 'KeyB' }) === '\x1bb');
check('keys: Cmd shortcuts, lone modifiers, dead keys and composing input are left alone', k('c', { metaKey: true }) === null && k('Shift') === null && k('Control') === null && k('Dead') === null && k('é', { isComposing: true }) === null);

// ------------------------------------------------------------------ protocol helpers
check('palette: standard, cube and grey colours', paletteColour(1) === '#cd3131' && paletteColour(16) === '#000000' && paletteColour(231) === '#ffffff' && paletteColour(232) === '#080808' && cssColour(null) === null && cssColour('#123456') === '#123456' && cssColour(2) === '#0dbc79');
check('size: a coding agent\'s boxes and tables fit by default (100 columns, 30 lines)', DEFAULT_COLS === 100 && DEFAULT_ROWS === 30);

// ------------------------------------------------------------------ how a host starts the helper
const SITE = 'https://geekofycoder.github.io/inframe/';
check('helper command: one npx line naming the package on the site, in the version this page expects', helperCommand(SITE) === `npx ${SITE}inframe-terminal-${HELPER_VERSION}.tgz` && helperFile() === `inframe-terminal-${HELPER_VERSION}.tgz`);
check('helper command: the same without the address\'s closing slash; no address (or a broken one) gives no command', helperCommand('https://geekofycoder.github.io/inframe') === helperCommand(SITE) && helperCommand('') === null && helperCommand('not an address') === null);
check('default program: the user\'s shell; with none, bash, and PowerShell on Windows', defaultShell({ SHELL: '/bin/zsh' }, 'darwin') === '/bin/zsh' && defaultShell({}, 'linux') === '/bin/bash' && defaultShell({}, 'darwin') === '/bin/bash' && defaultShell({}, 'win32') === 'powershell.exe' && defaultShell({ SHELL: 'C:\\Git\\bash.exe' }, 'win32') === 'C:\\Git\\bash.exe');
check('default folder: where npm was typed in (INIT_CWD), else where the helper runs', invokedFrom({ INIT_CWD: '/work/proj' }, '/repo') === '/work/proj' && invokedFrom({}, '/repo') === '/repo');
{
  const hi = (v?: string): ServerMessage => ({ t: 'hi', ...(v === undefined ? {} : { v }), cols: 10, rows: 2 });
  const same = newState();
  const other = newState();
  const none = newState();
  applyMessage(same, hi(HELPER_VERSION));
  applyMessage(other, hi('0.0.1'));
  applyMessage(none, hi());
  check('version: the page\'s own version is fine; another, or none at all (an older helper), is out of date; nothing is said before hello', !helperStale(same) && helperStale(other) && other.helper === '0.0.1' && helperStale(none) && none.helper === '' && !helperStale(newState()));
  const s = newState();
  applyMessage(s, hi(HELPER_VERSION));
  const before = s.seen;
  applyMessage(s, { t: 'screen', rows: [], cur: { x: 0, y: 0, visible: true }, modes: { appCursor: false, paste: false } });
  check('screen state: there is something to show only once the whole screen has arrived (not at hello)', before === false && s.seen === true && s.status === 'live');
  applyMessage(s, { t: 'end', reason: 'The program ended (exit 0).' });
  check('screen state: the end says why and the session is over', s.status === 'ended' && /ended/.test(s.message));
  const o = newState();
  applyMessage(o, hi('0.1.0'));
  const unknown = [{ t: 'people', people: [] }, { t: 'typing', id: null }, { t: 'mode', everyone: false }, { t: 'share', sharing: false, url: null, local: true }].map((m) => applyMessage(o, m as unknown as ServerMessage));
  check('older helper: messages from the version that had guests (people, typing, mode, share) are ignored, not a fault', unknown.every((c) => c && c.rows === null && c.state === false) && o.status === 'live' && helperStale(o));
}

// ------------------------------------------------------------------ the screen
const wrote = (s: ReturnType<typeof createScreen>, data: string): Promise<void> => new Promise<void>((r) => s.write(data, () => r()));
{
  const s = createScreen(20, 4);
  await wrote(s, '\x1b[1;31mred\x1b[0m plain\r\n\x1b[48;5;21m blue \x1b[0m\r\n\x1b[38;2;10;20;30mrgb\x1b[0m');
  const first = s.changes()!;
  const row0 = first.rows.find(([y]: [number]) => y === 0)![1];
  check('screen: bold red text is a run with a palette colour and the bold flag', row0[0][0] === 'red' && row0[0][1] === 1 && (row0[0][3] & 1) === 1 && row0[1][0] === ' plain' && row0[1][1] === null);
  check('screen: every run says which column it starts in and how many cells it covers', row0[0][4] === 0 && row0[0][5] === 3 && row0[1][4] === 3 && row0[1][5] === 6, JSON.stringify(row0));
  const row1 = first.rows.find(([y]: [number]) => y === 1)![1];
  check('screen: a background colour is kept, even on spaces', row1[0][2] === 21 && row1[0][0] === ' blue ' && row1[0][5] === 6);
  const row2 = first.rows.find(([y]: [number]) => y === 2)![1];
  check('screen: a true colour comes as #rrggbb', row2[0][1] === '#0a141e');
  check('screen: lines with nothing on them are empty and plain spaces at the end are left out', first.rows.find(([y]: [number]) => y === 3)![1].length === 0 && row0.at(-1)![0] === ' plain' && row0.at(-1)![5] === 6);
  check('screen: nothing new, nothing sent', s.changes() === null);
  await wrote(s, '\x1b[3;1HX');
  const next = s.changes()!;
  check('screen: only the line that changed is sent, with the cursor', next.rows.length === 1 && next.rows[0][0] === 2 && next.cur.y === 2 && next.cur.x === 1);
  await wrote(s, '\x1b[?25l');
  check('screen: a program that hides the cursor is noticed, and showing it again too', s.changes()!.cur.visible === false);
  await wrote(s, '\x1b[?25h\x1b[?2004h\x1b[?1h');
  const m = s.changes()!;
  check('screen: the cursor comes back, and bracketed paste and application arrows are reported', m.cur.visible === true && m.modes.paste === true && m.modes.appCursor === true);
  check('screen: full() is the whole screen as last sent (for a tab that connects late)', s.full().rows.length === 4 && s.full().rows[0][0][0] === 'red');
  s.dispose();
}
{
  // anything that is not plain keyboard text is a run of one character, so the text after it cannot drift out of line
  const s = createScreen(30, 4);
  await wrote(s, 'ab─cd\r\n漢字ab\r\néa ⏺ x');
  const rows = new Map(s.changes()!.rows as [number, Row][]);
  const r0 = rows.get(0)!;
  check('screen: a box-drawing character is a run of its own at its column, and the text after it keeps its column', r0.length === 3 && r0[0][0] === 'ab' && r0[0][4] === 0 && r0[1][0] === '─' && r0[1][4] === 2 && r0[1][5] === 1 && r0[2][0] === 'cd' && r0[2][4] === 3, JSON.stringify(r0));
  const r1 = rows.get(1)!;
  check('screen: wide characters are drawn once, each covering two cells, and what follows starts after them', r1.length === 3 && r1[0][0] === '漢' && r1[0][4] === 0 && r1[0][5] === 2 && r1[1][0] === '字' && r1[1][4] === 2 && r1[1][5] === 2 && r1[2][0] === 'ab' && r1[2][4] === 4, JSON.stringify(r1));
  const r2 = rows.get(2)!;
  check('screen: an accented letter and a symbol are their own runs, a plain letter and a space between them are not', r2[0][0] === 'é' && r2[0][4] === 0 && r2[1][0] === 'a ' && r2[1][4] === 1 && r2[2][0] === '⏺' && r2[2][4] === 3 && r2[3][0] === ' x' && r2[3][4] === 4, JSON.stringify(r2));
  s.dispose();
}

// ------------------------------------------------------------------ where the painter puts everything
{
  const cell = cellFor(14.4);
  const lines: Row[] = [
    [['hello', null, null, 0, 0, 5], ['─', 2, null, FLAG.bold, 5, 1], ['xy', '#102030', 4, FLAG.underline, 6, 2]],
    [['inv', 1, 2, FLAG.inverse, 3, 3], ['gone', null, null, FLAG.hidden, 10, 4], ['   ', null, 7, 0, 20, 3]],
  ];
  const L = layoutTerminal(lines, 40, 2, { x: 5, y: 1, visible: true }, cell);
  const texts = L.ops.filter((o) => o.k === 'text');
  const fills = L.ops.filter((o) => o.k === 'fill');
  check('painter: the picture is as wide as its columns and as tall as its lines', L.width === Math.ceil(40 * 14.4) && L.height === 2 * cell.h);
  check('painter: each run of text is put at its own column (not where the one before it happens to end)', texts.length === 4 && texts[0].k === 'text' && texts[0].x === 0 && texts[1].x === 5 * 14.4 && texts[2].x === 6 * 14.4 && texts[0].y === cell.base);
  check('painter: colours, bold and the terminal\'s own colours', texts[0].k === 'text' && texts[0].c === DEFAULT_FG && texts[1].k === 'text' && texts[1].c === paletteColour(2) && texts[1].bold === true && texts[2].k === 'text' && texts[2].c === '#102030');
  check('painter: a background fills exactly the cells the run covers, on its own line', fills.some((o) => o.x === 6 * 14.4 && o.y === 0 && o.w === 2 * 14.4 && o.h === cell.h && o.c === paletteColour(4)));
  check('painter: an inverse run swaps its colours, and hidden text and blank runs are not drawn as text', fills.some((o) => o.x === 3 * 14.4 && o.y === cell.h && o.c === paletteColour(1)) && texts.some((o) => o.k === 'text' && o.s === 'inv' && o.c === paletteColour(2)) && !texts.some((o) => o.k === 'text' && (o.s === 'gone' || o.s.trim() === '')));
  check('painter: an inverse run with the terminal\'s own colours uses its dark and light ones', layoutTerminal([[['x', null, null, FLAG.inverse, 0, 1]]], 5, 1, { x: 0, y: 0, visible: false }, cell).ops.some((o) => o.k === 'fill' && o.c === DEFAULT_FG) && layoutTerminal([[['x', null, null, FLAG.inverse, 0, 1]]], 5, 1, { x: 0, y: 0, visible: false }, cell).ops.some((o) => o.k === 'text' && o.c === DEFAULT_BG));
  check('painter: an underline is a line along the bottom of the run, after the text', fills.some((o) => o.x === 6 * 14.4 && o.w === 2 * 14.4 && o.h === 2 && o.y === cell.h - 3 && o.c === '#102030') && L.ops.findIndex((o) => o.k === 'fill' && o.h === 2) > L.ops.findIndex((o) => o.k === 'text'));
  check('painter: the cursor is a bar at its cell, and not drawn when the program hides it', fills.some((o) => o.x === 5 * 14.4 && o.y === cell.h && o.w === 3 && o.h === cell.h) && !layoutTerminal(lines, 40, 2, { x: 5, y: 1, visible: false }, cell).ops.some((o) => o.k === 'fill' && o.w === 3));
  check('painter: lines the screen has not sent yet are blank, not a fault', layoutTerminal([], 10, 3, { x: 0, y: 0, visible: false }, cell).ops.length === 0);
  const oldRuns = layoutTerminal([[['ab', null, null, 0], ['cd', 2, null, 0]] as unknown as Row], 10, 1, { x: 0, y: 0, visible: false }, cell).ops.filter((o) => o.k === 'text');
  check('painter: runs from an older helper (no columns) go one after the other, so they still draw', oldRuns.length === 2 && oldRuns[0].x === 0 && oldRuns[1].x === 2 * 14.4 && oldRuns.every((o) => Number.isFinite(o.x) && Number.isFinite(o.y)));
}

// ------------------------------------------------------------------ a real helper, a real program, a real connection
class Conn {
  ws: WebSocket;
  state: TermState = newState();
  msgs: ServerMessage[] = [];
  closed: number | null = null;
  opened: Promise<boolean>;
  constructor(url: string, opts: ConstructorParameters<typeof WebSocket>[2] = {}) {
    this.ws = new WebSocket(url, opts);
    this.opened = new Promise((res) => {
      this.ws.on('open', () => res(true));
      this.ws.on('error', () => res(false));
      this.ws.on('unexpected-response', () => res(false));
    });
    this.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString()) as ServerMessage;
      this.msgs.push(m);
      applyMessage(this.state, m);
    });
    this.ws.on('close', (code) => (this.closed = code));
  }
  send(m: unknown): void {
    this.ws.send(JSON.stringify(m));
  }
  text(): string {
    return this.state.lines.map((row) => row.map((r) => r[0]).join('')).join('\n');
  }
  close(): void {
    this.ws.close();
  }
}
const refused = async (url: string, opts = {}): Promise<boolean> => !(await new Conn(url, opts).opened);

const events: string[] = [];
const host = await startHost({ command: '/bin/cat', cols: 40, rows: 8, adminPort: 0, localOrigins: true, log: (m: string) => events.push(m) });
const ADMIN = `ws://127.0.0.1:${host.adminPort}/admin`;

check('helper: a page on another site cannot be your tab', await refused(ADMIN, { origin: 'https://evil.example' }));
check('helper: a page on meet.google.com can be your tab (so can a program on this computer)', await (async () => {
  const c = new Conn(ADMIN, { origin: 'https://meet.google.com' });
  const ok = await c.opened;
  c.close();
  return ok;
})());
check('helper: a request that names another host (DNS rebinding) is refused', await refused(ADMIN, { headers: { Host: 'evil.example:80' } }));
check('helper: the door has one path only', await refused(`ws://127.0.0.1:${host.adminPort}/other`));
check('helper: there is only the one door: no guest port, no link, nothing to tunnel', !('guestPort' in host) && !('sharing' in host) && !('gate' in host));

const a = new Conn(ADMIN);
await a.opened;
check('tab: is told the size, and the screen arrives whole', await until(() => a.state.status === 'live' && a.state.cols === 40 && a.state.rows === 8 && a.state.seen));
check('tab: the helper says its version, the one this page expects', a.state.helper === HELPER_VERSION && !helperStale(a.state));
check('helper: knows a tab is connected', host.connected === true && events.some((e) => /tab is connected/.test(e)));
{
  const old = await startHost({ command: '/bin/cat', adminPort: 0, localOrigins: true, version: '0.0.1' });
  const c = new Conn(`ws://127.0.0.1:${old.adminPort}/admin`);
  await c.opened;
  check('version: a helper of another version says so, and the page can tell it is out of date', await until(() => c.state.status === 'live') && c.state.helper === '0.0.1' && helperStale(c.state));
  c.close();
  old.close();
}

a.send({ t: 'key', d: 'hello' });
check('typing: keys reach the program, and its output comes back to the tab', await until(() => a.text().includes('hello') && host.screen.text().join('\n').includes('hello')));
a.send({ t: 'share', on: true });
a.send({ t: 'mode', everyone: true });
a.send({ t: 'join', name: 'Ann' });
a.send({ t: 'key', d: '!' });
check('old messages: sharing, "everyone", and joining are gone: they do nothing, and typing still works after them', await until(() => a.text().includes('hello!')) && a.msgs.every((m) => ['hi', 'screen', 'rows', 'end'].includes(m.t)));
a.send({ t: 'key', d: 'k'.repeat(9000) });
await sleep(200);
check('limits: one message of 9000 characters is refused', !host.screen.text().join('\n').includes('kkkkkkkkkk'));
a.send({ t: 'paste', d: 'pasted words' });
check('paste: goes in whole', await until(() => a.text().includes('pasted words')));
a.send({ t: 'nonsense' });
a.send({ t: 'key', d: 5 });
a.send({ t: 'key' });
a.ws.send('not json');
a.send({ t: 'key', d: '?' });
check('junk: messages that are not keys or pastes are ignored without harm', await until(() => a.text().includes('pasted words?')));

// a program that hides its cursor and asks for bracketed paste
const rawModes = await (async () => {
  const h2 = await startHost({ command: '/bin/sh', args: ['-c', 'printf "\\033[?2004h\\033[?25l"; cat'], cols: 30, rows: 5, adminPort: 0, localOrigins: true });
  const c = new Conn(`ws://127.0.0.1:${h2.adminPort}/admin`);
  await c.opened;
  await until(() => c.state.modes.paste && c.state.cur.visible === false);
  const sawModes = c.state.modes.paste && !c.state.cur.visible;
  c.send({ t: 'paste', d: 'a\x1b[201~b' });
  await sleep(400);
  const shown = c.text();
  c.close();
  h2.close();
  return { sawModes, shown };
})();
check('screen over the wire: a program\'s hidden cursor and bracketed-paste request reach the page', rawModes.sawModes);
check('paste: it is wrapped for a program that asked for that, and cannot end its own wrapper early', rawModes.shown.includes('^[[200~ab^[[201~'), JSON.stringify(rawModes.shown.slice(0, 60)));

// a tab that connects late, a tab that reloads, a tab that goes
const late = new Conn(ADMIN);
await late.opened;
check('replaced: a second tab (a reload) replaces the first, and sees the whole screen as it is now, not a blank one', await until(() => a.closed === 4000 && late.text().includes('hello!') && late.text().includes('pasted words')));
late.close();
check('tab leaves: the helper notices, and keeps running', await until(() => host.connected === false) && events.some((e) => /tab disconnected/.test(e)));
const back = new Conn(ADMIN);
await back.opened;
check('tab returns: the program is still there, with what it showed', await until(() => back.text().includes('hello!')));
host.close();
check('end: closing the helper tells the tab why and ends the connection', await until(() => back.state.status === 'ended' && /closed the session/.test(back.state.message) && back.closed !== null));
check('end: nothing listens any more', await refused(ADMIN));

// the program ends by itself
{
  const h = await startHost({ command: '/bin/sh', args: ['-c', 'sleep 0.4'], cols: 20, rows: 4, adminPort: 0, localOrigins: true });
  const c = new Conn(`ws://127.0.0.1:${h.adminPort}/admin`);
  await c.opened;
  check('program ends: the tab is told, with the reason', await until(() => c.state.status === 'ended' && /ended/.test(c.state.message), 6000));
}

check('a helper cannot start on a port that is taken', await (async () => {
  const h = await startHost({ command: '/bin/cat', adminPort: 0, localOrigins: true });
  try {
    await startHost({ command: '/bin/cat', adminPort: h.adminPort });
    return false;
  } catch {
    return true;
  } finally {
    h.close();
  }
})());

// ------------------------------------------------------------------ the command line (terminal/cli.mjs)
const CLI = fileURLToPath(new URL('../terminal/cli.mjs', import.meta.url));
const freePort = (): Promise<number> =>
  new Promise((res) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => res(port));
    });
  });
/** The environment of a person typing the command: no npm around it, unless said. */
const typed = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const k of ['INIT_CWD', 'npm_lifecycle_event']) if (!(k in extra)) delete e[k];
  return e;
};
const runCli = (args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string }> =>
  new Promise((res) => {
    const c = spawn(process.execPath, [CLI, ...args], { cwd, env });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (out += d));
    c.on('close', (code) => res({ code, out }));
  });
/** Runs the helper with a program that writes where it started into where.txt, and says which folder that was. */
async function startedIn(cwd: string, env: NodeJS.ProcessEnv, extra: string[] = []): Promise<{ where: string; banner: string }> {
  const marker = pathJoin(cwd, 'where.txt');
  rmSync(marker, { force: true }); // a run before this one may have left it
  const admin = await freePort();
  const c = spawn(process.execPath, [CLI, '--admin-port', String(admin), ...extra, '/bin/sh', '-c', `pwd > '${marker}'; sleep 30`], { cwd, env });
  let banner = '';
  c.stdout.on('data', (d) => (banner += d));
  const ok = await until(() => existsSync(marker) && readFileSync(marker, 'utf8').trim() !== '', 8000);
  const where = ok ? readFileSync(marker, 'utf8').trim() : '';
  c.kill('SIGTERM');
  await new Promise((res) => c.on('close', res));
  return { where, banner };
}
{
  const base = realpathSync(mkdtempSync(pathJoin(tmpdir(), 'inframe-cli-')));
  const dirA = pathJoin(base, 'a');
  const dirB = pathJoin(base, 'b');
  mkdirSync(dirA);
  mkdirSync(dirB);

  const plain = await startedIn(dirA, typed());
  check('command line: with no folder named, the program starts in the folder it was run from', plain.where === dirA, plain.where);
  check('command line: the start-up message says which folder is shown, and where to type', plain.banner.includes(`Folder: ${dirA}`) && /Show in my video/.test(plain.banner) && /Type in the Terminal tab/.test(plain.banner) && !/ngrok|guest|link/i.test(plain.banner));
  const viaNpm = await startedIn(dirA, typed({ INIT_CWD: dirB }));
  check('command line: run through npm (which works from the package folder), it starts where npm was typed in', viaNpm.where === dirB, viaNpm.where);
  const chosen = await startedIn(dirA, typed({ INIT_CWD: dirA }), ['--cwd', dirB]);
  check('command line: --cwd names another folder, and wins', chosen.where === dirB, chosen.where);

  const missing = await runCli(['--cwd', pathJoin(base, 'nowhere')], base, typed());
  check('command line: a folder that does not exist is refused with its name, and nothing starts', missing.code === 2 && missing.out.includes('does not exist') && missing.out.includes('nowhere'), missing.out.trim().slice(0, 100));
  const helpPackaged = await runCli(['--help'], base, typed());
  const helpNpm = await runCli(['--help'], base, typed({ npm_lifecycle_event: 'terminal' }));
  check('command line: help names the command as it was typed (the packaged one, or through npm)', helpPackaged.code === 0 && /^ {2}inframe-terminal \[options\]/m.test(helpPackaged.out) && /^ {2}npm run terminal -- \[options\]/m.test(helpNpm.out));
  check('command line: help lists the size (100 by 30) and no longer mentions guests, tunnels or links', /--cols N .*\(100\)/.test(helpPackaged.out) && /--rows N .*\(30\)/.test(helpPackaged.out) && !/guest|ngrok|tunnel|--public|--lan/i.test(helpPackaged.out));
  const bad = await runCli(['--nonsense'], base, typed());
  check('command line: an unknown option is refused and the help is shown', bad.code === 2 && bad.out.includes('Unknown option') && bad.out.includes('--cwd'));
  const old = await runCli(['--guest-port', '7681'], base, typed());
  check('command line: the old sharing options are refused as unknown, not quietly ignored', old.code === 2 && old.out.includes('Unknown option --guest-port'));

  // Ctrl+C in the terminal where the helper runs is how the host ends everything (the Terminal tab says so)
  {
    const admin = await freePort();
    const child = spawn(process.execPath, [CLI, '--admin-port', String(admin), '/bin/cat'], { cwd: base, env: typed() });
    const exited = new Promise<number | null>((res) => child.on('close', (code) => res(code)));
    let tab: Conn | null = null;
    for (let tries = 0; tries < 60 && !tab; tries++) {
      const c = new Conn(`ws://127.0.0.1:${admin}/admin`);
      if (await c.opened) tab = c;
      else await sleep(100);
    }
    if (!tab) throw new Error('the helper did not start for the Ctrl+C check');
    await until(() => tab!.state.status === 'live');
    child.kill('SIGINT'); // what Ctrl+C sends to a program running in a terminal window
    const code = await Promise.race([exited, sleep(6000).then(() => 'still running')]);
    check('Ctrl+C: in the helper\'s own terminal it ends the helper cleanly', code === 0, String(code));
    // the "end" message comes first and the socket's close a moment later, so wait for both
    check('Ctrl+C: the tab is told the session was closed, then cut off', await until(() => tab!.msgs.some((m) => m.t === 'end' && /closed the session/.test(m.reason)) && tab!.closed !== null));
    check('Ctrl+C: afterwards the door is shut', await refused(`ws://127.0.0.1:${admin}/admin`));
  }
  rmSync(base, { recursive: true, force: true });
}

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll terminal checks passed');
process.exit(0);
