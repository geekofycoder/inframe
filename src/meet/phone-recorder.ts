// What to ask the phone's screen recorder for, and how to read what it says when it will not start. Pure (no browser or USB calls), so
// the offline checks run it (scripts/check-phone.mts). Erasable TypeScript only.
//
// Why sizes: a phone's own screen can be bigger than its H.264 encoder takes (a tall 1080 x 2400 or a 1440p screen), and then the
// recorder exits at once with an error. So the first try is the screen's own shape with the long side at most 1280, and each time the
// recorder stops at once the next try is smaller and lighter (1024, then 720). It also cuts the work of decoding the picture here.

export interface Size {
  w: number;
  h: number;
}

/** Reads the output of `wm size`: "Physical size: 1080x2400", and "Override size: 720x1600" when the person changed it (that one is on screen). */
export function parseWmSize(text: string): Size | null {
  let physical: Size | null = null;
  let override: Size | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /(Physical|Override) size:\s*(\d+)\s*x\s*(\d+)/i.exec(line);
    if (!m) continue;
    const size = { w: Number(m[2]), h: Number(m[3]) };
    if (!(size.w > 0 && size.h > 0)) continue;
    if (m[1].toLowerCase() === 'override') override = size;
    else physical = size;
  }
  return override ?? physical;
}

/** The same shape with the long side at most `longSide`, and both sides a multiple of 16 (encoders want that), at least 16. */
export function fitSize(size: Size, longSide: number): Size {
  const scale = Math.min(1, longSide / Math.max(size.w, size.h));
  const round = (n: number): number => Math.max(16, Math.floor((n * scale) / 16) * 16);
  return { w: round(size.w), h: round(size.h) };
}

/** One try per step: the first is the best picture, each later one is for a phone whose recorder stopped at once with the one before. */
export const LADDER = [
  { longSide: 1280, bitRate: 6_000_000 },
  { longSide: 1024, bitRate: 4_000_000 },
  { longSide: 720, bitRate: 2_500_000 },
] as const;

/** The command for try number `attempt` (0 is the first). `screen` is the phone's screen size, or null when it could not be read (the recorder then picks one). */
export function recorderArgs(attempt: number, screen: Size | null): string[] {
  const step = LADDER[Math.min(Math.max(0, attempt), LADDER.length - 1)];
  const args = ['screenrecord', '--output-format=h264', '--bit-rate', String(step.bitRate), '--time-limit', '180'];
  if (screen) {
    const size = fitSize(screen, step.longSide);
    args.push('--size', `${size.w}x${size.h}`);
  }
  args.push('-');
  return args;
}

/** What the panel says when the recorder has stopped at once on every try: which phone, what it said, and what to do. */
export function stoppedMessage(words: string, phone: string): string {
  const which = phone ? ` (${phone})` : '';
  const said = words ? ` The phone said: “${words}”.` : '';
  return `The phone’s screen recorder keeps stopping${which}.${said} Unlock the phone and keep its screen on, close any other screen recorder, then press Stop sharing and Share an Android phone again.`;
}

/**
 * The phone's own words: when the recorder will not start it prints why, and that text comes down the same stream as the video would.
 * Given the first bytes of what it sent, this is the readable text in them, or '' if it was video, nothing, or not text.
 */
export function phoneWords(head: Uint8Array): string {
  if (!head.length) return '';
  let readable = 0;
  let text = '';
  for (const byte of head) {
    const ok = (byte >= 0x20 && byte <= 0x7e) || byte === 0x0a || byte === 0x0d || byte === 0x09;
    if (ok) readable++;
    text += ok ? String.fromCharCode(byte) : ' ';
  }
  if (readable < head.length * 0.6) return ''; // video, not words
  const words = text.replace(/\s+/g, ' ').trim();
  if ((words.match(/[A-Za-z]/g) ?? []).length < 4) return '';
  return words.length > 200 ? `${words.slice(0, 200)}…` : words;
}
