// Offline checks for the phone remote: what the phone may send (and what is refused), what its fingers mean, the little web server that
// runs over the cable (here on a real TCP port, with a real WebSocket client and real HTTP requests), the page it serves, the dot a finger
// puts in the video, and what the tab does with all of it (with fakes for the deck and the cable). The real cable, the real phone and the
// real page in a touch browser are the browser suite's and a real phone's.
import net from 'node:net';
import { Readable, Writable } from 'node:stream';
import vm from 'node:vm';
import { Laser, HOLD_MS } from '../src/meet/laser.ts';
import type { GestureAction } from '../src/meet/remote-gestures.ts';
import { Gestures } from '../src/meet/remote-gestures.ts';
import { remotePage } from '../src/meet/remote-page.ts';
import { MAX_FROM_PHONE, parseFromPhone } from '../src/meet/remote-protocol.ts';
import type { RemoteView } from '../src/meet/remote-protocol.ts';
import { frame, RemoteServer } from '../src/meet/remote-server.ts';
import { PhoneRemote } from '../src/meet/remote.ts';
import type { RemoteLink, RemoteTarget } from '../src/meet/remote.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};
const near = (a: number, b: number, e = 0.01): boolean => Math.abs(a - b) < e;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, ms = 3000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(10);
  }
  return fn();
};

// ------------------------------------------------------------------ what the phone may send

check('protocol: the simple messages are read', ['hello', 'next', 'prev', 'home'].every((t) => parseFromPhone(JSON.stringify({ t }))?.t === t));
check('protocol: zoom, pan and laser are read with their numbers', JSON.stringify(parseFromPhone('{"t":"zoom","f":1.5,"u":0.2,"v":0.7}')) === '{"t":"zoom","f":1.5,"u":0.2,"v":0.7}' && JSON.stringify(parseFromPhone('{"t":"pan","du":0.1,"dv":-0.2}')) === '{"t":"pan","du":0.1,"dv":-0.2}' && JSON.stringify(parseFromPhone('{"t":"laser","u":0.5,"v":0.5,"down":true}')) === '{"t":"laser","u":0.5,"v":0.5,"down":true}');
check('protocol: numbers are clamped (a zoom of 1000, a point outside the picture, a huge drag)', (() => {
  const z = parseFromPhone('{"t":"zoom","f":1000,"u":5,"v":-3}') as { f: number; u: number; v: number };
  const p = parseFromPhone('{"t":"pan","du":99,"dv":-99}') as { du: number; dv: number };
  const l = parseFromPhone('{"t":"laser","u":-1,"v":2,"down":false}') as { u: number; v: number };
  return z.f === 4 && z.u === 1 && z.v === 0 && p.du === 1 && p.dv === -1 && l.u === 0 && l.v === 1;
})());
check('protocol: anything else is refused (not JSON, not an object, unknown type, wrong or missing fields, NaN, a string for a number, too long, not text)', [
  'nope', '[]', 'null', '5', '"next"', '{"t":"reboot"}', '{"t":"zoom","f":"2","u":0,"v":0}', '{"t":"zoom","f":2}', '{"t":"laser","u":0,"v":0}', '{"t":"laser","u":0,"v":0,"down":1}', '{"t":"pan","du":null,"dv":0}', '{}',
  JSON.stringify({ t: 'next', pad: 'x'.repeat(MAX_FROM_PHONE) }),
].every((m) => parseFromPhone(m) === null) && parseFromPhone(5) === null && parseFromPhone(undefined) === null);

// ------------------------------------------------------------------ what the fingers mean

