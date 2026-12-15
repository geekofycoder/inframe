// Offline checks for the shared terminal: the key mapping, the link parser, the typing gate, the screen keeper, and then a real
// helper (terminal/host.mjs) running a real program with a host and guests connected to it over real websockets, to prove who can
// type and when: guests only while the host allows it, one at a time, never able to become the host, the old link dead once
// sharing stops. The tab's own drawing is checked in the browser suite.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { keyData } from '../src/meet/term-keys.ts';
import { cleanName, cssColour, HELPER_VERSION, helperCommand, helperFile, paletteColour, parseJoin } from '../src/meet/term-protocol.ts';
import type { ServerMessage } from '../src/meet/term-protocol.ts';
import { applyMessage, helperStale, mayType, newState, typistName } from '../src/meet/term-client.ts';
import type { TermState } from '../src/meet/term-client.ts';
import { createGate } from '../terminal/gate.mjs';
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
check('names: control characters and newlines go, long names are cut, empty is Guest', cleanName('A' + String.fromCharCode(0) + 'n\na' + String.fromCharCode(0x202e)) === 'A n a' && [...cleanName('x'.repeat(80))].length === 24 && cleanName('  ') === 'Guest' && cleanName(null) === 'Guest');
check('palette: standard, cube and grey colours', paletteColour(1) === '#cd3131' && paletteColour(16) === '#000000' && paletteColour(231) === '#ffffff' && paletteColour(232) === '#080808' && cssColour(null) === null && cssColour('#123456') === '#123456' && cssColour(2) === '#0dbc79');
const T = 'abcdefghijklmnopqrstuvwxyz012345';
const join = (s: string, secure = true) => parseJoin(s, secure);
check('join: a wss link, an https link and a bare address all become a websocket address', 'url' in join(`wss://x.example/s/${T}`) && (join(`https://x.example/s/${T}`) as { url: string }).url === `wss://x.example/s/${T}` && (join(`x.example/s/${T}`) as { url: string }).url === `wss://x.example/s/${T}`);
check('join: this computer works with plain ws, and a link with spaces or quotes round it', (join(`ws://127.0.0.1:7681/s/${T}`) as { url: string }).url === `ws://127.0.0.1:7681/s/${T}` && 'url' in join(`  "localhost:7681/s/${T}"  `));
check('join: a plain ws link to another computer is refused on Meet (mixed content), with the reason', 'error' in join(`ws://192.168.1.5:7681/s/${T}`, true) && /secure/.test((join(`ws://192.168.1.5:7681/s/${T}`, true) as { error: string }).error) && 'url' in join(`ws://192.168.1.5:7681/s/${T}`, false));
check('join: empty, not a link, and a path that is not a session are refused', 'error' in join('') && 'error' in join('hello world') && 'error' in join('wss://x.example/other') && 'error' in join('wss://x.example/s/short'));

// ------------------------------------------------------------------ how a host starts the helper
const SITE = 'https://geekofycoder.github.io/inframe/';
check('helper command: one npx line naming the package on the site, in the version this page expects', helperCommand(SITE) === `npx ${SITE}inframe-terminal-${HELPER_VERSION}.tgz` && helperFile() === `inframe-terminal-${HELPER_VERSION}.tgz`);
check('helper command: the same without the address\'s closing slash; no address (or a broken one) gives no command', helperCommand('https://geekofycoder.github.io/inframe') === helperCommand(SITE) && helperCommand('') === null && helperCommand('not an address') === null);
check('default program: the user\'s shell; with none, bash, and PowerShell on Windows', defaultShell({ SHELL: '/bin/zsh' }, 'darwin') === '/bin/zsh' && defaultShell({}, 'linux') === '/bin/bash' && defaultShell({}, 'darwin') === '/bin/bash' && defaultShell({}, 'win32') === 'powershell.exe' && defaultShell({ SHELL: 'C:\\Git\\bash.exe' }, 'win32') === 'C:\\Git\\bash.exe');
check('default folder: where npm was typed in (INIT_CWD), else where the helper runs', invokedFrom({ INIT_CWD: '/work/proj' }, '/repo') === '/work/proj' && invokedFrom({}, '/repo') === '/repo');
{
  const hi = (v?: string): ServerMessage => ({ t: 'hi', ...(v === undefined ? {} : { v }), you: { id: 1, name: 'Host', role: 'admin' }, cols: 10, rows: 2, everyone: false, sharing: false, url: null, local: true, people: [], typing: null });
  const same = newState();
  const other = newState();
  const none = newState();
  applyMessage(same, hi(HELPER_VERSION));
  applyMessage(other, hi('0.0.1'));
  applyMessage(none, hi());
  check('version: the page\'s own version is fine; another, or none at all (an older helper), is out of date; nothing is said before hello', !helperStale(same) && helperStale(other) && other.helper === '0.0.1' && helperStale(none) && none.helper === '' && !helperStale(newState()));
}

