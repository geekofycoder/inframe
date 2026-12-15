// Offline check of the helper package the site serves (scripts/build-helper.mjs): build it, unpack it as npm would, and run it with
// nothing beside it but the pseudo-terminal library (the one thing npm fetches for a host). It must then start, run a program in the
// folder it was started from, and serve a host and a guest over its two doors, which proves it carries everything else inside it.
// HELPER_NODE=/path/to/node runs the helper under another Node than the one running this file (to try the Node range the package names).
// scripts/check-helper-npx.mjs does the same through npx, from a web address and with a cold npm cache (it needs the network).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { HELPER_VERSION, helperFile } from '../src/meet/term-protocol.ts';
import type { ServerMessage } from '../src/meet/term-protocol.ts';
import { applyMessage, helperStale, newState } from '../src/meet/term-client.ts';
import type { TermState } from '../src/meet/term-client.ts';
import { buildHelper, NODE_RANGE } from './build-helper.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(25);
  }
  return fn();
}
const freePort = (): Promise<number> =>
  new Promise((res) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => res(port));
    });
  });

class Conn {
  ws: WebSocket;
  state: TermState = newState();
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('error', () => {});
    this.ws.on('message', (raw) => applyMessage(this.state, JSON.parse(raw.toString()) as ServerMessage));
  }
  send(m: unknown): void {
    this.ws.send(JSON.stringify(m));
  }
  text(): string {
    return this.state.lines.map((row) => row.map((r) => r[0]).join('')).join('\n');
  }
}
/** Connects, trying again while the helper is still starting. */
async function connect(url: string): Promise<Conn | null> {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const c = new Conn(url);
    const opened = await new Promise<boolean>((res) => {
      c.ws.on('open', () => res(true));
      c.ws.on('close', () => res(false));
    });
    if (opened) return c;
    await sleep(150);
  }
  return null;
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'inframe-pkg-')));
let helper: ReturnType<typeof spawn> | null = null;
try {
  // ---- the package
  const tgz = await buildHelper(join(tmp, 'out'));
  check('package: built under the name the site and the tab use', tgz.endsWith(`/${helperFile()}`) && existsSync(tgz));
  const unpack = join(tmp, 'unpacked');
  mkdirSync(unpack);
  execFileSync('tar', ['-xzf', tgz, '-C', unpack]);
  const pkgDir = join(unpack, 'package');
  const files = readdirSync(pkgDir, { recursive: true }).map(String).filter((f) => statSync(join(pkgDir, f)).isFile()).sort();
  check('package: three files (the manifest, the readme, the one bundled program)', files.join(',') === 'README.md,bin/inframe-terminal.mjs,package.json', files.join(','));
  const size = readFileSync(tgz).length;
  check('package: small (a host downloads it every time the command is new to them)', size < 250_000, `${Math.round(size / 1000)} KB`);

  const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as Record<string, unknown>;
  const rootManifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> };
  check('package: version is the helper version the page expects, and the command is inframe-terminal', manifest.version === HELPER_VERSION && JSON.stringify(manifest.bin) === '{"inframe-terminal":"bin/inframe-terminal.mjs"}');
  check('package: its only dependency is the pseudo-terminal library, at the version tested here', JSON.stringify(manifest.dependencies) === JSON.stringify({ '@lydell/node-pty': rootManifest.devDependencies['@lydell/node-pty'] }));
  check('package: says which Node it is for', (manifest.engines as { node: string }).node === NODE_RANGE);

  const code = readFileSync(join(pkgDir, 'bin', 'inframe-terminal.mjs'), 'utf8');
  check('package: the program starts with a shebang, so the command runs as a program', code.startsWith('#!/usr/bin/env node\n'));
  const wanted = new Set([...code.matchAll(/(?:\bfrom\s*|\brequire\()\s*["']([^"']+)["']/g)].map((m) => m[1]));
  const builtins = new Set(['buffer', 'crypto', 'events', 'http', 'https', 'net', 'querystring', 'stream', 'tls', 'url', 'util', 'zlib']);
  const optional = new Set(['bufferutil', 'utf-8-validate']); // the websocket library tries these speed-ups and goes without
  const outside = [...wanted].filter((m) => !m.startsWith('node:') && !builtins.has(m) && !optional.has(m) && m !== '@lydell/node-pty');
  check('package: nothing is imported but Node itself and the pseudo-terminal library', outside.length === 0, outside.join(', '));

  // ---- run it with only the pseudo-terminal library beside it
  mkdirSync(join(pkgDir, 'node_modules'));
  symlinkSync(join(ROOT, 'node_modules', '@lydell'), join(pkgDir, 'node_modules', '@lydell'));
  const where = join(tmp, 'myproject');
  mkdirSync(where);
  const [admin, guest] = [await freePort(), await freePort()];
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.INIT_CWD;
  delete env.npm_lifecycle_event;
  const NODE = process.env.HELPER_NODE || process.execPath;
  helper = spawn(NODE, [join(pkgDir, 'bin', 'inframe-terminal.mjs'), '--admin-port', String(admin), '--guest-port', String(guest), '/bin/sh', '-c', 'echo shared-ok; basename "$PWD"; sleep 60'], { cwd: where, env });
  let output = '';
  helper.stdout?.on('data', (d) => (output += d));
  helper.stderr?.on('data', (d) => (output += d));

  const host = await connect(`ws://127.0.0.1:${admin}/admin`);
  check(`run: the bundled helper starts under Node ${execFileSync(NODE, ['-p', 'process.versions.node']).toString().trim()} and its host door opens`, host !== null, output.trim().slice(0, 200));
  if (host) {
    check('run: the host is told its version, which is the one the page expects', await until(() => host.state.status === 'live') && host.state.helper === HELPER_VERSION && !helperStale(host.state));
    check('run: the program runs in a real terminal, in the folder the command was started from', await until(() => host.text().includes('shared-ok') && host.text().includes('myproject')), JSON.stringify(host.text().split('\n').filter((l) => l.trim())));
    host.send({ t: 'share', on: true });
    check('run: sharing gives a secret link', await until(() => host.state.sharing && /\/s\/[A-Za-z0-9_-]{30,}$/.test(host.state.url ?? '')));
    const link = host.state.url ?? '';
    const ann = await connect(link.replace(/^ws:\/\/127\.0\.0\.1:\d+/, `ws://127.0.0.1:${guest}`));
    if (ann) ann.send({ t: 'join', name: 'Ann' });
    check('run: a guest joins by that link, sees the same screen, and is not allowed to type yet', ann !== null && (await until(() => ann.state.status === 'live' && ann.state.you?.role === 'guest' && ann.text().includes('shared-ok'))) && ann.state.everyone === false);
    ann?.ws.close();
    host.ws.close();
  }
} finally {
  helper?.kill('SIGTERM');
  if (helper) await new Promise((res) => (helper!.exitCode !== null ? res(null) : helper!.on('close', res)));
  rmSync(tmp, { recursive: true, force: true });
}

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll helper package checks passed');
process.exit(0);