const VIEW = { x: 0, y: 100, w: 400, h: 225 };
function fingers(): { g: Gestures; out: GestureAction[] } {
  const out: GestureAction[] = [];
  const g = new Gestures((a) => out.push(a));
  g.setView(VIEW);
  return { g, out };
}
{
  const { g, out } = fingers();
  g.down(1, 300, 200, 1000);
  g.move(1, 200, 205, 1080);
  g.move(1, 100, 205, 1160);
  g.up(1, 1200);
  check('fingers: a quick flick to the left is the next slide', out.length === 1 && out[0].t === 'next', JSON.stringify(out));
}
{
  const { g, out } = fingers();
  g.down(1, 100, 200, 1000);
  g.move(1, 250, 202, 1100);
  g.up(1, 1150);
  check('fingers: a flick to the right is the previous slide', out.length === 1 && out[0].t === 'prev');
}
{
  const { g, out } = fingers();
  g.down(1, 200, 150, 1000);
  g.move(1, 215, 250, 1100);
  g.up(1, 1150);
  const short = fingers();
  short.g.down(1, 200, 200, 1000);
  short.g.move(1, 180, 200, 1050);
  short.g.up(1, 1100);
  const slow = fingers();
  slow.g.down(1, 300, 200, 1000);
  slow.g.move(1, 100, 200, 1400); // moved before the hold: a swipe, and then slow
  slow.g.up(1, 1900);
  check('fingers: a mostly-downward drag, a short one and a slow one change nothing', out.length === 0 && short.out.length === 0 && slow.out.length === 0, JSON.stringify([out, short.out, slow.out]));
}
{
  const { g, out } = fingers();
  g.down(1, 200, 200, 1000);
  g.due(1100);
  const early = out.length;
  g.due(1000 + Gestures.HOLD_MS);
  g.move(1, 220, 210, 1300);
  g.move(1, 260, 220, 1330);
  g.up(1, 1400);
  const down = out.filter((a) => a.t === 'laser') as { u: number; v: number; down: boolean }[];
  check('fingers: pressed and held, a finger is the laser: nothing before the hold, then down, moves, and up where it was lifted', early === 0 && down.length === 4 && down[0].down && down[1].down && down[2].down && !down[3].down && near(down[0].u, 0.5) && near(down[0].v, (200 - 100) / 225) && near(down[3].u, 260 / 400) && near(down[3].v, (220 - 100) / 225), JSON.stringify(out));
  check('fingers: the laser never changes the slide when the finger lifts', out.every((a) => a.t === 'laser'));
}
{
  const { g, out } = fingers();
  g.down(1, 200, 200, 1000);
  g.move(1, 230, 200, 1050); // moved before the hold: a swipe from here on
  g.due(1500);
  g.move(1, 260, 200, 1500);
  g.up(1, 1520);
  check('fingers: a finger that moves before the hold never becomes the laser (no dot streaks across the slide in a swipe)', out.every((a) => a.t !== 'laser'));
}
{
  const { g, out } = fingers();
  g.down(1, 150, 200, 1000);
  g.down(2, 250, 200, 1010);
  g.move(2, 300, 200, 1040); // spread 100 -> 150
  g.move(2, 350, 200, 1070); // 150 -> 200
  const zooms = out.filter((a) => a.t === 'zoom') as { f: number; u: number; v: number }[];
  const total = zooms.reduce((p, z) => p * z.f, 1);
  check('fingers: spreading two fingers zooms in, by the spread, about the point between them', zooms.length === 2 && near(total, 2, 0.001) && near(zooms[1].u, (150 + 350) / 2 / 400, 0.001), JSON.stringify(out));
  const pans = out.filter((a) => a.t === 'pan') as { du: number; dv: number }[];
  check('fingers: and the middle of the two moving is a drag of the picture (they spread to the right, so the middle moved right)', pans.length === 2 && pans.reduce((p, a) => p + a.du, 0) > 0.1);
  g.move(2, 300, 200, 1100);
  const last = out[out.length - 2] as { t: string; f: number };
  check('fingers: bringing them together zooms out', last.t === 'zoom' && last.f < 1);
}
{
  const { g, out } = fingers();
  g.down(1, 200, 200, 1000);
  g.down(2, 260, 200, 1005);
  g.move(1, 190, 260, 1050);
  g.move(2, 250, 260, 1050); // both moved down together: a pure drag
  g.up(2, 1100);
  g.move(1, 100, 260, 1120);
  g.up(1, 1150);
  const after = out.filter((a) => a.t === 'next' || a.t === 'prev' || a.t === 'laser');
  const pans = out.filter((a) => a.t === 'pan') as { dv: number }[];
  check('fingers: a drag with two fingers moves the picture and does not change the slide; the finger left on the glass does nothing', after.length === 0 && pans.length >= 1 && pans.every((a) => a.dv > 0), JSON.stringify(out));
}
{
  const { g, out } = fingers();
  g.down(1, 200, 200, 1000);
  g.due(1300);
  g.down(2, 300, 200, 1400); // a second finger while the laser is up: the dot goes, and it is a pinch
  const l = out.filter((a) => a.t === 'laser') as { down: boolean }[];
  check('fingers: a second finger while pointing takes the dot out and starts a pinch', l.length === 2 && l[0].down && !l[1].down && g.state() === 'pinch');
  g.down(3, 50, 50, 1410);
  check('fingers: a third finger is ignored', g.state() === 'pinch');
}
{
  const { g, out } = fingers();
  g.down(1, 200, 200, 1000);
  g.up(1, 1080);
  g.down(1, 205, 203, 1200);
  g.up(1, 1270);
  const single = fingers();
  single.g.down(1, 200, 200, 1000);
  single.g.up(1, 1080);
  const far = fingers();
  far.g.down(1, 100, 200, 1000);
  far.g.up(1, 1050);
  far.g.down(1, 300, 200, 1150);
  far.g.up(1, 1200);
  const slow = fingers();
  slow.g.down(1, 200, 200, 1000);
  slow.g.up(1, 1050);
  slow.g.down(1, 200, 200, 1800);
  slow.g.up(1, 1850);
  check('fingers: two quick taps in one place are a double tap (the whole slide again); one tap, taps far apart and taps far apart in time are not', out.length === 1 && out[0].t === 'home' && single.out.length === 0 && far.out.length === 0 && slow.out.length === 0, JSON.stringify(out));
}
{
  const { g, out } = fingers();
  g.down(1, 200, 200, 1000);
  g.due(1300);
  g.cancel();
  g.cancel();
  const l = out.filter((a) => a.t === 'laser') as { down: boolean }[];
  check('fingers: when the browser takes the touch away the dot goes (once), and nothing is left held', l.length === 2 && !l[1].down && g.state() === 'none');
}
{
  const { g, out } = fingers();
  g.setView({ x: 0, y: 0, w: 0, h: 0 }); // a view that is not laid out yet must not divide by zero
  g.down(1, 5, 5, 0);
  g.due(1000);
  const bad = out.some((a) => a.t === 'laser' && (!Number.isFinite(a.u) || !Number.isFinite(a.v)));
  check('fingers: before the page has laid out the slide there is no division by zero', !bad && out.length === 1);
}

