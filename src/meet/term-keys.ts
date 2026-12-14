// A key pressed on the Terminal tab, as the bytes a terminal program expects (what a real terminal sends). Pure: the tab calls it
// from its keydown handler and sends the result to the helper. Returns null for a key that is not the terminal's (a lone Shift or
// Control, a ⌘ shortcut, a composing input method): the page then leaves it alone.
//
// Erasable TypeScript only (the offline checks load it with `node`).

export interface KeyLike {
  key: string;
  /** The physical key ('KeyB'): on a Mac, Option+B makes e.key a symbol, so Alt combinations go by this. */
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
}

const CURSOR: Record<string, string> = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' };
const TILDE: Record<string, number> = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6 };
const FUNCTION_KEYS: Record<string, string> = {
  F1: '\x1bOP', F2: '\x1bOQ', F3: '\x1bOR', F4: '\x1bOS', F5: '\x1b[15~', F6: '\x1b[17~', F7: '\x1b[18~', F8: '\x1b[19~', F9: '\x1b[20~', F10: '\x1b[21~', F11: '\x1b[23~', F12: '\x1b[24~',
};

export function keyData(e: KeyLike, appCursor = false): string | null {
  if (e.metaKey || e.isComposing || e.key === 'Dead' || e.key === 'Process') return null;
  const k = e.key;
  const mod = 1 + (e.shiftKey ? 1 : 0) + (e.altKey ? 2 : 0) + (e.ctrlKey ? 4 : 0);
  const cursor = CURSOR[k];
  if (cursor) return mod === 1 ? (appCursor ? '\x1bO' : '\x1b[') + cursor : `\x1b[1;${mod}${cursor}`;
  const tilde = TILDE[k];
  if (tilde) return mod === 1 ? `\x1b[${tilde}~` : `\x1b[${tilde};${mod}~`;
  const fn = FUNCTION_KEYS[k];
  if (fn) return fn;
  switch (k) {
    case 'Enter':
      return e.altKey ? '\x1b\r' : e.shiftKey || e.ctrlKey ? '\n' : '\r';
    case 'Backspace':
      return e.ctrlKey ? '\x08' : e.altKey ? '\x1b\x7f' : '\x7f';
    case 'Tab':
      return e.shiftKey ? '\x1b[Z' : '\t';
    case 'Escape':
      return '\x1b';
  }
  if ([...k].length !== 1) return null; // Shift, Control, CapsLock, media keys...
  if (e.ctrlKey && !e.altKey) {
    const c = k.toLowerCase();
    if (c >= 'a' && c <= 'z') return String.fromCharCode(c.charCodeAt(0) - 96);
    if (k === ' ' || k === '@') return '\x00';
    if (k === '[') return '\x1b';
    if (k === '\\') return '\x1c';
    if (k === ']') return '\x1d';
    if (k === '^') return '\x1e';
    if (k === '_' || k === '/') return '\x1f';
    return null;
  }
  if (e.altKey) {
    const m = /^Key([A-Z])$/.exec(e.code ?? '');
    const d = /^Digit(\d)$/.exec(e.code ?? '');
    const base = m ? (e.shiftKey ? m[1] : m[1].toLowerCase()) : d ? d[1] : k;
    return '\x1b' + base;
  }
  return k;
}