// ------------------------------------------------------------------ the gate
{
  const g = createGate({ holdMs: 1000 });
  const host = { id: 1, role: 'admin' };
  const ann = { id: 2, role: 'guest' };
  const bo = { id: 3, role: 'guest' };
  check('gate: the host can always type', g.allow(host, 0).ok);
  check('gate: a guest cannot while it is off', !g.allow(ann, 10).ok && g.allow(ann, 10).why === 'view');
  g.setEveryone(true);
  check('gate: a guest can once it is on', g.allow(ann, 5000).ok && g.holder(5000) === 2);
  check('gate: a second guest is dropped while the first holds the keyboard', !g.allow(bo, 5500).ok && g.allow(bo, 5500).why === 'busy');
  check('gate: the first keeps it while they keep typing', g.allow(ann, 5900).ok && !g.allow(bo, 6300).ok);
  check('gate: the second can type once the first has been idle', g.allow(bo, 7000).ok && g.holder(7000) === 3);
  check('gate: the host takes the keyboard from a guest at once', g.allow(host, 7400).ok && g.holder(7400) === 1 && !g.allow(ann, 7500).ok);
  check('gate: the holder is none once idle, and expire says so once', g.holder(9000) === null && g.expire(9000) === true && g.expire(9001) === false);
  g.allow(ann, 20000);
  check('gate: turning it off takes the keyboard from a guest at once', g.setEveryone(false) === true && !g.allow(ann, 20001).ok);
  const g2 = createGate({ holdMs: 1000 });
  g2.setEveryone(true);
  g2.allow(host, 0);
  check('gate: off with the host typing leaves the host in place', g2.setEveryone(false) === false && g2.holder(10) === 1);
  check('gate: forget says when the one leaving held the keyboard', g2.forget(1) === true && g2.forget(1) === false);
}

// ------------------------------------------------------------------ the screen
{
  const s = createScreen(20, 4);
  await new Promise<void>((r) => s.write('\x1b[1;31mred\x1b[0m plain\r\n\x1b[48;5;21m blue \x1b[0m\r\n\x1b[38;2;10;20;30mrgb\x1b[0m', () => r()));
  const first = s.changes()!;
  const row0 = first.rows.find(([y]: [number]) => y === 0)![1];
  check('screen: bold red text is a run with a palette colour and the bold flag', row0[0][0] === 'red' && row0[0][1] === 1 && (row0[0][3] & 1) === 1 && row0[1][0] === ' plain' && row0[1][1] === null);
  const row1 = first.rows.find(([y]: [number]) => y === 1)![1];
  check('screen: a background colour is kept, even on spaces', row1[0][2] === 21 && row1[0][0] === ' blue ');
  const row2 = first.rows.find(([y]: [number]) => y === 2)![1];
  check('screen: a true colour comes as #rrggbb', row2[0][1] === '#0a141e');
  check('screen: lines with nothing on them are empty and plain spaces at the end are left out', first.rows.find(([y]: [number]) => y === 3)![1].length === 0 && row0.at(-1)![0] === ' plain');
  check('screen: nothing new, nothing sent', s.changes() === null);
  await new Promise<void>((r) => s.write('\x1b[3;1HX', () => r()));
  const next = s.changes()!;
  check('screen: only the line that changed is sent, with the cursor', next.rows.length === 1 && next.rows[0][0] === 2 && next.cur.y === 2 && next.cur.x === 1);
  await new Promise<void>((r) => s.write('\x1b[?25l', () => r()));
  check('screen: a program that hides the cursor is noticed, and showing it again too', s.changes()!.cur.visible === false);
  await new Promise<void>((r) => s.write('\x1b[?25h\x1b[?2004h\x1b[?1h', () => r()));
  const m = s.changes()!;
  check('screen: the cursor comes back, and bracketed paste and application arrows are reported', m.cur.visible === true && m.modes.paste === true && m.modes.appCursor === true);
  check('screen: full() is the whole screen as last sent (for someone who joins late)', s.full().rows.length === 4 && s.full().rows[0][0][0] === 'red');
  await new Promise<void>((r) => s.write('漢字ab', () => r()));
  check('screen: wide characters are drawn once (their second cell is not a space)', s.changes()!.rows.some(([, row]: [number, any[]]) => row.map((x) => x[0]).join('').includes('漢字ab')));
  s.dispose();
}

