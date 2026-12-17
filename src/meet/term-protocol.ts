// What the terminal helper (terminal/host.mjs, on the host's computer) and the Terminal tab (in the host's Meet page) say to each
// other, and the small pure helpers both ends share. The helper owns the one real terminal; the page only shows its screen (in the
// panel, and on the card in the video) and sends keys back. Plain text frames, one JSON object each.
//
// Erasable TypeScript only: the helper and the offline checks load this file straight with `node` (no enums, no parameter properties).

/** Text styles on a run of cells. */
export const FLAG = { bold: 1, dim: 2, italic: 4, underline: 8, inverse: 16, strike: 32, hidden: 64 } as const;

/** A colour: null is the terminal's own, a number is a palette colour (0 to 255), a string is '#rrggbb'. */
export type Colour = number | string | null;
/**
 * A stretch of cells that look the same: its text, foreground, background and FLAG bits, the column it starts in and how many cells
 * it covers (a wide character covers two). A run of plain keyboard text may be long; anything else is one character on its own, so a
 * page can put every run exactly where the terminal has it, whatever width its own font gives the symbols.
 */
export type Run = [text: string, fg: Colour, bg: Colour, flags: number, col: number, cells: number];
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

/**
 * The helper's version. It names the package the site serves (inframe-terminal-<version>.tgz), which is also what the Terminal tab
 * tells the host to run, so a host who runs the command again gets the helper this page was built for. Change it whenever the
 * helper or the messages below change in a way an older copy would not understand. The helper says its version in `hi`.
 */
export const HELPER_VERSION = '0.2.0';

/** The size of the shared terminal when the host does not choose one: wide enough for a coding agent's boxes and tables. */
export const DEFAULT_COLS = 100;
export const DEFAULT_ROWS = 30;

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

/** From the helper to the host's page. */
export type ServerMessage =
  | { t: 'hi'; v?: string; cols: number; rows: number }
  | { t: 'screen'; rows: Row[]; cur: Cursor; modes: Modes }
  | { t: 'rows'; rows: [number, Row][]; cur: Cursor; modes: Modes }
  | { t: 'end'; reason: string };

/** From the host's page to the helper. */
export type ClientMessage = { t: 'key'; d: string } | { t: 'paste'; d: string };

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
