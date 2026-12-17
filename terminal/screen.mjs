// The shared terminal's screen. The program runs in one real terminal (host.mjs); this keeps what that terminal is showing, as
// lines of coloured text, and says what changed since the last time it was asked. The pages draw those lines; they never run a
// terminal of their own, so everyone sees exactly the same screen, and someone who joins late gets the whole screen at once.
import xterm from '@xterm/headless';
import { FLAG } from '../src/meet/term-protocol.ts';

const { Terminal } = xterm;

const rgb = (n) => '#' + n.toString(16).padStart(6, '0');

/** Plain keyboard characters only: the one kind of text whose width in the page's font is the same as in the terminal's grid. */
const plain = (ch) => ch.length === 1 && ch >= ' ' && ch <= '~';

/**
 * One line of the screen as runs of cells that look the same: [text, fg, bg, flags, column it starts in, cells it covers].
 * The column is what lets a page draw each run exactly where the terminal has it. Anything that is not plain keyboard text (box
 * lines, symbols, emoji, accented letters, wide characters) is a run of its own, one character, because the page's font may draw
 * it a different width and the text after it would drift out of line.
 */
export function encodeLine(line, cols, scratch) {
  const runs = [];
  let run = null;
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x, scratch);
    if (!cell) break;
    const width = cell.getWidth();
    if (width === 0) continue; // the second half of a wide character
    const ch = cell.getChars() || ' ';
    const fg = cell.isFgDefault() ? null : cell.isFgRGB() ? rgb(cell.getFgColor()) : cell.getFgColor();
    const bg = cell.isBgDefault() ? null : cell.isBgRGB() ? rgb(cell.getBgColor()) : cell.getBgColor();
    const flags =
      (cell.isBold() ? FLAG.bold : 0) | (cell.isDim() ? FLAG.dim : 0) | (cell.isItalic() ? FLAG.italic : 0) | (cell.isUnderline() ? FLAG.underline : 0) |
      (cell.isInverse() ? FLAG.inverse : 0) | (cell.isStrikethrough() ? FLAG.strike : 0) | (cell.isInvisible() ? FLAG.hidden : 0);
    const ascii = plain(ch) && width === 1;
    if (run && run.ascii && ascii && run[1] === fg && run[2] === bg && run[3] === flags) {
      run[0] += ch;
      run[5] += 1;
    } else {
      run = [ch, fg, bg, flags, x, width];
      Object.defineProperty(run, 'ascii', { value: ascii, enumerable: false, writable: true }); // not sent: it only guides the next cell
      runs.push(run);
    }
  }
  // spaces after the last word cost nothing to leave out, unless they show (a background, an underline or an inverse block)
  while (runs.length) {
    const last = runs[runs.length - 1];
    if (last[2] !== null || last[3] & (FLAG.underline | FLAG.inverse | FLAG.strike)) break;
    const trimmed = last[0].trimEnd();
    if (trimmed) {
      if (last.ascii) last[5] = trimmed.length;
      last[0] = trimmed;
      break;
    }
    runs.pop();
  }
  return runs;
}

export function createScreen(cols, rows) {
  const term = new Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
  // the cursor can be hidden by the program (the terminal's public API does not say), so watch for it
  let cursorVisible = true;
  term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
    if (params.includes(25)) cursorVisible = true;
    return false; // the terminal still does its own part
  });
  term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
    if (params.includes(25)) cursorVisible = false;
    return false;
  });
  const scratch = term.buffer.active.getNullCell();
  let sentRows = []; // the Row of each line as last sent
  let sentKeys = []; // the same as text, to compare
  let sentCursor = null;
  let sentModes = null;

  function now() {
    const buf = term.buffer.active;
    const lines = [];
    for (let y = 0; y < rows; y++) {
      const line = buf.getLine(buf.baseY + y);
      lines.push(line ? encodeLine(line, cols, scratch) : []);
    }
    const cur = { x: Math.min(buf.cursorX, cols - 1), y: Math.min(buf.cursorY, rows - 1), visible: cursorVisible };
    const m = term.modes;
    return { lines, cur, modes: { appCursor: m.applicationCursorKeysMode, paste: m.bracketedPasteMode } };
  }

  return {
    term,
    /** Feeds what the program printed; `done` is called when it has been drawn. */
    write(data, done) {
      term.write(data, done);
    },
    /** True while the program is in the middle of a redraw it asked to be shown whole. */
    synchronized: () => Boolean(term.modes.synchronizedOutputMode),
    /** The whole screen as last sent (for someone who has just joined). */
    full() {
      return { rows: sentRows.slice(), cur: sentCursor ?? { x: 0, y: 0, visible: true }, modes: sentModes ?? { appCursor: false, paste: false } };
    },
    /** What changed since the last call, or null when nothing did. The first call sends every line. */
    changes() {
      const n = now();
      const changed = [];
      const keys = n.lines.map((l) => JSON.stringify(l));
      for (let y = 0; y < rows; y++) if (keys[y] !== sentKeys[y]) changed.push([y, n.lines[y]]);
      const cursorKey = JSON.stringify(n.cur);
      const modesKey = JSON.stringify(n.modes);
      const same = !changed.length && cursorKey === JSON.stringify(sentCursor) && modesKey === JSON.stringify(sentModes);
      sentRows = n.lines;
      sentKeys = keys;
      sentCursor = n.cur;
      sentModes = n.modes;
      return same ? null : { rows: changed, cur: n.cur, modes: n.modes };
    },
    /** Text of the screen, for tests and logs. */
    text() {
      const buf = term.buffer.active;
      const out = [];
      for (let y = 0; y < rows; y++) out.push(buf.getLine(buf.baseY + y)?.translateToString(true) ?? '');
      return out;
    },
    dispose() {
      term.dispose();
    },
  };
}
