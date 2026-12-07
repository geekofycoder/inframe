// Painting DrawingML shapes, pictures, tables and text, for slides (PowerPoint) and shapes on sheets (Excel). Sizes are in the
// slide's pixels; the caller has already scaled the canvas. Geometry covers the shapes decks use most (boxes, rounded boxes,
// ellipses, triangles, diamonds, arrows, chevrons, lines and connectors); others are drawn as their bounding box.

import { fillTextScaled, fontFor, measureScaled } from './fonts.ts';
import type { Ctx } from './fonts.ts';
import type { Drawing, LineStyle, Paint, Rect, Slide, TextBody, TextRun, Turn } from './types.ts';

const PT = 96 / 72;

type ShapeDrawing = Extract<Drawing, { kind: 'shape' }>;
type PictureDrawing = Extract<Drawing, { kind: 'picture' }>;
type TableDrawing = Extract<Drawing, { kind: 'table' }>;

const LINES = new Set(['line', 'straightConnector1', 'bentConnector2', 'bentConnector3', 'bentConnector4', 'bentConnector5', 'curvedConnector2', 'curvedConnector3', 'curvedConnector4', 'curvedConnector5', 'lineInv']);

/** Moves the canvas so a shape's box is at (0, 0), turned and mirrored about its middle. Returns a function that undoes the mirror only. */
function enter(ctx: Ctx, r: Rect, turn: Turn): void {
  ctx.translate(r.x + r.w / 2, r.y + r.h / 2);
  if (turn.rotation) ctx.rotate((turn.rotation * Math.PI) / 180);
  ctx.scale(turn.flipH ? -1 : 1, turn.flipV ? -1 : 1);
  ctx.translate(-r.w / 2, -r.h / 2);
}

function setPaint(ctx: Ctx, p: Paint, w: number, h: number): boolean {
  if (p.gradient && p.gradient.stops.length) {
    const a = (p.gradient.angle * Math.PI) / 180;
    const cx = w / 2;
    const cy = h / 2;
    const half = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h) / 2;
    const g = ctx.createLinearGradient(cx - Math.cos(a) * half, cy - Math.sin(a) * half, cx + Math.cos(a) * half, cy + Math.sin(a) * half);
    for (const s of p.gradient.stops) g.addColorStop(Math.max(0, Math.min(1, s.pos)), s.color);
    ctx.fillStyle = g;
    return true;
  }
  if (p.color) {
    ctx.fillStyle = p.color;
    return true;
  }
  return false;
}

function setLine(ctx: Ctx, l: LineStyle): void {
  ctx.strokeStyle = l.color;
  ctx.lineWidth = l.width;
  ctx.setLineDash(l.dash ? l.dash.map((d) => d * l.width) : []);
  ctx.lineJoin = 'round';
  ctx.lineCap = l.dash ? 'butt' : 'round';
}