// ------------------------------------------------------------------ the page the phone gets

const page = remotePage();
const scriptText = page.slice(page.indexOf('<script>') + 8, page.lastIndexOf('</script>'));
check('page: one document, everything inline: nothing is fetched from anywhere but the phone itself', !/(src|href)\s*=\s*["']?(https?:|\/\/)/i.test(page) && !/https?:\/\//.test(scriptText) && !/<link|@import|[\s:,]url\(/i.test(page));
check('page: it builds nothing from text (no innerHTML, eval or new Function), so no security policy can object', !/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/.test(page));
check('page: the script is valid JavaScript', (() => {
  try {
    new vm.Script(scriptText);
    return true;
  } catch {
    return false;
  }
})());
check('page: it says what it is for the phone (viewport that cannot be pinched by the browser, a title)', /user-scalable=no/.test(page) && /<title>InFrame remote<\/title>/.test(page));
{
  // the class is copied into the page as text, so it must work with nothing around it
  const ctx: { Gestures?: new (out: (a: GestureAction) => void) => Gestures } = {};
  vm.createContext(ctx);
  new vm.Script(`var Gestures = ${String(Gestures)}; this.Gestures = Gestures;`).runInContext(ctx);
  const out: GestureAction[] = [];
  const g = new ctx.Gestures!((a) => out.push(a));
  g.setView(VIEW);
  g.down(1, 300, 200, 1000);
  g.move(1, 100, 205, 1100);
  g.up(1, 1150);
  check('page: the finger class, copied into the page as text, works on its own (a flick is the next slide)', out.length === 1 && out[0].t === 'next');
}

// ------------------------------------------------------------------ the server, on a real port

const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const server = new RemoteServer(TOKEN, page);
const pageEvents: boolean[] = [];
const received: string[] = [];
server.onPage = (c) => pageEvents.push(c);
server.onMessage = (t) => received.push(t);
const tcp = net.createServer((socket) => {
  socket.on('error', () => {});
  void server.handle({ readable: Readable.toWeb(socket) as ReadableStream<Uint8Array>, writable: Writable.toWeb(socket) as WritableStream<Uint8Array> });
});
await new Promise<void>((r) => tcp.listen(0, '127.0.0.1', r));
const PORT = (tcp.address() as net.AddressInfo).port;
server.setPort(PORT);

/** Sends raw text and collects everything until the server ends the connection (or `ms` passes). */
function raw(request: string | Buffer, ms = 1500): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const s = net.connect(PORT, '127.0.0.1', () => s.write(request));
    s.on('data', (d) => chunks.push(d));
    s.on('error', () => {});
    s.on('close', () => resolve(Buffer.concat(chunks)));
    setTimeout(() => s.destroy(), ms);
  });
}
const get = (path: string, host = `127.0.0.1:${PORT}`, method = 'GET'): Promise<string> => raw(`${method} ${path} HTTP/1.1\r\nHost: ${host}\r\n\r\n`).then((b) => b.toString('utf8'));

