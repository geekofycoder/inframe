// A very small web server for the phone remote, working on a pair of byte streams, so it runs the same over the USB cable (phone-usb.ts
// gives it each connection the phone makes to its own port 127.0.0.1:<port>, which Android's debug bridge forwards to this page) and
// in the offline checks (scripts/check-remote.mjs puts it on a real TCP port). It does three things and nothing else:
//   GET /r/<token>      the remote page (one HTML document with everything inline, nothing loaded from anywhere else)
//   GET /r/<token>/ws   a WebSocket (RFC 6455) between the page and the tab; the page's messages come out of `onMessage`
//   anything else       404, with no hint of what exists (a request without the token learns nothing)
// Any app on the phone can reach that port, so the token is a random string in the address, the Host and Origin headers must be the
// phone's own loopback address, and only ONE phone page is served at a time (a newer one replaces the older). What the phone sends is
// small; anything big or unmasked is refused. Only web APIs (streams, TextEncoder, crypto.subtle) are used.

/** One connection's two streams (an ADB socket has exactly these). */
export interface Duplex {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_HEAD = 8192;
/** The phone sends only small messages; a frame bigger than this is refused. */
const MAX_FRAME = 4096;
const HEAD_MS = 5000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function join(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function headEnd(b: Uint8Array): number {
  for (let i = 0; i + 3 < b.length; i++) if (b[i] === 13 && b[i + 1] === 10 && b[i + 2] === 13 && b[i + 3] === 10) return i;
  return -1;
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** One WebSocket frame, as the server sends it (never masked). */
export function frame(opcode: number, payload: Uint8Array): Uint8Array {
  const n = payload.length;
  const head = n < 126 ? 2 : n < 65536 ? 4 : 10;
  const out = new Uint8Array(head + n);
  out[0] = 0x80 | opcode;
  if (n < 126) out[1] = n;
  else if (n < 65536) {
    out[1] = 126;
    out[2] = n >> 8;
    out[3] = n & 255;
  } else {
    out[1] = 127;
    new DataView(out.buffer).setUint32(6, n >>> 0); // the high four bytes stay 0: a picture is never 4 GB
  }
  out.set(payload, head);
  return out;
}

interface Client {
  writer: WritableStreamDefaultWriter<Uint8Array>;
  reader: ReadableStreamDefaultReader<Uint8Array>;
  queue: Promise<void>;
  open: boolean;
}

export class RemoteServer {
  /** A message from the phone page (text). */
  onMessage: (text: string) => void = () => {};
  /** A phone page connected (true) or went away (false). */
  onPage: (connected: boolean) => void = () => {};
  private token: string;
  private page: string;
  private port = 0;
  private client: Client | null = null;
  private closed = false;

  constructor(token: string, page: string) {
    this.token = token;
    this.page = page;
  }

  /** The phone's port the page is reached on (known once the cable's forwarding is set up). Requests for any other host:port are refused. */
  setPort(port: number): void {
    this.port = port;
  }

  pages(): number {
    return this.client?.open ? 1 : 0;
  }

  send(text: string): void {
    this.write(frame(1, encoder.encode(text)));
  }

  sendBinary(bytes: Uint8Array): void {
    this.write(frame(2, bytes));
  }

  /** Ends the page's connection (telling it, so it can say so) and refuses new ones. Settles once the page has been told. */
  close(): Promise<void> {
    this.closed = true;
    return this.drop(this.client, 1001);
  }

  private write(bytes: Uint8Array): void {
    const c = this.client;
    if (!c?.open) return;
    c.queue = c.queue.then(() => (c.open ? c.writer.write(bytes) : undefined)).catch(() => this.drop(c, 0));
  }

  /** Closes a client (sending a close frame first when there is a code). */
  private drop(c: Client | null, code: number): Promise<void> {
    if (!c || !c.open) return Promise.resolve();
    c.open = false;
    if (this.client === c) {
      this.client = null;
      this.onPage(false);
    }
    const bye = code ? frame(8, new Uint8Array([code >> 8, code & 255])) : null;
    const end = (): void => {
      try {
        void c.writer.close().catch(() => {});
      } catch {
        // already closed
      }
      try {
        void c.reader.cancel().catch(() => {});
      } catch {
        // already closed
      }
    };
    if (bye) return c.writer.write(bye).then(end, end);
    end();
    return Promise.resolve();
  }

  /** One connection from the phone. Resolves when it is over. Never throws. */
  async handle(socket: Duplex): Promise<void> {
    const reader = socket.readable.getReader();
    const writer = socket.writable.getWriter();
    const finish = (): void => {
      try {
        void writer.close().catch(() => {});
      } catch {
        // closed already
      }
      try {
        void reader.cancel().catch(() => {});
      } catch {
        // closed already
      }
    };
    const timer = setTimeout(finish, HEAD_MS);
    let upgraded = false;
    try {
      let buf: Uint8Array = new Uint8Array(0);
      let end = -1;
      while ((end = headEnd(buf)) < 0) {
        if (buf.length > MAX_HEAD) return void (await this.reply(writer, 431, 'Request Header Fields Too Large'));
        const { value, done } = await reader.read();
        if (done || !value) return;
        buf = join(buf, value);
      }
      clearTimeout(timer);
      if (end > MAX_HEAD) return void (await this.reply(writer, 431, 'Request Header Fields Too Large'));
      const lines = decoder.decode(buf.subarray(0, end)).split('\r\n');
      const rest = buf.subarray(end + 4);
      const [method, target] = (lines[0] ?? '').split(' ');
      const headers = new Map<string, string>();
      for (const line of lines.slice(1)) {
        const at = line.indexOf(':');
        if (at > 0) headers.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
      }
      const host = headers.get('host') ?? '';
      const hostOk = !!this.port && (host === `127.0.0.1:${this.port}` || host === `localhost:${this.port}`);
      const path = (target ?? '').split('?')[0] ?? '';
      const m = /^\/r\/([0-9a-f]{8,64})(\/ws|\/)?$/.exec(path);
      if (this.closed || !hostOk || !m || !sameText(m[1] ?? '', this.token)) return void (await this.reply(writer, 404, 'Not Found'));
      if (method !== 'GET') return void (await this.reply(writer, 405, 'Method Not Allowed'));
      if (m[2] !== '/ws') {
        const body = encoder.encode(this.page);
        await this.respond(writer, 200, 'OK', body, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; img-src blob:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src ws://127.0.0.1:* ws://localhost:*",
        });
        return;
      }
      // a WebSocket
      const key = headers.get('sec-websocket-key');
      const origin = headers.get('origin');
      if ((headers.get('upgrade') ?? '').toLowerCase() !== 'websocket' || !key || headers.get('sec-websocket-version') !== '13' || (origin !== undefined && origin !== `http://${host}`)) {
        return void (await this.reply(writer, 400, 'Bad Request'));
      }
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', encoder.encode(key + GUID)));
      await writer.write(encoder.encode(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${base64(digest)}\r\n\r\n`));
      upgraded = true;
      this.drop(this.client, 1000); // a newer page replaces the older one
      const client: Client = { writer, reader, queue: Promise.resolve(), open: true };
      this.client = client;
      this.onPage(true);
      await this.frames(client, rest);
    } catch {
      // a broken connection: nothing to say to it
    } finally {
      clearTimeout(timer);
      if (!upgraded) finish();
    }
  }

  private reply(writer: WritableStreamDefaultWriter<Uint8Array>, code: number, text: string): Promise<void> {
    return this.respond(writer, code, text, encoder.encode(text), { 'Content-Type': 'text/plain; charset=utf-8' });
  }

  private async respond(writer: WritableStreamDefaultWriter<Uint8Array>, code: number, text: string, body: Uint8Array, extra: Record<string, string>): Promise<void> {
    const head = [`HTTP/1.1 ${code} ${text}`, ...Object.entries({ ...extra, 'Content-Length': String(body.length), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', Connection: 'close' }).map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n');
    await writer.write(join(encoder.encode(head), body));
    await writer.close();
  }

  /** Reads the page's frames until it goes away. */
  private async frames(c: Client, first: Uint8Array): Promise<void> {
    let buf: Uint8Array = first;
    let parts: Uint8Array[] = [];
    let size = 0;
    let binary = false;
    const need = async (n: number): Promise<boolean> => {
      while (buf.length < n) {
        const { value, done } = await c.reader.read();
        if (done || !value) return false;
        buf = join(buf, value);
      }
      return true;
    };
    try {
      for (;;) {
        if (!(await need(2))) break;
        const b0 = buf[0]!;
        const b1 = buf[1]!;
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 15;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 127;
        let at = 2;
        if (len === 126) {
          if (!(await need(4))) break;
          len = (buf[2]! << 8) | buf[3]!;
          at = 4;
        } else if (len === 127) {
          if (!(await need(10))) break;
          const view = new DataView(buf.buffer, buf.byteOffset, buf.length);
          if (view.getUint32(2) !== 0) return this.drop(c, 1009);
          len = view.getUint32(6);
          at = 10;
        }
        if (!masked || (b0 & 0x70) !== 0) return this.drop(c, 1002); // a browser always masks, and uses no extensions
        if (len > MAX_FRAME) return this.drop(c, 1009);
        if (!(await need(at + 4 + len))) break;
        const mask = buf.subarray(at, at + 4);
        const payload = new Uint8Array(len);
        for (let i = 0; i < len; i++) payload[i] = buf[at + 4 + i]! ^ mask[i % 4]!;
        buf = buf.subarray(at + 4 + len);
        if (opcode === 8) return this.drop(c, 1000);
        if (opcode === 9) {
          this.write(frame(10, payload));
          continue;
        }
        if (opcode === 10) continue;
        if (opcode === 0 || opcode === 1 || opcode === 2) {
          if (opcode !== 0) {
            parts = [];
            size = 0;
            binary = opcode === 2;
          }
          size += payload.length;
          if (size > MAX_FRAME) return this.drop(c, 1009);
          parts.push(payload);
          if (fin) {
            const whole = parts.length === 1 ? parts[0]! : parts.reduce((a, p) => join(a, p), new Uint8Array(0));
            parts = [];
            size = 0;
            if (!binary && this.client === c) this.onMessage(decoder.decode(whole));
          }
          continue;
        }
        return this.drop(c, 1002);
      }
    } catch {
      // the connection broke
    }
    this.drop(c, 0);
  }
}
