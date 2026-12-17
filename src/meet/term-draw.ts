// The terminal's screen as a picture, for the card in the video. `layoutTerminal` is pure: it turns the screen's lines of runs
// (term-protocol.ts) into a list of drawing steps, with every run put at its own column, so the offline checks can test where
// everything lands without a canvas. `paintLayout` carries the steps out on a canvas.
//
// Why by column: the helper tells each run where it starts, and anything that is not plain keyboard text (box lines, symbols, emoji,
// wide characters) is a run of one character. Drawing a whole line as one string would let a symbol drawn a different width by
// the font push the rest of the line out of line.
//
// Erasable TypeScript only: the offline checks load this file with `node`.

import { cssColour, FLAG } from './term-protocol.ts';
import type { Cursor, Row } from './term-protocol.ts';

export const DEFAULT_FG = '#e8eaed';
export const DEFAULT_BG = '#0e0f11';
const CURSOR = '#8ab4f8';
export const TERMINAL_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
/** The size the screen is drawn at, in pixels; the card is then scaled to the size it has in the video. */
export const DRAW_FONT = 24;
const LINE_HEIGHT = 1.3;

/** One character cell in the drawing: its size, the font size and where the text's baseline sits in it. */
export interface Cell {
  w: number;
  h: number;
  font: number;
  base: number;
}

/** A cell for a font whose characters advance by `advance` pixels. */
export function cellFor(advance: number, font: number = DRAW_FONT): Cell {
  const h = Math.round(font * LINE_HEIGHT);
  return { w: advance, h, font, base: Math.round((h - font) / 2 + font * 0.8) };
}

export type Op =
  | { k: 'fill'; x: number; y: number; w: number; h: number; c: string }
  | { k: 'text'; x: number; y: number; s: string; c: string; bold: boolean; italic: boolean; dim: boolean };

export interface Layout {
  width: number;
  height: number;
  ops: Op[];
}

/** The drawing steps for a screen, in order: backgrounds and text run by run, then lines under or through text, then the cursor. */
export function layoutTerminal(lines: Row[], cols: number, rows: number, cur: Cursor, cell: Cell): Layout {
  const ops: Op[] = [];
  const late: Op[] = [];
  for (let y = 0; y < rows; y++) {
    const top = y * cell.h;
    let next = 0; // where a run goes when an older helper did not say: after the one before it
    for (const run of lines[y] ?? []) {
      const [text, fgIn, bgIn, flags] = run;
      const col = typeof run[4] === 'number' ? run[4] : next;
      const cells = typeof run[5] === 'number' ? run[5] : text.length;
      next = col + cells;
      let fg = cssColour(fgIn) ?? DEFAULT_FG;
      let bg = cssColour(bgIn);
      if (flags & FLAG.inverse) {
        const was = fg;
        fg = bg ?? DEFAULT_BG;
        bg = was;
      }
      const x = col * cell.w;
      const w = cells * cell.w;
      if (bg) ops.push({ k: 'fill', x, y: top, w, h: cell.h, c: bg });
      if (!(flags & FLAG.hidden) && text.trim() !== '') {
        ops.push({ k: 'text', x, y: top + cell.base, s: text, c: fg, bold: !!(flags & FLAG.bold), italic: !!(flags & FLAG.italic), dim: !!(flags & FLAG.dim) });
      }
      if (flags & FLAG.underline) late.push({ k: 'fill', x, y: top + cell.h - 3, w, h: 2, c: fg });
      if (flags & FLAG.strike) late.push({ k: 'fill', x, y: top + Math.round(cell.h * 0.55), w, h: 2, c: fg });
    }
  }
  ops.push(...late);
  // a bar at the left of the cell the cursor is on: it does not hide the character under it
  if (cur.visible && cur.x >= 0 && cur.x < cols && cur.y >= 0 && cur.y < rows) ops.push({ k: 'fill', x: cur.x * cell.w, y: cur.y * cell.h, w: 3, h: cell.h, c: CURSOR });
  return { width: Math.ceil(cols * cell.w), height: rows * cell.h, ops };
}

/** Carries the steps out: the whole picture on the terminal's own background, then each step. */
export function paintLayout(ctx: OffscreenCanvasRenderingContext2D, layout: Layout, cell: Cell): void {
  ctx.globalAlpha = 1;
  ctx.fillStyle = DEFAULT_BG;
  ctx.fillRect(0, 0, layout.width, layout.height);
  ctx.textBaseline = 'alphabetic';
  for (const op of layout.ops) {
    if (op.k === 'text') {
      ctx.font = `${op.italic ? 'italic ' : ''}${op.bold ? '700' : '400'} ${cell.font}px ${TERMINAL_FONT}`;
      ctx.globalAlpha = op.dim ? 0.6 : 1;
      ctx.fillStyle = op.c;
      ctx.fillText(op.s, op.x, op.y);
    } else {
      ctx.globalAlpha = 1;
      ctx.fillStyle = op.c;
      ctx.fillRect(op.x, op.y, op.w, op.h);
    }
  }
  ctx.globalAlpha = 1;
}

/** How far one character advances in the terminal's font at `font` pixels (the font is monospaced), measured on this browser. */
export function measureAdvance(ctx: OffscreenCanvasRenderingContext2D, font: number = DRAW_FONT): number {
  ctx.font = `400 ${font}px ${TERMINAL_FONT}`;
  const w = ctx.measureText('MMMMMMMMMM').width / 10;
  return w > font * 0.3 && w < font ? w : font * 0.6;
}
