// The InFrame terminal helper: run it on the computer whose terminal you want to put in your video.
//
// Most people start it with one command from the folder they want to show (the Terminal tab shows it, with a Copy button):
//
//   npx <the address the tab shows>            # a shell, starting in the folder you ran it from
//   npx <the address the tab shows> claude     # or any program: claude, codex, pi ...
//
// Inside this repository `npm run terminal` (or `npm run terminal -- claude`) does the same. terminal/cli.mjs starts it from the
// command line, and scripts/build-helper.mjs bundles it into the small package the site serves.
//
// It runs the program in one real terminal and keeps its screen. One door leads to it: 127.0.0.1:7682, this computer only, and only
// from a page on meet.google.com (your InFrame tab). The tab draws the screen on a card in your video, and sends your keys back.
// You type in the tab; this window only prints messages, and Ctrl+C in it ends everything. Nothing here is reachable from another
// computer, so there is no link to share and no tunnel to set up.
//
// Whatever the program shows goes into your video once you press Show in my video: keep secrets out of its folder and environment.
import http from 'node:http';
import { statSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { spawn } from '@lydell/node-pty';
import { DEFAULT_COLS, DEFAULT_ROWS, HELPER_VERSION, isLoopback } from '../src/meet/term-protocol.ts';
import { createScreen } from './screen.mjs';

/** The program to show when none is named: the user's own shell; where there is none (Windows) PowerShell, else bash. */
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
    cols: DEFAULT_COLS,
    rows: DEFAULT_ROWS,
    adminPort: 7682,
    origins: [],
    localOrigins: false,
    cwd: process.cwd(),
    env: process.env,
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

  const screen = createScreen(o.cols, o.rows);
  screen.changes(); // the first look: every line is "new", and no tab is here to tell yet
  const pty = spawn(o.command, o.args, {
    name: 'xterm-256color',
    cols: o.cols,
    rows: o.rows,
    cwd: o.cwd,
    env: { ...o.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });

  let tab = null; // the one connected InFrame tab
  let ended = false;
  let adminPort = 0;

  // ---- sending
  const send = (ws, msg) => {
    if (!ws || ws.readyState !== 1) return;
    if (ws.bufferedAmount > 2_000_000) {
      ws.terminate(); // cannot keep up: let it reconnect and get the whole screen again
      return;
    }
    ws.send(JSON.stringify(msg));
  };

  // ---- the screen, sent a moment after it changes (a redraw the program wants whole is waited for)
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
    if (changes) send(tab, { t: 'rows', ...changes });
  }
  pty.onData((d) => screen.write(d, schedule));

  // ---- the tab connects
  function attach(ws) {
    if (tab) tab.close(4000, 'replaced'); // a reload of the tab replaces the old one
    tab = ws;
    ws.alive = true;
    ws.on('error', () => {});
    ws.on('pong', () => (ws.alive = true));
    ws.on('message', (raw) => onMessage(raw));
    ws.on('close', () => {
      if (tab !== ws) return;
      tab = null;
      o.log('Your InFrame tab disconnected.');
    });
    send(ws, { t: 'hi', v: o.version, cols: o.cols, rows: o.rows });
    send(ws, { t: 'screen', ...screen.full() });
    o.log('Your InFrame tab is connected.');
  }

  function onMessage(raw) {
    if (raw.length > 300_000) return;
    let m;
    try {
      m = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!m || (m.t !== 'key' && m.t !== 'paste') || typeof m.d !== 'string' || !m.d) return;
    if (m.d.length > (m.t === 'paste' ? 200_000 : 8192)) return;
    let d = m.d;
    if (m.t === 'paste') {
      d = d.replace(/\x1b\[20[01]~/g, ''); // a paste cannot end its own wrapper early
      if (screen.term.modes.bracketedPasteMode) d = `\x1b[200~${d}\x1b[201~`;
    }
    pty.write(d);
  }

  // ---- the door
  const hostOk = (host, port) => {
    const m = /^(localhost|127\.0\.0\.1|\[::1\]):(\d+)$/.exec(host ?? '');
    return Boolean(m) && Number(m[2]) === port;
  };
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
    if (!hostOk(req.headers.host, adminPort) || !originOk(req.headers.origin)) return refuse('403 Forbidden');
    if (path !== '/admin') return refuse('404 Not Found');
    wss.handleUpgrade(req, socket, head, (ws) => attach(ws));
  });
  server.on('error', () => {});
  try {
    adminPort = await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(o.adminPort, '127.0.0.1', () => resolve(server.address().port));
    });
  } catch (err) {
    pty.kill();
    screen.dispose();
    throw err;
  }

  const keepAlive = setInterval(() => {
    if (!tab) return;
    if (!tab.alive) tab.terminate();
    else {
      tab.alive = false;
      tab.ping();
    }
  }, 25_000);

  function finish(reason) {
    if (ended) return;
    ended = true;
    clearInterval(keepAlive);
    clearTimeout(flushTimer);
    if (tab) {
      send(tab, { t: 'end', reason });
      tab.close(1001, 'ended');
    }
    wss.close();
    server.close();
    server.closeAllConnections?.();
    screen.dispose();
  }
  pty.onExit(({ exitCode }) => {
    finish(`The program ended (exit ${exitCode}).`);
    o.onExit(exitCode);
  });

  return {
    adminPort,
    screen,
    /** True while an InFrame tab is connected. */
    get connected() {
      return tab !== null;
    },
    /** Ends everything: the program, the door, the connection. */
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
    else if (a === '--cwd') opts.cwd = value();
    else if (a === '--allow-origin') opts.origins.push(value());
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

  program         what to run and show; a shell when left out (for example: claude, codex)
  --cols N        width of the terminal in characters (${DEFAULT_COLS})
  --rows N        height in lines (${DEFAULT_ROWS})
  --admin-port N  where your own InFrame tab connects (7682)
  --allow-origin  another page address allowed to be your InFrame tab (repeatable)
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
  console.log('  1. In Google Meet, open InFrame, then Terminal, then "Show in my video".');
  console.log('  2. Type in the Terminal tab. This window only shows messages, and what you type here goes nowhere.');
  console.log('  3. Press Ctrl+C here to end everything.\n');
  console.log('  Everything the program shows goes into your video once you press Show. Keep secrets out of this folder and its environment.\n');
  const stop = () => {
    host.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