{
  const r = await get(`/r/${TOKEN}`);
  check('server: the page is served at the token address (200, HTML, the whole page, closed after, not cached, with a security policy)', r.startsWith('HTTP/1.1 200 OK') && /Content-Type: text\/html; charset=utf-8/.test(r) && r.includes('<title>InFrame remote</title>') && /Cache-Control: no-store/.test(r) && /Connection: close/.test(r) && /Content-Security-Policy: default-src 'none'/.test(r) && r.endsWith('</html>\n'));
  const slash = await get(`/r/${TOKEN}/`);
  check('server: a trailing slash works too', slash.startsWith('HTTP/1.1 200'));
}
{
  const bodies = await Promise.all([get('/'), get('/favicon.ico'), get('/r/'), get('/r/ffffffffffffffffffffffffffffffff'), get(`/r/${TOKEN}x`), get(`/r/${TOKEN.slice(0, 12)}`), get(`/other/${TOKEN}`)]);
  check('server: no token, a wrong token, a near miss, the root and other places are all the same plain 404 (nothing to learn from them)', bodies.every((b) => b.startsWith('HTTP/1.1 404 Not Found') && b.endsWith('Not Found')) && !bodies.some((b) => b.includes('InFrame')));
}
{
  const wrongHost = await get(`/r/${TOKEN}`, 'evil.example:80');
  const wrongPort = await get(`/r/${TOKEN}`, '127.0.0.1:1');
  const localhost = await get(`/r/${TOKEN}`, `localhost:${PORT}`);
  const post = await get(`/r/${TOKEN}`, `127.0.0.1:${PORT}`, 'POST');
  check('server: a request for another host or port is refused (404), localhost is fine, and only GET is allowed (405)', wrongHost.startsWith('HTTP/1.1 404') && wrongPort.startsWith('HTTP/1.1 404') && localhost.startsWith('HTTP/1.1 200') && post.startsWith('HTTP/1.1 405'));
  const huge = await raw(`GET /r/${TOKEN} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nX: ${'a'.repeat(9000)}\r\n\r\n`).then((b) => b.toString());
  check('server: a header that is far too long is refused (431)', huge.startsWith('HTTP/1.1 431'));
  const junk = await raw(Buffer.from([0, 1, 2, 3, 255, 254, 13, 10, 13, 10])).then((b) => b.toString());
  check('server: junk bytes get a plain refusal and the server is still fine afterwards', junk.startsWith('HTTP/1.1 404') && (await get(`/r/${TOKEN}`)).startsWith('HTTP/1.1 200'));
}

