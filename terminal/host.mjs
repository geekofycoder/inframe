// The InFrame terminal helper: run it on the computer whose terminal you want to share.
//
// Most people start it with one command from the folder they want to share (the Terminal tab shows it, with a Copy button):
//
//   npx <the address the tab shows>            # a shell, starting in the folder you ran it from
//   npx <the address the tab shows> claude     # or any program: claude, codex, pi ...
//
// Inside this repository `npm run terminal` (or `npm run terminal -- claude`) does the same. terminal/cli.mjs starts it from the
// command line, and scripts/build-helper.mjs bundles it into the small package the site serves.
//
// It runs the program in one real terminal and keeps its screen. Two doors lead to it:
//   - the HOST door (127.0.0.1:7682, this computer only, and only from a page on meet.google.com): the host's InFrame tab. It
//     types, turns "everyone can type" on and off, and starts and stops sharing.
//   - the GUEST door (127.0.0.1:7681): opens only while the host is sharing, and only for the secret link the host's tab shows.
//     Guests see the screen live. They type only while the host allows it, one at a time.
// To let people on other computers in, put a tunnel in front of the guest door only (ngrok http 7681); never the host door.
//
// Everyone who can type runs commands as you. Use a throwaway folder or container, and keep secrets out of its environment.
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { statSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { spawn } from '@lydell/node-pty';
import { cleanName, HELPER_VERSION, isLoopback } from '../src/meet/term-protocol.ts';
import { createGate, HOLD_MS } from './gate.mjs';
import { createScreen } from './screen.mjs';

const newToken = () => randomBytes(24).toString('base64url');

/** The program to share when none is named: the user's own shell; where there is none (Windows) PowerShell, else bash. */
export function defaultShell(env = process.env, platform = process.platform) {
  if (env.SHELL) return env.SHELL;
  return platform === 'win32' ? 'powershell.exe' : '/bin/bash';
}

/** The folder the helper was run from. `npm run` works from the package's own folder and says where it was typed in INIT_CWD. */
export const invokedFrom = (env = process.env, cwd = process.cwd()) => env.INIT_CWD || cwd;

export async function startHost(options = {}) {
  const o = {
    command: defaultShell(),
    args: [],
    cols: 64,
    rows: 24,
    adminPort: 7682,
    guestPort: 7681,
    lan: false,
    publicUrl: null,
    origins: [],
    localOrigins: false,
    cwd: process.cwd(),
    env: process.env,
    holdMs: HOLD_MS,
    maxGuests: 12,
    ngrokApi: 'http://127.0.0.1:4040/api/tunnels',
    version: HELPER_VERSION, // what the helper says it is (the checks set another, to see how the tab reacts)
    log: () => {},
    onExit: () => {},
    ...options,
  };
  const allowedOrigins = new Set(['https://meet.google.com', ...o.origins]);
  const originOk = (origin) => {
    if (!origin) return true; // not a browser: a program on this computer
    if (allowedOrigins.has(origin)) return true;
    if (!o.localOrigins) return false;
    try {
      return isLoopback(new URL(origin).hostname);
    } catch {
      return false;
    }
  };

  const gate = createGate({ holdMs: o.holdMs });
  const screen = createScreen(o.cols, o.rows);
  screen.changes(); // the first look: every line is "new", and nobody is here to tell yet
  const pty = spawn(o.command, o.args, {
    name: 'xterm-256color',
    cols: o.cols,
    rows: o.rows,
    cwd: o.cwd,
    env: { ...o.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });

  let nextId = 1;
  const clients = new Set();
  let admin = null;
  let sharing = false;
  let token = null;
  let publicBase = o.publicUrl ? o.publicUrl.replace(/\/$/, '') : null;
  let ended = false;
  let adminPort = 0;
  let guestPort = 0;

  // ---- sending
  const send = (c, msg) => {
    if (c.ws.readyState !== 1) return;
    if (c.ws.bufferedAmount > 2_000_000) {
      c.ws.terminate(); // cannot keep up: let it reconnect and get the whole screen again
      return;
    }
    c.ws.send(JSON.stringify(msg));
  };
  const broadcast = (msg, only) => {
    for (const c of clients) if (!only || only(c)) send(c, msg);
  };
  const people = () => [...clients].map((c) => c.person);
  const sendPeople = () => broadcast({ t: 'people', people: people() });
  const base = () => publicBase ?? `ws://127.0.0.1:${guestPort}`;
  const shareInfo = () => ({ sharing, url: sharing ? `${base()}/s/${token}` : null, local: !publicBase });
  const announceShare = () => admin && send(admin, { t: 'share', ...shareInfo() });

  // someone ran a tunnel in front of the guest door (ngrok): use its address in the link
  async function findTunnel() {
    if (o.publicUrl) return;
    try {
      const r = await fetch(o.ngrokApi, { signal: AbortSignal.timeout(700) });
      const j = await r.json();
      const t = (j.tunnels ?? []).find((x) => String(x.config?.addr ?? '').endsWith(`:${guestPort}`) || String(x.config?.addr ?? '') === String(guestPort));
      publicBase = t?.public_url ? String(t.public_url).replace(/^http/, 'ws').replace(/\/$/, '') : null;
    } catch {
      publicBase = null;
    }
  }

  // ---- the screen, sent to everyone a moment after it changes (a redraw the program wants whole is waited for)
  let flushTimer = null;
  let syncSince = 0;
  const schedule = () => {
    if (!flushTimer && !ended) flushTimer = setTimeout(flush, 30);
  };
  function flush() {
    flushTimer = null;
    if (screen.synchronized()) {
      syncSince ||= Date.now();
      if (Date.now() - syncSince < 300) return schedule();
    }
    syncSince = 0;
    const changes = screen.changes();
    if (changes) broadcast({ t: 'rows', ...changes });
  }
  pty.onData((d) => screen.write(d, schedule));

  // ---- who is typing
  let typingTimer = null;
  const armTyping = () => {
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      if (gate.expire()) broadcast({ t: 'typing', id: null });
    }, o.holdMs + 30);
  };
  function setEveryone(on) {
    const lost = gate.setEveryone(on);
    broadcast({ t: 'mode', everyone: gate.everyone });
    if (lost) broadcast({ t: 'typing', id: gate.holder() });
    o.log(gate.everyone ? 'Everyone can type now.' : 'Only you can type now.');
  }
  async function setSharing(on) {
    if (on) {
      if (!sharing) {
        sharing = true;
        token = newToken();
        o.log('Sharing started.');
      }
      await findTunnel();
    } else if (sharing) {
      sharing = false;
      token = null;
      for (const c of [...clients]) {
        if (c.person.role === 'guest') {
          send(c, { t: 'end', reason: 'The host stopped sharing.' });
          c.ws.close(4001, 'stopped');
        }
      }
      setEveryone(false);
      o.log('Sharing stopped. The old link no longer works.');
    }
    announceShare();
  }

  // ---- a page connects
  function attach(ws, role) {
    const person = { id: nextId++, name: role === 'admin' ? 'Host' : 'Guest', role };
    const c = { ws, person, alive: true, named: false, lastJoin: 0, windowStart: Date.now(), bytes: 0 };
    if (role === 'admin' && admin) admin.ws.close(4000, 'replaced'); // a reload of the host's tab replaces the old one
    clients.add(c);
    if (role === 'admin') admin = c;
    ws.on('error', () => {});
    ws.on('pong', () => (c.alive = true));
    ws.on('message', (raw) => onMessage(c, raw));
    ws.on('close', () => onClose(c));
    const go = async () => {
      if (role === 'admin') await findTunnel();
      if (ws.readyState !== 1) return;
      send(c, { t: 'hi', v: o.version, you: person, cols: o.cols, rows: o.rows, everyone: gate.everyone, ...(role === 'admin' ? shareInfo() : { sharing: true, url: null, local: false }), people: people(), typing: gate.holder() });
      send(c, { t: 'screen', ...screen.full() });
      sendPeople();
    };
    go();
    if (role === 'admin') o.log('Your InFrame tab is connected.');
  }
  // names tell people apart (the typing line, the list), so no two are the same and nobody can be "Host"
  function uniqueName(c, name) {
    const taken = (n) => n.toLowerCase() === 'host' || [...clients].some((x) => x !== c && x.person.name.toLowerCase() === n.toLowerCase());
    let n = name;
    for (let i = 2; taken(n); i++) n = `${name} (${i})`;
    return n;
  }
  function onClose(c) {
    clients.delete(c);
    if (gate.forget(c.person.id)) broadcast({ t: 'typing', id: null });
    if (c === admin) {
      admin = null;
      if (gate.everyone) setEveryone(false); // nobody is here to watch over it
      o.log('Your InFrame tab disconnected.');
    } else if (c.named) {
      o.log(`${c.person.name} left.`);
    }
    sendPeople();
  }

  function onMessage(c, raw) {
    if (raw.length > 300_000) return;
    let m;
    try {
      m = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!m || typeof m.t !== 'string') return;
    const isAdmin = c.person.role === 'admin';
    if (m.t === 'join') {
      if (!isAdmin && Date.now() - c.lastJoin > 1000) {
        c.lastJoin = Date.now();
        c.person.name = uniqueName(c, cleanName(m.name));
        if (!c.named) o.log(`${c.person.name} joined.`);
        c.named = true;
        sendPeople();
      }
    } else if (m.t === 'key' || m.t === 'paste') {
      typed(c, m);
    } else if (m.t === 'mode') {
      if (isAdmin && typeof m.everyone === 'boolean') setEveryone(m.everyone);
    } else if (m.t === 'share') {
      if (isAdmin && typeof m.on === 'boolean') setSharing(m.on);
    }
  }

  function typed(c, m) {
    if (typeof m.d !== 'string' || !m.d) return;
    const guest = c.person.role !== 'admin';
    if (m.d.length > (guest ? (m.t === 'paste' ? 20_000 : 1024) : m.t === 'paste' ? 200_000 : 8192)) return;
    if (guest) {
      const now = Date.now();
      if (now - c.windowStart > 1000) {
        c.windowStart = now;
        c.bytes = 0;
      }
      c.bytes += m.d.length;
      if (c.bytes > 30_000) return; // more than anyone types
    }
    const r = gate.allow(c.person);
    if (!r.ok) return;
    if (r.changed) broadcast({ t: 'typing', id: r.holder });
    armTyping();
    let d = m.d;
    if (m.t === 'paste') {
      d = d.replace(/\x1b\[20[01]~/g, ''); // a paste cannot end its own wrapper early
      if (screen.term.modes.bracketedPasteMode) d = `\x1b[200~${d}\x1b[201~`;
    }
    pty.write(d);
  }

  // ---- the two doors
  const tokenOk = (pathname) => {
    const m = /^\/s\/([A-Za-z0-9_-]+)$/.exec(pathname);
    if (!m || !token) return false;
    const a = Buffer.from(m[1]);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const hostOk = (host, port) => {
    const m = /^(localhost|127\.0\.0\.1|\[::1\]):(\d+)$/.exec(host ?? '');
    return Boolean(m) && Number(m[2]) === port;
  };
  function door(kind, address, port) {
    const server = http.createServer((req, res) => {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('InFrame terminal helper');
    });
    const wss = new WebSocketServer({ noServer: true, maxPayload: 400_000 });
    server.on('upgrade', (req, socket, head) => {
      const refuse = (line) => {
        socket.end(`HTTP/1.1 ${line}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      };
      const path = (req.url ?? '').split('?')[0];
      if (kind === 'admin') {
        if (!hostOk(req.headers.host, adminPort) || !originOk(req.headers.origin)) return refuse('403 Forbidden');
        if (path !== '/admin') return refuse('404 Not Found');
      } else {
        if (!sharing || !tokenOk(path)) return refuse('404 Not Found');
        if ([...clients].filter((c) => c.person.role === 'guest').length >= o.maxGuests) return refuse('503 Full');
      }
      wss.handleUpgrade(req, socket, head, (ws) => attach(ws, kind === 'admin' ? 'admin' : 'guest'));
    });
    server.on('error', () => {});
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, address, () => resolve({ server, wss, port: server.address().port }));
    });
  }
  let doors;
  try {
    doors = [await door('admin', '127.0.0.1', o.adminPort)];
    adminPort = doors[0].port;
    doors.push(await door('guest', o.lan ? '0.0.0.0' : '127.0.0.1', o.guestPort));
    guestPort = doors[1].port;
  } catch (err) {
    pty.kill();
    for (const d of doors ?? []) d.server.close();
    screen.dispose();
    throw err;
  }

  const keepAlive = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) c.ws.terminate();
      else {
        c.alive = false;
        c.ws.ping();
      }
    }
  }, 25_000);

  function finish(reason) {
    if (ended) return;
    ended = true;
    clearInterval(keepAlive);
    clearTimeout(flushTimer);
    clearTimeout(typingTimer);
    for (const c of [...clients]) {
      send(c, { t: 'end', reason });
      c.ws.close(1001, 'ended');
    }
    for (const d of doors) {
      d.wss.close();
      d.server.close();
      d.server.closeAllConnections?.();
    }
    screen.dispose();
  }
  pty.onExit(({ exitCode }) => {
    finish(`The program ended (exit ${exitCode}).`);
    o.onExit(exitCode);
  });

  return {
    adminPort,
    guestPort,
    screen,
    gate,
    get sharing() {
      return sharing;
    },
    /** Ends everything: the program, both doors, every connection. */
    close() {
      if (ended) return;
      try {
        pty.kill();
      } catch {
        // already gone
      }
      finish('The host closed the session.');
    },
  };
}

// ------------------------------------------------------------------ run from the command line
function parseArgs(argv) {
  const opts = { args: [], origins: [] };
  const rest = [...argv];
  while (rest.length) {
    const a = rest.shift();
    const value = () => {
      const v = rest.shift();
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--cols') opts.cols = Number(value());
    else if (a === '--rows') opts.rows = Number(value());
    else if (a === '--admin-port') opts.adminPort = Number(value());
    else if (a === '--guest-port') opts.guestPort = Number(value());
    else if (a === '--public') opts.publicUrl = value();
    else if (a === '--cwd') opts.cwd = value();
    else if (a === '--allow-origin') opts.origins.push(value());
    else if (a === '--lan') opts.lan = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--') {
      [opts.command, ...opts.args] = rest.splice(0);
    } else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else {
      opts.command = a;
      opts.args = rest.splice(0);
    }
  }
  return opts;
}

/** How the person typed it: through npm inside this repository, or as the packaged command. */
const usage = () => (process.env.npm_lifecycle_event === 'terminal' ? 'npm run terminal --' : 'inframe-terminal');

const help = () => `InFrame terminal helper

  ${usage()} [options] [program [arguments]]

  program         what to run and share; a shell when left out (for example: claude, codex)
  --cols N        width of the shared terminal in characters (64)
  --rows N        height in lines (24)
  --guest-port N  where guests connect (7681)
  --admin-port N  where your own InFrame tab connects (7682)
  --public URL    the address people outside this computer use (otherwise a running ngrok is found by itself)
  --lan           let other computers on your network reach the guest port (Meet needs a secure link: use a tunnel instead)
  --allow-origin  another page address allowed to be the host's tab (repeatable)
  --cwd DIR       the folder the program starts in (the folder you ran this from, when left out)`;

export async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message + '\n\n' + help());
    process.exit(2);
  }
  if (opts.help) return console.log(help());
  opts.cwd = opts.cwd ?? invokedFrom();
  try {
    if (!statSync(opts.cwd).isDirectory()) throw new Error('not a folder');
  } catch {
    console.error(`That folder does not exist: ${opts.cwd}`);
    process.exit(2);
  }
  const stamp = () => new Date().toLocaleTimeString([], { hour12: false });
  let host;
  try {
    host = await startHost({ ...opts, log: (m) => console.log(`  ${stamp()}  ${m}`), onExit: (code) => process.exit(code ? 1 : 0) });
  } catch (err) {
    console.error(`Could not start: ${err.code === 'EADDRINUSE' ? `a port is already in use (is the helper already running?). ${err.message}` : err.message}`);
    process.exit(1);
  }
  console.log(`InFrame terminal helper is running ${[opts.command ?? defaultShell(), ...(opts.args ?? [])].join(' ')}`);
  console.log(`Folder: ${opts.cwd}\n`);
  console.log('  1. In Google Meet, open InFrame, then Terminal, then "Share your terminal".');
  console.log(`  2. To let people on other computers join, run this in another terminal first:  ngrok http ${host.guestPort}`);
  console.log('  3. Press Ctrl+C here to end everything.\n');
  console.log('  Everyone who can type runs commands as you. Keep secrets out of this folder and its environment.\n');
  const stop = () => {
    host.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
