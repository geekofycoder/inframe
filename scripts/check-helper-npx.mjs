// Runs the helper the way a host does: one `npx <address of the package>` in an empty folder, with an npm cache that has never seen it.
// The package is built here and served from a throwaway web server on this computer (the real site serves the same file), so what is
// proved is the whole route: npx fetching it from a web address, npm fetching the pseudo-terminal library with the right prebuilt
// binary for this computer, the program starting in the folder the command was typed in, and a host and a guest being served.
// It needs the network (for the pseudo-terminal library), which is why it is not part of `npm test`. Run it with:
//   npm run test:helper
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { HELPER_VERSION, helperFile } from '../src/meet/term-protocol.ts';
import { applyMessage, helperStale, newState } from '../src/meet/term-client.ts';
import { buildHelper } from './build-helper.mjs';

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(100);
  }
  return fn();
}
const freePort = () =>
  new Promise((res) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => res(port));
    });
  });
function connect(url) {
  const state = newState();
  const ws = new WebSocket(url);
  ws.on('error', () => {});
  ws.on('message', (raw) => applyMessage(state, JSON.parse(raw.toString())));
  const text = () => state.lines.map((row) => row.map((r) => r[0]).join('')).join('\n');
  return { ws, state, text, opened: new Promise((res) => (ws.on('open', () => res(true)), ws.on('close', () => res(false)))) };
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'inframe-npx-')));
let server = null;
let child = null;
try {
  const tgz = await buildHelper(join(tmp, 'site'));
  const [web, admin, guest] = [await freePort(), await freePort(), await freePort()];
  server = http.createServer((req, res) => {
    if (req.url === `/${helperFile()}`) {
      res.writeHead(200, { 'content-type': 'application/gzip' });
      res.end(readFileSync(tgz));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((res) => server.listen(web, '127.0.0.1', res));

  const where = join(tmp, 'myproject');
  mkdirSync(where);
  const env = { ...process.env, npm_config_cache: join(tmp, 'npm-cache'), npm_config_update_notifier: 'false' };
  delete env.INIT_CWD;
  delete env.npm_lifecycle_event;
  const started = Date.now();
  child = spawn('npx', ['--yes', `http://127.0.0.1:${web}/${helperFile()}`, '--admin-port', String(admin), '--guest-port', String(guest), '/bin/sh', '-c', 'echo shared-ok; basename "$PWD"; sleep 120'], { cwd: where, env, detached: true });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));

  let host = null;
  const end = Date.now() + 150_000; // a cold cache has to fetch the pseudo-terminal library
  while (Date.now() < end && !host) {
    const c = connect(`ws://127.0.0.1:${admin}/admin`);
    if (await c.opened) host = c;
    else await sleep(500);
  }
  check('npx: one command from an empty folder fetches the package and the helper starts', host !== null, host ? `${((Date.now() - started) / 1000).toFixed(1)} s from a cold cache` : output.trim().slice(0, 300));
  if (host) {
    check('npx: the host is told its version, the one the page expects', (await until(() => host.state.status === 'live', 8000)) && host.state.helper === HELPER_VERSION && !helperStale(host.state));
    check('npx: the program runs in the folder the command was typed in', await until(() => host.text().includes('shared-ok') && host.text().includes('myproject'), 8000), JSON.stringify(host.text().split('\n').filter((l) => l.trim())));
    host.ws.send(JSON.stringify({ t: 'share', on: true }));
    check('npx: sharing gives a secret link', await until(() => host.state.sharing && /\/s\/[A-Za-z0-9_-]{30,}$/.test(host.state.url ?? ''), 8000));
    const ann = connect((host.state.url ?? '').replace(/^ws:\/\/127\.0\.0\.1:\d+/, `ws://127.0.0.1:${guest}`));
    await ann.opened;
    ann.ws.send(JSON.stringify({ t: 'join', name: 'Ann' }));
    check('npx: a guest joins by the link and sees the same screen', await until(() => ann.state.status === 'live' && ann.state.you?.role === 'guest' && ann.text().includes('shared-ok'), 8000));
    ann.ws.close();
    host.ws.close();
  }
} finally {
  if (child?.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM'); // npx and the helper under it
    } catch {
      // already gone
    }
    await sleep(500);
  }
  server?.close();
  rmSync(tmp, { recursive: true, force: true });
}

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll helper npx checks passed');
process.exit(0);