/** A browser-like WebSocket (Node's own), with its messages kept. */
function socketTo(path = `/r/${TOKEN}/ws`): Promise<{ ws: WebSocket; messages: (string | Uint8Array)[]; closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}${path}`);
    ws.binaryType = 'arraybuffer';
    const messages: (string | Uint8Array)[] = [];
    let end: (code: number) => void = () => {};
    const closed = new Promise<number>((r) => (end = r));
    ws.onmessage = (e) => messages.push(typeof e.data === 'string' ? e.data : new Uint8Array(e.data as ArrayBuffer));
    ws.onclose = (e) => end(e.code);
    ws.onopen = () => resolve({ ws, messages, closed });
    ws.onerror = () => reject(new Error('no socket'));
  });
}

const first = await socketTo();
check('server: the WebSocket opens at the token address, and the tab hears a page connected', first.ws.readyState === 1 && (await until(() => server.pages() === 1)) && pageEvents.join() === 'true');
first.ws.send('{"t":"next"}');
first.ws.send('{"t":"zoom","f":1.2,"u":0.5,"v":0.5}');
check('server: the page\'s text messages reach the tab, in order', await until(() => received.length === 2), JSON.stringify(received));
server.send('{"t":"view","key":"k"}');
server.sendBinary(new Uint8Array([1, 2, 3]));
check('server: the tab\'s text and binary messages reach the page', await until(() => first.messages.length === 2) && first.messages[0] === '{"t":"view","key":"k"}' && first.messages[1] instanceof Uint8Array && (first.messages[1] as Uint8Array).join() === '1,2,3');
{
  const big = new Uint8Array(300_000).map((_, i) => (i * 7) & 255);
  server.sendBinary(big);
  const ok = await until(() => first.messages.length === 3);
  const got = first.messages[2] as Uint8Array;
  check('server: a 300 KB picture arrives whole (the long length form), byte for byte', ok && got.length === big.length && got.every((b, i) => b === big[i]));
  const mid = new Uint8Array(1000).fill(9);
  server.sendBinary(mid);
  check('server: and a 1 KB one (the middle length form)', await until(() => first.messages.length === 4) && (first.messages[3] as Uint8Array).length === 1000);
}
const second = await socketTo();
check('server: a newer page replaces the older one (the older is closed normally, the newer works)', (await first.closed) === 1000 && server.pages() === 1 && pageEvents.join() === 'true,false,true');
server.send('{"t":"none"}');
check('server: what the tab sends now goes to the newer page only', await until(() => second.messages.length === 1) && first.messages.length === 4);
{
  const before = received.length;
  second.ws.send('x'.repeat(5000));
  check('server: a message bigger than the phone ever sends closes the page (1009) instead of being read', (await second.closed) === 1009 && received.length === before && server.pages() === 0);
}
{
  const ws = await socketTo();
  const before = received.length;
  ws.ws.send('{"t":"prev"}');
  await until(() => received.length === before + 1);
  ws.ws.close();
  check('server: a page that goes away is noticed, and the tab told', await until(() => server.pages() === 0) && pageEvents[pageEvents.length - 1] === false);
}

/** The opening handshake, by hand, for the cases a browser would never send. */
async function handshake(extra = ''): Promise<{ sock: net.Socket; head: string; data: () => Buffer }> {
  const sock = net.connect(PORT, '127.0.0.1');
  sock.on('error', () => {});
  let buf = Buffer.alloc(0);
  sock.on('data', (d) => (buf = Buffer.concat([buf, d])));
  await new Promise<void>((r) => sock.once('connect', () => r()));
  sock.write(`GET /r/${TOKEN}/ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`);
  await until(() => buf.includes('\r\n\r\n'));
  return { sock, head: buf.toString('latin1').split('\r\n\r\n')[0] ?? '', data: () => buf };
}
const masked = (opcode: number, payload: Buffer, mask = Buffer.from([1, 2, 3, 4])): Buffer => {
  const body = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]!));
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | payload.length]), mask, body]);
};
{
  const h = await handshake();
  check('server: the handshake answers with the right accept key (the example in RFC 6455)', /^HTTP\/1.1 101 Switching Protocols/.test(h.head) && /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/.test(h.head));
  h.sock.write(masked(9, Buffer.from('hi')));
  check('server: a ping is answered with a pong carrying the same bytes', await until(() => h.data().includes(Buffer.from([0x8a, 2, 0x68, 0x69]))));
  const before = received.length;
  const text = Buffer.from('{"t":"home"}');
  h.sock.write(Buffer.concat([masked(1, text.subarray(0, 5)).subarray(0, 0), Buffer.from([0x01, 0x80 | 5, 1, 2, 3, 4]), Buffer.from(text.subarray(0, 5).map((b, i) => b ^ [1, 2, 3, 4][i % 4]!)), Buffer.from([0x80, 0x80 | (text.length - 5), 1, 2, 3, 4]), Buffer.from(text.subarray(5).map((b, i) => b ^ [1, 2, 3, 4][i % 4]!))]));
  check('server: a message sent in two pieces (fragmented) is put together', await until(() => received.length === before + 1) && received[received.length - 1] === '{"t":"home"}');
  h.sock.write(masked(1, Buffer.from('{"t":"next"}')).subarray(0, 5)); // half a frame, then the rest
  await sleep(30);
  h.sock.write(masked(1, Buffer.from('{"t":"next"}')).subarray(5));
  check('server: a frame that arrives in pieces is put together', await until(() => received.length === before + 2) && received[received.length - 1] === '{"t":"next"}');
  h.sock.write(Buffer.from([0x81, 2, 0x68, 0x69])); // a frame that is not masked
  check('server: a frame that is not masked is refused (1002)', await until(() => h.data().includes(Buffer.from([0x88, 2, 0x03, 0xea]))));
  h.sock.destroy();
}
{
  const bad = await handshake('Origin: http://evil.example\r\n').then((h) => h.head);
  check('server: a page from another origin cannot open the socket (400)', /^HTTP\/1.1 400/.test(bad));
  const good = await handshake(`Origin: http://127.0.0.1:${PORT}\r\n`);
  check('server: its own origin can', /^HTTP\/1.1 101/.test(good.head));
  good.sock.destroy();
  const noKey = await raw(`GET /r/${TOKEN}/ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\n\r\n`).then((b) => b.toString());
  check('server: a socket request without its key is refused (400)', noKey.startsWith('HTTP/1.1 400'));
  const wrongToken = await raw(`GET /r/ffffffffffffffffffffffffffffffff/ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`).then((b) => b.toString());
  check('server: and one with the wrong token is the same 404 as anywhere else', wrongToken.startsWith('HTTP/1.1 404'));
}
{
  const ws = await socketTo();
  const gone = ws.closed;
  const done = server.close();
  check('server: close() tells the page (1001, so it can say the remote was turned off), and settles when it has', (await gone) === 1001 && (await Promise.race([done.then(() => true), sleep(1000).then(() => false)])));
  const after = await get(`/r/${TOKEN}`);
  check('server: after close() nothing is served any more', after.startsWith('HTTP/1.1 404'));
  server.send('x');
  check('server: sending with no page is harmless', true);
}
tcp.close();
check('server: frame() builds the three length forms', frame(1, new Uint8Array(5))[1] === 5 && frame(1, new Uint8Array(200))[1] === 126 && frame(2, new Uint8Array(70000))[1] === 127 && frame(2, new Uint8Array(70000)).length === 70010);