// ------------------------------------------------------------------ a real helper, a real program, real connections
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
const host = await startHost({ command: '/bin/cat', cols: 40, rows: 8, adminPort: 0, guestPort: 0, localOrigins: true, holdMs: 300, ngrokApi: 'http://127.0.0.1:1/', log: (m: string) => events.push(m) });
const ADMIN = `ws://127.0.0.1:${host.adminPort}/admin`;

check('helper: a guest cannot connect before the host has started sharing', await refused(`ws://127.0.0.1:${host.guestPort}/s/${T}`));
check('helper: a page on another site cannot be the host', await refused(ADMIN, { origin: 'https://evil.example' }));
check('helper: a page on meet.google.com can be the host (so can a program on this computer)', await (async () => {
  const c = new Conn(ADMIN, { origin: 'https://meet.google.com' });
  const ok = await c.opened;
  c.close();
  return ok;
})());
check('helper: a request that names another host (DNS rebinding) is refused', await refused(ADMIN, { headers: { Host: 'evil.example:80' } }));
check('helper: the host door has one path only', await refused(`ws://127.0.0.1:${host.adminPort}/other`));

const a = new Conn(ADMIN);
await a.opened;
check('host: is told it is the host, the size, that nothing is shared and nobody else may type', await until(() => a.state.status === 'live' && a.state.you?.role === 'admin' && a.state.cols === 40 && a.state.rows === 8 && !a.state.sharing && !a.state.everyone && a.state.url === null));
check('host: the helper says its version, the one this page expects', a.state.helper === HELPER_VERSION && !helperStale(a.state));
{
  const old = await startHost({ command: '/bin/cat', adminPort: 0, guestPort: 0, localOrigins: true, ngrokApi: 'http://127.0.0.1:1/', version: '0.0.1' });
  const c = new Conn(`ws://127.0.0.1:${old.adminPort}/admin`);
  await c.opened;
  check('version: a helper of another version says so, and the page can tell it is out of date', await until(() => c.state.status === 'live') && c.state.helper === '0.0.1' && helperStale(c.state));
  c.close();
  old.close();
}
a.send({ t: 'share', on: true });
check('host: starts sharing and gets a long secret link', await until(() => a.state.sharing && /^ws:\/\/127\.0\.0\.1:\d+\/s\/[A-Za-z0-9_-]{30,}$/.test(a.state.url ?? '')) && a.state.local === true);
const link = a.state.url!;

check('guest: a link with a wrong code is refused', await refused(link.slice(0, -3) + 'xyz'));
const ann = new Conn(link);
await ann.opened;
ann.send({ t: 'join', name: 'Ann' });
check('guest: joins, and is told it is a guest, with the size', await until(() => ann.state.status === 'live' && ann.state.you?.role === 'guest' && ann.state.cols === 40));
check('guest: the host and the others see who is here, by name', await until(() => a.state.people.some((p) => p.name === 'Ann' && p.role === 'guest') && ann.state.people.length === 2));
const impostor = new Conn(link);
await impostor.opened;
impostor.send({ t: 'join', name: 'host' });
const twin = new Conn(link);
await twin.opened;
twin.send({ t: 'join', name: 'Ann' });
check('guest: nobody can pass as the host, and two guests with one name are told apart', await until(() => ['Host', 'Ann', 'host (2)', 'Ann (2)'].every((n) => a.state.people.some((p) => p.name === n))), JSON.stringify(a.state.people.map((p) => p.name)));
impostor.close();
twin.close();
await until(() => a.state.people.length === 2);
check('guest: a guest cannot send the host-only messages (mode and share do nothing)', (() => {
  ann.send({ t: 'mode', everyone: true });
  ann.send({ t: 'share', on: false });
  return true;
})());
await sleep(200);
check('guest: ... they changed nothing', a.state.everyone === false && a.state.sharing === true && ann.state.everyone === false);

ann.send({ t: 'key', d: 'x' });
await sleep(300);
check('typing off: a guest key does not reach the program', !host.screen.text().join('\n').includes('x') && !a.text().includes('x'));
a.send({ t: 'key', d: 'hello' });
check('host: types, and the program shows it on the host and the guest screens', await until(() => a.text().includes('hello') && ann.text().includes('hello')));
check('host: a guest is told the host is typing', await until(() => typistName(ann.state) === 'Host'));

