// What the terminal helper (terminal/host.mjs, on the host's computer) and the Terminal tab (in each person's Meet page) say to
// each other, and the small pure helpers both ends share. The helper owns the one real terminal; the pages only show its screen
// and send keys back, and the helper decides whose keys count. Plain text frames, one JSON object each.
//
// Erasable TypeScript only: the helper and the offline checks load this file straight with `node` (no enums, no parameter properties).

/** Text styles on a run of cells. */
export const FLAG = { bold: 1, dim: 2, italic: 4, underline: 8, inverse: 16, strike: 32, hidden: 64 } as const;

/** A colour: null is the terminal's own, a number is a palette colour (0 to 255), a string is '#rrggbb'. */
export type Colour = number | string | null;
/** A stretch of cells that look the same: its text, foreground, background and FLAG bits. */
export type Run = [text: string, fg: Colour, bg: Colour, flags: number];
/** One line of the screen, left to right. Spaces at the end of a plain line are left out. */
export type Row = Run[];

export interface Cursor {
  x: number;
  y: number;
  visible: boolean;
}
/** What the program asked of its keyboard: arrow keys in application form, and pastes wrapped in markers. */
export interface Modes {
  appCursor: boolean;
  paste: boolean;
}
export type Role = 'admin' | 'guest';
export interface Person {
  id: number;
  name: string;
  role: Role;
}

/**
 * The helper's version. It names the package the site serves (inframe-terminal-<version>.tgz), which is also what the Terminal tab
 * tells the host to run, so a host who runs the command again gets the helper this page was built for. Change it whenever the
 * helper or the messages above change in a way an older copy would not understand. The helper says its version in `hi`.
 */
export const HELPER_VERSION = '0.1.0';

/** The file name of the helper package on the site. */
export const helperFile = (version: string = HELPER_VERSION): string => `inframe-terminal-${version}.tgz`;

/**
 * The one command that starts the helper on any computer with Node.js, from the folder to share: `npx` fetches the small package
 * from this site (`base` is the site's address, as the bookmark gives it). Null when the page does not know its site.
 */
export function helperCommand(base: string): string | null {
  if (!base) return null;
  try {
    const dir = base.endsWith('/') ? base : `${base}/`;
    return `npx ${new URL(helperFile(), dir).href}`;
  } catch {
    return null;
  }
}

/** From the helper to a page. */
export type ServerMessage =
  | { t: 'hi'; v?: string; you: Person; cols: number; rows: number; everyone: boolean; sharing: boolean; url: string | null; local: boolean; people: Person[]; typing: number | null }
  | { t: 'screen'; rows: Row[]; cur: Cursor; modes: Modes }
  | { t: 'rows'; rows: [number, Row][]; cur: Cursor; modes: Modes }
  | { t: 'mode'; everyone: boolean }
  | { t: 'people'; people: Person[] }
  | { t: 'typing'; id: number | null }
  | { t: 'share'; sharing: boolean; url: string | null; local: boolean }
  | { t: 'end'; reason: string };

/** From a page to the helper. `mode` and `share` count only from the host's own page. */
export type ClientMessage =
  | { t: 'join'; name: string }
  | { t: 'key'; d: string }
  | { t: 'paste'; d: string }
  | { t: 'mode'; everyone: boolean }
  | { t: 'share'; on: boolean };

export const NAME_MAX = 24;
/** Characters that must not appear in a name: controls, line and paragraph separators, zero-width and direction marks. */
const unfit = (ch: string): boolean => {
  const c = ch.codePointAt(0) ?? 0;
  return c < 0x20 || (c >= 0x7f && c <= 0x9f) || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
};
/** A name as shown to the others: one line, short, none of those characters. */
export function cleanName(raw: unknown, fallback = 'Guest'): string {
  const s = [...String(raw ?? '')]
    .map((ch) => (unfit(ch) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return [...s].slice(0, NAME_MAX).join('') || fallback;
}

const BASE16 = ['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'];
const hex2 = (n: number): string => n.toString(16).padStart(2, '0');
/** The usual 256-colour palette as '#rrggbb'. */
export function paletteColour(n: number): string {
  if (n < 16) return BASE16[n] ?? BASE16[7];
  if (n < 232) {
    const i = n - 16;
    const level = (v: number): number => (v === 0 ? 0 : 55 + v * 40);
    return `#${hex2(level(Math.floor(i / 36)))}${hex2(level(Math.floor(i / 6) % 6))}${hex2(level(i % 6))}`;
  }
  const g = 8 + (Math.min(n, 255) - 232) * 10;
  return `#${hex2(g)}${hex2(g)}${hex2(g)}`;
}
/** A Colour as a CSS colour, or null for the terminal's own. */
export function cssColour(c: Colour): string | null {
  if (c === null) return null;
  return typeof c === 'number' ? paletteColour(c) : c;
}

export function isLoopback(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || h === '127.0.0.1' || /^127\.\d+\.\d+\.\d+$/.test(h) || h.endsWith('.localhost');
}

/**
 * What a person pasted into "Join a session", as the address to connect to. `secure` is true on an https page (Meet): a plain
 * ws:// address to another computer is blocked there, so it is refused with the reason instead of failing silently.
 */
export function parseJoin(input: string, secure: boolean): { url: string } | { error: string } {
  let s = input.trim().replace(/^["'<]+|["'>]+$/g, '');
  if (!s) return { error: 'Paste the link the host gave you.' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = (isLoopback(s.split(/[/:]/)[0] ?? '') ? 'ws://' : 'wss://') + s;
  s = s.replace(/^http(s?):\/\//i, 'ws$1://');
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { error: 'That does not look like a session link.' };
  }
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return { error: 'That does not look like a session link.' };
  if (!/^\/s\/[A-Za-z0-9_-]{16,}$/.test(u.pathname)) return { error: 'That is not a session link: it should end with /s/ and a long code.' };
  if (secure && u.protocol === 'ws:' && !isLoopback(u.hostname)) return { error: 'Meet only allows secure links (wss://). Ask the host for the link that starts with wss://: it needs a tunnel such as ngrok.' };
  u.search = '';
  u.hash = '';
  return { url: u.toString() };
}
