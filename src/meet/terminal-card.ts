// The terminal as a card source for the deck (deck.ts): the screen the Terminal tab holds, drawn onto a canvas that the card paints
// from, like the shared window's picture or a pasted one. It is drawn again only when the screen has changed and a frame asks for it.

import { cellFor, layoutTerminal, measureAdvance, paintLayout } from './term-draw.ts';
import type { Cell } from './term-draw.ts';
import type { TermState } from './term-client.ts';

export interface TerminalInfo {
  /** There is a screen to put in the video. */
  ready: boolean;
  cols: number;
  rows: number;
}

export class TerminalCard {
  private state: TermState | null = null;
  private dirty = true;
  private canvas: OffscreenCanvas | null = null;
  private cell: Cell | null = null;

  /** The tab's screen (the same object it keeps up to date), or null when there is none. Call it on every change. */
  feed(state: TermState | null): void {
    this.state = state;
    this.dirty = true;
  }

  /** A screen has arrived and the helper is still there: it can be shown. */
  ready(): boolean {
    const s = this.state;
    return !!s && s.status === 'live' && s.seen && s.cols > 0 && s.rows > 0;
  }

  /** The picture, drawn again first if the screen has changed. Null when there is nothing to show. */
  get source(): OffscreenCanvas | null {
    this.paint();
    return this.ready() ? this.canvas : null;
  }
  get width(): number {
    this.paint();
    return this.ready() ? (this.canvas?.width ?? 0) : 0;
  }
  get height(): number {
    this.paint();
    return this.ready() ? (this.canvas?.height ?? 0) : 0;
  }

  info(): TerminalInfo {
    const s = this.state;
    return { ready: this.ready(), cols: s?.cols ?? 0, rows: s?.rows ?? 0 };
  }

  private paint(): void {
    const s = this.state;
    if (!this.dirty || !s || !this.ready()) return;
    if (!this.canvas) this.canvas = new OffscreenCanvas(16, 16);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    if (!this.cell) this.cell = cellFor(measureAdvance(ctx));
    const layout = layoutTerminal(s.lines, s.cols, s.rows, s.cur, this.cell);
    if (this.canvas.width !== layout.width || this.canvas.height !== layout.height) {
      this.canvas.width = layout.width; // resizing clears it, and the context forgets its settings
      this.canvas.height = layout.height;
    }
    paintLayout(ctx, layout, this.cell);
    this.dirty = false;
  }
}