a.send({ t: 'mode', everyone: true });
check('typing on: everyone is told', await until(() => ann.state.everyone && a.state.everyone && mayType(ann.state)));
await sleep(400); // the host's turn at the keyboard ends
const bo = new Conn(link);
await bo.opened;
bo.send({ t: 'join', name: 'Bo' });
await until(() => bo.state.status === 'live');
ann.send({ t: 'key', d: 'AA' });
check('typing on: a guest can type', await until(() => ann.text().includes('AA')));
check('typing on: and is shown as the one typing', await until(() => typistName(bo.state) === 'Ann' && typistName(ann.state) === 'You'));
bo.send({ t: 'key', d: 'BB' });
await sleep(150);
check('typing on: a second guest is dropped while the first is typing (nothing mixes)', !host.screen.text().join('\n').includes('BB'));
await sleep(450);
bo.send({ t: 'key', d: 'BB' });
check('typing on: the second guest can type once the first has stopped', await until(() => bo.text().includes('BB')));
check('typing on: nobody is shown as typing after a pause', await until(() => ann.state.typing === null));
bo.send({ t: 'key', d: 'B2' });
await sleep(100);
a.send({ t: 'key', d: 'HH' });
check('typing on: the host types over a guest who holds the keyboard', await until(() => a.text().includes('HH') && typistName(bo.state) === 'Host'));

a.send({ t: 'mode', everyone: false });
check('typing off again: guests are told at once', await until(() => !ann.state.everyone && !bo.state.everyone && !mayType(ann.state)));
await sleep(350);
ann.send({ t: 'key', d: 'ZZ' });
await sleep(300);
check('typing off again: a guest key is dropped even from a modified page (the helper decides)', !host.screen.text().join('\n').includes('ZZ'));

// pastes
a.send({ t: 'mode', everyone: true });
await until(() => ann.state.everyone);
await sleep(350);
ann.send({ t: 'paste', d: 'pasted words' });
check('paste: a guest paste goes in whole', await until(() => ann.text().includes('pasted words')));
ann.send({ t: 'key', d: 'k'.repeat(2000) });
await sleep(150);
check('limits: a single message of 2000 characters from a guest is refused', !host.screen.text().join('\n').includes('kkkkkkkkkk'));