// ------------------------------------------------------------------ the dot a finger puts in the video

{
  const ASPECT = 16 / 9;
  const none = { a: { tracked: false, tip: { x: 0, y: 0 } }, b: { tracked: false, tip: { x: 0, y: 0 } } } as never;
  const laser = new Laser(() => {}, false);
  let t = 100000;
  const run = (ms: number): void => {
    const end = t + ms;
    while (t < end) {
      t += 16;
      laser.update(t, none, false); // the hands are not the laser
    }
  };
  run(200);
  check('finger laser: with nobody touching and the hand laser off there is no dot', !laser.drawing() && !laser.info().pointing);
  laser.touch(0.3, 0.4, true, t);
  run(160);
  const i = laser.info();
  check('finger laser: a finger down puts the dot up at once, on the finger, with the hand laser off', laser.drawing() && i.alpha > 0.99 && near(i.x, 0.3) && near(i.y, 0.4) && i.pointing && !i.on);
  laser.touch(0.8, 0.2, true, t);
  run(400);
  check('finger laser: it follows the finger', near(laser.info().x, 0.8, 0.02) && near(laser.info().y, 0.2, 0.02));
  laser.touch(0.8, 0.2, false, t);
  run(HOLD_MS - 300);
  check('finger laser: after the finger lifts the dot stays where it was for a while', laser.drawing() && near(laser.info().x, 0.8, 0.02) && !laser.info().pointing);
  run(900);
  check('finger laser: and then fades out for good', !laser.drawing());
  laser.touch(0.5, 0.5, true, t);
  run(100);
  laser.touch(0.5, 0.5, false, t);
  laser.touch(0.5, 0.5, false, t);
  check('finger laser: lifting twice, or lifting with no finger, does nothing odd', laser.info().pointing === false);

  // with the hand laser on and a hand in view, a finger wins while it is down and the hand has the dot again after
  const both = new Laser(() => {}, false);
  const hand = { a: { tracked: true, tip: { x: 0.1, y: 0.1 } }, b: { tracked: false, tip: { x: 0, y: 0 } } } as never;
  let u = 200000;
  const go = (ms: number, hands: never): void => {
    const end = u + ms;
    while (u < end) {
      u += 16;
      both.update(u, hands, true);
    }
  };
  go(300, hand);
  both.touch(0.9, 0.9, true, u);
  go(300, hand);
  check('finger laser: with a hand in view too, the finger has the dot while it is down', near(both.info().x, 0.9, 0.03) && near(both.info().y, 0.9, 0.03));
  both.touch(0.9, 0.9, false, u);
  go(400, hand);
  check('finger laser: and the hand has it again afterwards', near(both.info().x, 0.1, 0.03));
  void ASPECT;
}

// ------------------------------------------------------------------ what the tab does with the phone

const view = (over: Partial<RemoteView> = {}): RemoteView => ({ key: 'deck|1|0', index: 0, count: 5, name: 'Slide 1', w: 1280, h: 720, crop: { x: 0, y: 0, w: 1280, h: 720 }, canZoom: true, ...over });
class FakeTarget implements RemoteTarget {
  v: RemoteView | null = view();
  calls: string[] = [];
  view(): RemoteView | null {
    return this.v;
  }
  async bitmap(): Promise<ImageBitmap | null> {
    return {} as ImageBitmap;
  }
  next(): void {
    this.calls.push('next');
  }
  prev(): void {
    this.calls.push('prev');
  }
  home(): void {
    this.calls.push('home');
  }
  zoomBy(f: number, at: { x: number; y: number }): void {
    this.calls.push(`zoom ${f} ${at.x} ${at.y}`);
  }
  panBy(dx: number, dy: number): void {
    this.calls.push(`pan ${dx} ${dy}`);
  }
  point(u: number, v: number, down: boolean): void {
    this.calls.push(`point ${u} ${v} ${down}`);
  }
}
class FakeLink implements RemoteLink {
  name = 'Test phone';
  sent: (string | number)[] = []; // text as is, a picture as its length
  closed = 0;
  handlers: { message(t: string): void; page(c: boolean): void } | null = null;
  unplug: () => void = () => {};
  disconnected = new Promise<void>((r) => (this.unplug = r));
  listen(h: { message(t: string): void; page(c: boolean): void }): void {
    this.handlers = h;
  }
  send(t: string): void {
    this.sent.push(t);
  }
  sendPicture(b: Uint8Array): void {
    this.sent.push(b.length);
  }
  async close(): Promise<void> {
    this.closed++;
  }
}
const kinds = (l: FakeLink): string => l.sent.map((s) => (typeof s === 'number' ? 'bytes' : (JSON.parse(s) as { t: string }).t)).join(' ');