/** The outline of a geometry in a w x h box, as a path on the canvas. */
function geometryPath(ctx: Ctx, g: string, w: number, h: number, adj: number[]): void {
  const m = Math.min(w, h);
  const a = (i: number, d: number): number => (adj[i] ?? d) / 100000;
  ctx.beginPath();
  switch (g) {
    case 'roundRect':
    case 'flowChartAlternateProcess':
      ctx.roundRect(0, 0, w, h, Math.min(m / 2, m * a(0, 16667)));
      break;
    case 'flowChartTerminator':
      ctx.roundRect(0, 0, w, h, h / 2);
      break;
    case 'round2SameRect': {
      const r = Math.min(m / 2, m * a(0, 16667));
      ctx.roundRect(0, 0, w, h, [r, r, 0, 0]);
      break;
    }
    case 'ellipse':
    case 'flowChartConnector':
      ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      break;
    case 'triangle': {
      const apex = w * a(0, 50000);
      ctx.moveTo(apex, 0);
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      break;
    }
    case 'rtTriangle':
      ctx.moveTo(0, 0);
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      break;
    case 'diamond':
    case 'flowChartDecision':
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w / 2, h);
      ctx.lineTo(0, h / 2);
      ctx.closePath();
      break;
    case 'parallelogram': {
      const o = m * a(0, 25000);
      ctx.moveTo(o, 0);
      ctx.lineTo(w, 0);
      ctx.lineTo(w - o, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      break;
    }
    case 'trapezoid': {
      const o = m * a(0, 25000);
      ctx.moveTo(o, 0);
      ctx.lineTo(w - o, 0);
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      break;
    }
    case 'homePlate': {
      const d = m * a(0, 50000);
      ctx.moveTo(0, 0);
      ctx.lineTo(w - d, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w - d, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      break;
    }
    case 'chevron': {
      const d = m * a(0, 50000);
      ctx.moveTo(0, 0);
      ctx.lineTo(w - d, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w - d, h);
      ctx.lineTo(0, h);
      ctx.lineTo(d, h / 2);
      ctx.closePath();
      break;
    }
    case 'rightArrow':
    case 'leftArrow': {
      const shaft = h * a(0, 50000);
      const head = Math.min(w, m * a(1, 50000));
      const y0 = (h - shaft) / 2;
      const pts: [number, number][] = [[0, y0], [w - head, y0], [w - head, 0], [w, h / 2], [w - head, h], [w - head, y0 + shaft], [0, y0 + shaft]];
      pts.forEach(([x, y], i) => {
        const px = g === 'leftArrow' ? w - x : x;
        if (i) ctx.lineTo(px, y);
        else ctx.moveTo(px, y);
      });
      ctx.closePath();
      break;
    }
    case 'upArrow':
    case 'downArrow': {
      const shaft = w * a(0, 50000);
      const head = Math.min(h, m * a(1, 50000));
      const x0 = (w - shaft) / 2;
      const pts: [number, number][] = [[x0, h], [x0, head], [0, head], [w / 2, 0], [w, head], [x0 + shaft, head], [x0 + shaft, h]];
      pts.forEach(([x, y], i) => {
        const py = g === 'downArrow' ? h - y : y;
        if (i) ctx.lineTo(x, py);
        else ctx.moveTo(x, py);
      });
      ctx.closePath();
      break;
    }
    case 'bentConnector2':
      ctx.moveTo(0, 0);
      ctx.lineTo(w, 0);
      ctx.lineTo(w, h);
      break;
    case 'bentConnector3':
    case 'bentConnector4':
    case 'bentConnector5': {
      const x = w * a(0, 50000);
      ctx.moveTo(0, 0);
      ctx.lineTo(x, 0);
      ctx.lineTo(x, h);
      ctx.lineTo(w, h);
      break;
    }
    case 'curvedConnector2':
    case 'curvedConnector3':
    case 'curvedConnector4':
    case 'curvedConnector5':
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(w / 2, 0, w / 2, h, w, h);
      break;
    case 'line':
    case 'straightConnector1':
      ctx.moveTo(0, 0);
      ctx.lineTo(w, h);
      break;
    case 'lineInv':
      ctx.moveTo(0, h);
      ctx.lineTo(w, 0);
      break;
    default:
      ctx.rect(0, 0, w, h);
  }
}

/** An arrowhead at (x, y), pointing along the direction from (fx, fy). */
function arrowhead(ctx: Ctx, kind: string, fx: number, fy: number, x: number, y: number, l: LineStyle): void {
  const a = Math.atan2(y - fy, x - fx);
  const size = Math.max(6, l.width * 3.2);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  ctx.setLineDash([]);
  ctx.fillStyle = l.color;
  ctx.beginPath();
  if (kind === 'oval') {
    ctx.ellipse(0, 0, size / 2.2, size / 2.2, 0, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'diamond') {
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(0, size / 2.4);
    ctx.lineTo(-size / 2, 0);
    ctx.lineTo(0, -size / 2.4);
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'arrow') {
    ctx.lineWidth = l.width;
    ctx.strokeStyle = l.color;
    ctx.moveTo(-size, -size / 2);
    ctx.lineTo(0, 0);
    ctx.lineTo(-size, size / 2);
    ctx.stroke();
  } else {
    ctx.moveTo(l.width * 0.5, 0);
    ctx.lineTo(-size, -size / 2);
    ctx.lineTo(kind === 'stealth' ? -size * 0.7 : -size, 0);
    ctx.lineTo(-size, size / 2);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

export function drawShape(ctx: Ctx, d: ShapeDrawing): void {
  const r = d.rect;
  ctx.save();
  enter(ctx, r, d.turn);
  const isLine = LINES.has(d.geometry);
  geometryPath(ctx, d.geometry, r.w, r.h, d.adj);
  if (!isLine && setPaint(ctx, d.paint, r.w, r.h)) ctx.fill();
  if (d.line) {
    setLine(ctx, d.line);
    ctx.stroke();
    if (isLine && (d.line.head || d.line.tail)) {
      // the ends of the line, in the shape's own (turned and mirrored) space
      const bent = d.geometry.startsWith('bent');
      const ax = d.geometry === 'lineInv' ? 0 : 0;
      const ay = d.geometry === 'lineInv' ? r.h : 0;
      const bx = d.geometry === 'lineInv' ? r.w : r.w;
      const by = d.geometry === 'lineInv' ? 0 : r.h;
      if (d.line.head) arrowhead(ctx, d.line.head, bent ? ax + 10 : bx, bent ? ay : by, ax, ay, d.line);
      if (d.line.tail) arrowhead(ctx, d.line.tail, bent ? bx - 10 : ax, bent ? by : ay, bx, by, d.line);
    }
  }
  ctx.setLineDash([]);
  // text turns with the shape but is not mirrored
  if (d.text) {
    ctx.scale(d.turn.flipH ? -1 : 1, d.turn.flipV ? -1 : 1);
    ctx.translate(d.turn.flipH ? -r.w : 0, d.turn.flipV ? -r.h : 0);
    drawTextBody(ctx, d.text, { x: 0, y: 0, w: r.w, h: r.h }, false);
  }
  ctx.restore();
}

export function drawPicture(ctx: Ctx, d: PictureDrawing, img: ImageBitmap): void {
  const r = d.rect;
  const [l, t, rr, b] = d.crop ?? [0, 0, 0, 0];
  const sx = img.width * l;
  const sy = img.height * t;
  const sw = Math.max(1, img.width * (1 - l - rr));
  const sh = Math.max(1, img.height * (1 - t - b));
  ctx.save();
  enter(ctx, r, d.turn);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, r.w, r.h);
  ctx.restore();
}

export function drawBackground(ctx: Ctx, slide: Slide, image: ImageBitmap | undefined): void {
  const bg = slide.background;
  ctx.save();
  if (image) {
    ctx.drawImage(image, 0, 0, slide.width, slide.height);
  } else if (bg && setPaint(ctx, bg, slide.width, slide.height)) {
    ctx.fillRect(0, 0, slide.width, slide.height);
  } else {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, slide.width, slide.height);
  }
  ctx.restore();
}

export function drawTable(ctx: Ctx, d: TableDrawing): void {
  const r = d.rect;
  const sumW = d.cols.reduce((s, c) => s + c, 0) || 1;
  const sumH = d.rows.reduce((s, row) => s + row.height, 0) || 1;
  const kx = r.w / sumW;
  const ky = r.h > sumH ? r.h / sumH : 1; // rows are at least as tall as the file says; a taller frame stretches them
  const xs = [r.x];
  for (const c of d.cols) xs.push(xs[xs.length - 1] + c * kx);
  const ys = [r.y];
  for (const row of d.rows) ys.push(ys[ys.length - 1] + row.height * ky);
  const boxes: { cell: TableDrawing['rows'][number]['cells'][number]; box: Rect }[] = [];
  d.rows.forEach((row, ri) => {
    let ci = 0;
    for (const cell of row.cells) {
      if (!cell.hidden) {
        const c1 = Math.min(d.cols.length, ci + Math.max(1, cell.span));
        const r1 = Math.min(d.rows.length, ri + Math.max(1, cell.rowSpan));
        boxes.push({ cell, box: { x: xs[ci], y: ys[ri], w: xs[c1] - xs[ci], h: ys[r1] - ys[ri] } });
      }
      ci++;
    }
  });
  ctx.save();
  for (const { cell, box } of boxes) {
    if (cell.fill) {
      ctx.fillStyle = cell.fill;
      ctx.fillRect(box.x, box.y, box.w + 0.4, box.h + 0.4);
    }
  }
  for (const { cell, box } of boxes) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
    drawTextBody(ctx, cell.text, box, true);
    ctx.restore();
  }
  for (const { cell, box } of boxes) {
    const edge = (l: LineStyle | undefined, x0: number, y0: number, x1: number, y1: number): void => {
      if (!l) return;
      setLine(ctx, l);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    };
    edge(cell.borders.t, box.x, box.y, box.x + box.w, box.y);
    edge(cell.borders.b, box.x, box.y + box.h, box.x + box.w, box.y + box.h);
    edge(cell.borders.l, box.x, box.y, box.x, box.y + box.h);
    edge(cell.borders.r, box.x + box.w, box.y, box.x + box.w, box.y + box.h);
  }
  ctx.setLineDash([]);
  ctx.restore();
}

// ------------------------------------------------------------------ text

interface Piece {
  text: string;
  run: TextRun;
  font: string;
  scaleX: number;
  px: number;
  width: number;
}

interface Line {
  pieces: Piece[];
  width: number;
  /** The largest font on the line, in pixels: the line's height comes from it. */
  px: number;
  x0: number;
  avail: number;
  bullet?: { text: string; font: string; scaleX: number; color: string; x: number };
  align: 'l' | 'ctr' | 'r' | 'just';
  spacing: number;
  spacingPx?: number;
  before: number;
  after: number;
}

/** Draws a text body inside a box. `clipLines` drops lines that fall wholly outside the box (table cells). */
export function drawTextBody(ctx: Ctx, body: TextBody, box: Rect, clipLines: boolean): void {
  const [li, ti, ri, bi] = body.inset;
  const inner = { x: box.x + li, y: box.y + ti, w: Math.max(1, box.w - li - ri), h: Math.max(1, box.h - ti - bi) };
  const scale = body.fontScale || 1;
  const lines: Line[] = [];
  for (const p of body.paragraphs) {
    const first = lines.length;
    const indentFirst = p.marL + p.indent;
    const pieceOf = (run: TextRun, text: string): Piece => {
      const px = run.size * PT * scale;
      const f = fontFor(run.font, px, run.bold, run.italic);
      ctx.font = f.font;
      const shown = run.caps === 'all' ? text.toUpperCase() : text;
      return { text: shown, run, font: f.font, scaleX: f.scaleX, px, width: measureScaled(ctx, shown, f.scaleX) };
    };
    // words, keeping the spaces with the word before them, across runs; "\n" breaks the line
    const tokens: (Piece | 'br')[] = [];
    for (const run of p.runs) {
      if (run.text === '\n') {
        tokens.push('br');
        continue;
      }
      for (const part of run.text.split(/(?<=\s)/u)) if (part) tokens.push(pieceOf(run, part));
    }
    const emptyPx = (p.emptySize || 18) * PT * scale;
    const newLine = (isFirst: boolean): Line => {
      const x0 = isFirst ? Math.max(0, indentFirst) : p.marL;
      return { pieces: [], width: 0, px: 0, x0, avail: inner.w - x0, align: p.align, spacing: p.lineSpacing * (1 - body.spacingReduction), spacingPx: p.lineSpacingPt ? p.lineSpacingPt * PT * scale : undefined, before: 0, after: 0 };
    };
    let line = newLine(true);
    if (p.bullet) {
      const run = p.runs.find((r) => r.text.trim()) ?? p.runs[0];
      const px = (run?.size ?? p.emptySize) * PT * scale * (p.bullet.sizePct || 1);
      const f = fontFor(p.bullet.font ?? run?.font ?? 'Calibri', px, false, false);
      line.bullet = { text: p.bullet.char, font: f.font, scaleX: f.scaleX, color: p.bullet.color ?? run?.color ?? '#000000', x: Math.max(0, indentFirst) };
      if (p.indent >= 0) {
        // no hanging indent: the text starts after the bullet
        ctx.font = f.font;
        const bw = measureScaled(ctx, p.bullet.char + ' ', f.scaleX);
        line.x0 += bw;
        line.avail -= bw;
      } else {
        line.x0 = p.marL;
        line.avail = inner.w - p.marL;
      }
    }
    for (const tk of tokens) {
      if (tk === 'br') {
        if (!line.px) line.px = emptyPx;
        lines.push(line);
        line = newLine(false);
        continue;
      }
      const trimmed = tk.text.replace(/\s+$/u, '');
      ctx.font = tk.font;
      const trimmedW = measureScaled(ctx, trimmed, tk.scaleX);
      if (body.wrap && line.pieces.length && line.width + trimmedW > line.avail + 0.5) {
        lines.push(line);
        line = newLine(false);
      }
      line.pieces.push(tk);
      line.width += tk.width;
      line.px = Math.max(line.px, tk.px);
    }
    if (!line.px) line.px = emptyPx;
    lines.push(line);
    const firstLine = lines[first];
    const lastLine = lines[lines.length - 1];
    if (firstLine && first > 0) firstLine.before = p.spaceBefore * PT * scale;
    if (lastLine) lastLine.after = p.spaceAfter * PT * scale;
  }
  // heights: a line is 1.2 times its largest font, times the paragraph's spacing (or the spacing in points)
  const heightOf = (l: Line): number => (l.spacingPx ?? l.px * 1.2 * l.spacing);
  const total = lines.reduce((s, l) => s + l.before + heightOf(l) + l.after, 0);
  let y = body.anchor === 'ctr' ? inner.y + (inner.h - total) / 2 : body.anchor === 'b' ? inner.y + inner.h - total : inner.y;
  ctx.save();
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  for (const l of lines) {
    y += l.before;
    const h = heightOf(l);
    const baseline = y + h - (h - l.px) / 2 - l.px * 0.22;
    if (!clipLines || (y < box.y + box.h && y + h > box.y)) {
      const textW = l.pieces.reduce((s, p, i) => s + (i === l.pieces.length - 1 ? measureTrimmed(ctx, p) : p.width), 0);
      let x = inner.x + l.x0;
      if (l.align === 'ctr') x = inner.x + l.x0 + (l.avail - textW) / 2;
      else if (l.align === 'r') x = inner.x + l.x0 + l.avail - textW;
      if (l.bullet) {
        ctx.font = l.bullet.font;
        ctx.fillStyle = l.bullet.color;
        fillTextScaled(ctx, l.bullet.text, inner.x + l.bullet.x, baseline, l.bullet.scaleX);
      }
      for (const p of l.pieces) {
        ctx.font = p.font;
        ctx.fillStyle = p.run.color;
        fillTextScaled(ctx, p.text, x, baseline, p.scaleX);
        if (p.run.underline || p.run.strike) {
          const w = measureTrimmed(ctx, p);
          ctx.fillRect(x, p.run.underline ? baseline + p.px * 0.1 : baseline - p.px * 0.3, w, Math.max(1, p.px / 15));
        }
        x += p.width;
      }
    }
    y += h + l.after;
  }
  ctx.restore();
}

function measureTrimmed(ctx: Ctx, p: Piece): number {
  ctx.font = p.font;
  return measureScaled(ctx, p.text.replace(/\s+$/u, ''), p.scaleX);
}