// a program that hides its cursor and asks for bracketed paste
const rawModes = await (async () => {
  const h2 = await startHost({ command: '/bin/sh', args: ['-c', 'printf "\\033[?2004h\\033[?25l"; cat'], cols: 30, rows: 5, adminPort: 0, guestPort: 0, localOrigins: true, ngrokApi: 'http://127.0.0.1:1/' });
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

// leaving, stopping
const lateJoin = new Conn(link);
await lateJoin.opened;
lateJoin.send({ t: 'join', name: 'Late' });
check('late joiner: sees the whole screen as it is now, not a blank one', await until(() => lateJoin.text().includes('hello') && lateJoin.text().includes('pasted words')));
lateJoin.close();

a.close();
check('host leaves: typing for everyone turns itself off and the guests are told', await until(() => !ann.state.everyone && !bo.state.everyone));
const a2 = new Conn(ADMIN);
await a2.opened;
check('host comes back: it is still shared with the same link, and the host is the host again', await until(() => a2.state.status === 'live' && a2.state.sharing && a2.state.url === link));
a2.send({ t: 'share', on: false });
check('stop sharing: guests are told why and disconnected', await until(() => ann.state.status === 'ended' && /stopped sharing/.test(ann.state.message) && bo.state.status === 'ended'));
check('stop sharing: the old link no longer opens', await refused(link));
a2.send({ t: 'share', on: true });
await until(() => a2.state.sharing);
check('share again: gives a new link, not the old one', a2.state.url !== null && a2.state.url !== link);
const a3 = new Conn(ADMIN);
await a3.opened;
check('a second host tab replaces the first', await until(() => a2.closed === 4000 && a3.state.status === 'live'));

host.close();
check('end: closing the helper ends every connection', await until(() => a3.closed !== null));
check('log: the host sees who joined and when typing changed', events.some((e) => /Ann joined/.test(e)) && events.some((e) => /Everyone can type/.test(e)) && events.some((e) => /Only you can type/.test(e)));

// the program ends by itself
{
  const h = await startHost({ command: '/bin/sh', args: ['-c', 'sleep 0.4'], cols: 20, rows: 4, adminPort: 0, guestPort: 0, localOrigins: true, ngrokApi: 'http://127.0.0.1:1/' });
  const c = new Conn(`ws://127.0.0.1:${h.adminPort}/admin`);
  await c.opened;
  check('program ends: the host page is told, with the reason', await until(() => c.state.status === 'ended' && /ended/.test(c.state.message), 6000));
}

check('a helper cannot start on a port that is taken', await (async () => {
  const h = await startHost({ command: '/bin/cat', adminPort: 0, guestPort: 0, localOrigins: true });
  try {
    await startHost({ command: '/bin/cat', adminPort: h.adminPort, guestPort: 0 });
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
  const [admin, guest] = [await freePort(), await freePort()];
  const c = spawn(process.execPath, [CLI, '--admin-port', String(admin), '--guest-port', String(guest), ...extra, '/bin/sh', '-c', `pwd > '${marker}'; sleep 30`], { cwd, env });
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
  check('command line: the start-up message says which folder is shared', plain.banner.includes(`Folder: ${dirA}`));
  const viaNpm = await startedIn(dirA, typed({ INIT_CWD: dirB }));
  check('command line: run through npm (which works from the package folder), it starts where npm was typed in', viaNpm.where === dirB, viaNpm.where);
  const chosen = await startedIn(dirA, typed({ INIT_CWD: dirA }), ['--cwd', dirB]);
  check('command line: --cwd names another folder, and wins', chosen.where === dirB, chosen.where);

  const missing = await runCli(['--cwd', pathJoin(base, 'nowhere')], base, typed());
  check('command line: a folder that does not exist is refused with its name, and nothing starts', missing.code === 2 && missing.out.includes('does not exist') && missing.out.includes('nowhere'), missing.out.trim().slice(0, 100));
  const helpPackaged = await runCli(['--help'], base, typed());
  const helpNpm = await runCli(['--help'], base, typed({ npm_lifecycle_event: 'terminal' }));
  check('command line: help names the command as it was typed (the packaged one, or through npm)', helpPackaged.code === 0 && /^ {2}inframe-terminal \[options\]/m.test(helpPackaged.out) && /^ {2}npm run terminal -- \[options\]/m.test(helpNpm.out));
  const bad = await runCli(['--nonsense'], base, typed());
  check('command line: an unknown option is refused and the help is shown', bad.code === 2 && bad.out.includes('Unknown option') && bad.out.includes('--cwd'));

  // Ctrl+C in the terminal where the helper runs is how a host ends everything (the Terminal tab says so)
  {
    const [admin, guest] = [await freePort(), await freePort()];
    const child = spawn(process.execPath, [CLI, '--admin-port', String(admin), '--guest-port', String(guest), '/bin/cat'], { cwd: base, env: typed() });
    const exited = new Promise<number | null>((res) => child.on('close', (code) => res(code)));
    let host: Conn | null = null;
    for (let tries = 0; tries < 60 && !host; tries++) {
      const c = new Conn(`ws://127.0.0.1:${admin}/admin`);
      if (await c.opened) host = c;
      else await sleep(100);
    }
    if (!host) throw new Error('the helper did not start for the Ctrl+C check');
    host.send({ t: 'share', on: true });
    await until(() => host!.state.sharing && host!.state.url !== null);
    const ann = new Conn(host.state.url!);
    await ann.opened;
    ann.send({ t: 'join', name: 'Ann' });
    await until(() => ann.state.status === 'live');
    child.kill('SIGINT'); // what Ctrl+C sends to a program running in a terminal window
    const code = await Promise.race([exited, sleep(6000).then(() => 'still running')]);
    check('Ctrl+C: in the helper\'s own terminal it ends the helper cleanly', code === 0, String(code));
    const said = (c: Conn) => c.msgs.some((m) => m.t === 'end' && /closed the session/.test(m.reason));
    // the "end" message comes first and the socket's close a moment later, so wait for both (reading the close at once was a flake)
    const cut = (c: Conn) => said(c) && c.closed !== null;
    check('Ctrl+C: the guest and the host\'s tab are both told the session was closed, then cut off', await until(() => cut(ann) && cut(host!)));
    check('Ctrl+C: afterwards neither door is open, and the old link is dead', (await refused(`ws://127.0.0.1:${admin}/admin`)) && (await refused(host.state.url!)));
  }
  rmSync(base, { recursive: true, force: true });
}

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll terminal checks passed');
process.exit(0);