{
  const target = new FakeTarget();
  let changes = 0;
  const remote = new PhoneRemote({ target, changed: () => changes++, encode: async () => new Uint8Array(1234) });
  const link = new FakeLink();
  let asked = false;
  const started = remote.start(async (say) => {
    asked = true;
    say('Choose the phone in the Chrome box…');
    return link;
  });
  check('remote: pressing the button asks for the phone at once, in the same breath (Chrome counts the click only for a moment)', asked === true && remote.info().state === 'connecting' && remote.active());
  await started;
  check('remote: connected, it is on, named after the phone, and no page has opened yet', remote.info().state === 'on' && remote.info().name === 'Test phone' && !remote.info().page && link.handlers !== null && changes >= 2);
  remote.sync();
  check('remote: nothing is sent while no phone page is connected', link.sent.length === 0);
  link.handlers!.page(true);
  await sleep(10);
  check('remote: when the page connects it is told what to show (the slide, then its picture) at once', kinds(link) === 'view pic bytes' && link.sent[2] === 1234 && remote.info().page, kinds(link));
  const v0 = JSON.parse(link.sent[0] as string) as { key: string; i: number; n: number; w: number; crop: { w: number }; zoom: boolean };
  check('remote: the view says which slide, how many, the slide size, the part in the video, and whether zoom works', v0.key === 'deck|1|0' && v0.i === 0 && v0.n === 5 && v0.w === 1280 && v0.crop.w === 1280 && v0.zoom === true);
  link.sent.length = 0;
  remote.sync();
  check('remote: nothing changed, nothing is sent', link.sent.length === 0);
  target.v = view({ crop: { x: 100, y: 50, w: 640, h: 360 } });
  remote.sync();
  check('remote: the part in the video moving sends the new view and no new picture', kinds(link) === 'view');
  link.sent.length = 0;
  target.v = view({ key: 'deck|1|1', index: 1, name: 'Slide 2' });
  remote.sync();
  await sleep(10);
  check('remote: another slide sends its view and a picture, once', kinds(link) === 'view pic bytes');
  link.sent.length = 0;

  const say = (o: object): void => link.handlers!.message(JSON.stringify(o));
  say({ t: 'next' });
  say({ t: 'prev' });
  say({ t: 'home' });
  check('remote: next, previous and home do what the panel\'s buttons do', target.calls.join() === 'next,prev,home');
  target.calls.length = 0;
  target.v = view({ crop: { x: 100, y: 50, w: 640, h: 360 } });
  say({ t: 'zoom', f: 1.5, u: 0.5, v: 0.25 });
  check('remote: a pinch zooms about the point under the fingers, found on the slide through the part now in the video', target.calls.join() === `zoom 1.5 ${100 + 320} ${50 + 90}`, target.calls.join());
  target.calls.length = 0;
  say({ t: 'pan', du: 0.25, dv: -0.5 });
  check('remote: a two-finger drag moves the picture with the fingers (the part in the video goes the other way)', target.calls.join() === `pan ${-0.25 * 640} ${0.5 * 360}`, target.calls.join());
  target.calls.length = 0;
  say({ t: 'laser', u: 0.1, v: 0.9, down: true });
  say({ t: 'laser', u: 0.2, v: 0.8, down: false });
  check('remote: the finger is passed to the laser, down and up', target.calls.join() === 'point 0.1 0.9 true,point 0.2 0.8 false');
  target.calls.length = 0;
  say({ t: 'reboot' });
  link.handlers!.message('not json');
  link.handlers!.message(JSON.stringify({ t: 'zoom', f: 'big', u: 0, v: 0 }));
  check('remote: anything that is not one of the messages is ignored', target.calls.length === 0);
  target.v = view({ canZoom: false });
  say({ t: 'zoom', f: 2, u: 0.5, v: 0.5 });
  say({ t: 'pan', du: 0.1, dv: 0.1 });
  check('remote: zoom and drag are ignored for a saved part (only whole slides zoom)', target.calls.length === 0);
  target.calls.length = 0;
  say({ t: 'home' });
  check('remote: a double tap (the whole slide) is ignored for a saved part, which would otherwise show the whole slide while the panel says snapshot N', target.calls.length === 0);
  link.sent.length = 0;
  target.v = null;
  say({ t: 'laser', u: 0.5, v: 0.5, down: true });
  check('remote: a held finger puts no dot on anything that is not a slide (the phone says there is nothing to control)', target.calls.join() === 'point 0.5 0.5 false', target.calls.join());
  target.calls.length = 0;
  say({ t: 'laser', u: 0.5, v: 0.5, down: false });
  check('remote: but a lift always goes through, so a dot can never be left up', target.calls.join() === 'point 0.5 0.5 false');
  target.calls.length = 0;
  say({ t: 'next' });
  say({ t: 'home' });
  check('remote: and so is everything while no slide is the card', target.calls.length === 0);
  remote.sync();
  remote.sync();
  check('remote: with nothing to control the phone is told in one plain sentence, once', link.sent.length === 1 && kinds(link) === 'none' && /Open a slide file/.test((JSON.parse(link.sent[0] as string) as { say: string }).say));
  target.v = view();
  remote.sync(); // the slide is back: the phone is told once
  await sleep(10);
  link.sent.length = 0;
  say({ t: 'hello' });
  await sleep(10);
  check('remote: a page saying hello (right after it connects) is not sent everything a second time', link.sent.length === 0);
  link.handlers!.page(false);
  link.handlers!.page(true);
  await sleep(10);
  check('remote: a phone page that reloads (its socket closes and a new one opens) is sent everything again', kinds(link) === 'view pic bytes');

  target.calls.length = 0;
  link.handlers!.page(false);
  check('remote: a page that goes away takes the dot with it', target.calls.join() === 'point 0 0 false' && !remote.info().page);
  link.handlers!.page(true);
  await sleep(10);
  remote.stop();
  check('remote: Disconnect lets the phone go (its link is closed once), lifts the finger, and the state is off', link.closed === 1 && remote.info().state === 'off' && !remote.active() && target.calls[target.calls.length - 1] === 'point 0 0 false');
  link.handlers!.message(JSON.stringify({ t: 'next' }));
  check('remote: a message that arrives after Disconnect is ignored', !target.calls.includes('next'));
}
{
  // a slide changed while its picture was still being made: the old picture is not sent
  const target = new FakeTarget();
  let release: () => void = () => {};
  const remote = new PhoneRemote({
    target,
    changed: () => {},
    encode: () => new Promise((r) => (release = () => r(new Uint8Array(7)))),
  });
  const link = new FakeLink();
  await remote.start(async () => link);
  link.handlers!.page(true);
  await sleep(5);
  target.v = view({ key: 'deck|1|1', index: 1 });
  remote.sync();
  await sleep(5);
  release();
  await sleep(10);
  release();
  await sleep(10);
  const pics = link.sent.filter((s) => typeof s === 'number').length;
  const pic = link.sent.map((s) => (typeof s === 'string' ? (JSON.parse(s) as { t: string; key?: string }) : null)).filter((m) => m?.t === 'pic');
  check('remote: a picture that was made for a slide that has already gone is not sent (only the one the phone needs)', pics === 1 && pic.length === 1 && pic[0]?.key === 'deck|1|1', kinds(link));
}
{
  const target = new FakeTarget();
  const remote = new PhoneRemote({ target, changed: () => {}, encode: async () => new Uint8Array(1) });
  const link = new FakeLink();
  await remote.start(async () => link);
  link.handlers!.page(true);
  await sleep(5);
  link.unplug();
  await sleep(10);
  check('remote: the cable being pulled turns it off, says so in plain words, and lets the link go', remote.info().state === 'error' && /unplugged/.test(remote.info().say) && link.closed === 1 && !remote.active() && remote.info().name === '');
  const again = new FakeLink();
  await remote.start(async () => again);
  check('remote: and pressing the button again after an error starts afresh', remote.info().state === 'on' && remote.info().say === '');
  remote.stop();
}
{
  const remote = new PhoneRemote({ target: new FakeTarget(), changed: () => {} });
  await remote.start(async () => {
    throw new Error('No phone was chosen. Plug the phone in, unlock it, and press the button again.');
  });
  check('remote: a phone that could not be reached says why, in the words it gave, and the button is free again', remote.info().state === 'error' && /No phone was chosen/.test(remote.info().say) && !remote.active());
  let opens = 0;
  const target = new FakeTarget();
  const r2 = new PhoneRemote({ target, changed: () => {} });
  const link = new FakeLink();
  void r2.start(async () => {
    opens++;
    await sleep(30);
    return link;
  });
  void r2.start(async () => {
    opens++;
    return new FakeLink();
  });
  check('remote: pressing it twice while it connects asks once', opens === 1);
  r2.stop(); // Disconnect while the phone is still being connected
  await sleep(60);
  check('remote: if Disconnect comes while it is still connecting, the phone that arrives is let go at once and the remote stays off', link.closed === 1 && r2.info().state === 'off');
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
