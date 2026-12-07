// Paints a slide (one sheet) the way Excel shows it at 100% zoom: gridlines if the sheet shows them, fills, borders, text with
// Excel's alignment and overflow rules, then pictures, charts and shapes on top. The result is one picture per slide, made once
// when the file is opened; the video only ever copies parts of it.

import { drawChart } from './draw-chart.ts';
import { drawBackground, drawPicture, drawShape, drawTable } from './draw-shapes.ts';
import { fillTextScaled, fontFor, measureScaled } from './fonts.ts';
import type { Ctx } from './fonts.ts';
import type { BorderEdge, Cell, Drawing, Merge, Rect, Slide } from './types.ts';

const PT = 96 / 72;

/** How big a slide picture can be: about 16 million pixels, at most twice Excel's size, at most 8192 on a side. */
export function slideScale(slide: Slide, maxPixels = 16_000_000): number {
  const s = Math.min(2.5, Math.sqrt(maxPixels / Math.max(1, slide.width * slide.height)), 8192 / slide.width, 8192 / slide.height);
  return Math.max(0.25, s);
}

/** Decodes the pictures on a slide (and its background picture, keyed by the slide). Pictures that fail to decode are left out. */
export async function decodePictures(slide: Slide): Promise<Map<object, ImageBitmap>> {
  const out = new Map<object, ImageBitmap>();
  const decode = async (key: object, image: { bytes: Uint8Array; type: string }): Promise<void> => {
    try {
      const buf = new ArrayBuffer(image.bytes.byteLength);
      new Uint8Array(buf).set(image.bytes);
      out.set(key, await createImageBitmap(new Blob([buf], { type: image.type })));
    } catch {
      // an image the browser cannot read: left out
    }
  };
  const jobs = slide.drawings.map((d) => (d.kind === 'picture' ? decode(d, d.image) : Promise.resolve()));
  if (slide.background?.image) jobs.push(decode(slide, slide.background.image));
  await Promise.all(jobs);
  return out;
}

/** Draws the slide onto a canvas of size (width*scale, height*scale). */
export function drawSlide(ctx: Ctx, slide: Slide, scale: number, pictures: Map<object, ImageBitmap>): void {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, slide.width, slide.height);
  if (slide.kind === 'slide') drawBackground(ctx, slide, pictures.get(slide));
  if (slide.kind === 'worksheet') {
    const mergeAt = mergeIndex(slide.merges);
    if (slide.gridLines) drawGrid(ctx, slide, scale);
    drawFills(ctx, slide, mergeAt);
    drawBorders(ctx, slide, mergeAt, scale);
    drawTexts(ctx, slide, mergeAt);
  }
  for (const d of slide.drawings) {
    ctx.save();
    try {
      if (d.kind === 'picture') {
        const img = pictures.get(d);
        if (img) drawPicture(ctx, d, img);
      } else if (d.kind === 'chart') {
        drawChart(ctx, d.chart, d.rect);
      } else if (d.kind === 'table') {
        drawTable(ctx, d);
      } else {
        drawShape(ctx, d);
      }
    } catch (error) {
      console.warn('[Hand globe] A drawing on the slide could not be drawn.', error);
    }
    ctx.restore();
  }
  ctx.restore();
}

/** A map from cell position to the merged range it belongs to. */
function mergeIndex(merges: Merge[]): Map<number, Merge> {
  const m = new Map<number, Merge>();
  for (const r of merges) {
    if ((r.r1 - r.r0 + 1) * (r.c1 - r.c0 + 1) > 20000) continue;
    for (let y = r.r0; y <= r.r1; y++) for (let x = r.c0; x <= r.c1; x++) m.set(y * 16384 + x, r);
  }
  return m;
}

function cellRect(slide: Slide, r0: number, c0: number, r1 = r0, c1 = c0): Rect {
  const cx = slide.colX;
  const ry = slide.rowY;
  const x0 = cx[Math.min(c0, cx.length - 1)];
  const x1 = cx[Math.min(c1 + 1, cx.length - 1)];
  const y0 = ry[Math.min(r0, ry.length - 1)];
  const y1 = ry[Math.min(r1 + 1, ry.length - 1)];
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function drawGrid(ctx: Ctx, slide: Slide, scale: number): void {
  ctx.strokeStyle = '#E1E3E6';
  ctx.lineWidth = Math.max(1 / scale, 0.75);
  ctx.beginPath();
  for (const x of slide.colX) {
    ctx.moveTo(x + 0.5 / scale, 0);
    ctx.lineTo(x + 0.5 / scale, slide.height);
  }
  for (const y of slide.rowY) {
    ctx.moveTo(0, y + 0.5 / scale);
    ctx.lineTo(slide.width, y + 0.5 / scale);
  }
  ctx.stroke();
}

function drawFills(ctx: Ctx, slide: Slide, mergeAt: Map<number, Merge>): void {
  const rows = slide.rowY.length - 1;
  const cols = slide.colX.length - 1;
  for (let r = 0; r < rows; r++) {
    const line = slide.backgrounds[r] ?? [];
    let c = 0;
    while (c < cols) {
      const fill = line[c];
      let end = c;
      while (end + 1 < cols && line[end + 1] === fill) end++;
      if (fill) {
        ctx.fillStyle = fill;
        const a = cellRect(slide, r, c, r, end);
        ctx.fillRect(a.x, a.y, a.w + 0.4, a.h + 0.4); // a hair of overlap, so neighbouring fills leave no seam when scaled
      }
      c = end + 1;
    }
  }
  // a merged range without a fill still hides the gridlines inside it
  if (slide.gridLines) {
    ctx.fillStyle = '#FFFFFF';
    for (const m of slide.merges) {
      if (slide.backgrounds[m.r0]?.[m.c0]) continue;
      const a = cellRect(slide, m.r0, m.c0, m.r1, m.c1);
      ctx.fillRect(a.x + 1, a.y + 1, a.w - 1, a.h - 1);
    }
  }
  void mergeAt;
}

const DASHES: Record<string, number[]> = {
  dotted: [1, 1.5], dashed: [3, 2], hair: [1, 1], mediumDashed: [6, 3], dashDot: [5, 2, 1, 2], mediumDashDot: [7, 3, 2, 3],
  dashDotDot: [5, 2, 1, 2, 1, 2], mediumDashDotDot: [7, 3, 2, 3, 2, 3], slantDashDot: [7, 3, 2, 3],
};

function edgeWidth(style: string): number {
  if (style === 'medium' || style.startsWith('medium') || style === 'slantDashDot') return 2;
  if (style === 'thick') return 3;
  if (style === 'hair') return 0.75;
  return 1;
}

function drawBorders(ctx: Ctx, slide: Slide, mergeAt: Map<number, Merge>, scale: number): void {
  const line = (e: BorderEdge, x0: number, y0: number, x1: number, y1: number): void => {
    ctx.strokeStyle = e.color;
    ctx.setLineDash(DASHES[e.style] ?? []);
    if (e.style === 'double') {
      ctx.lineWidth = 1;
      const dx = y0 === y1 ? 0 : 1;
      const dy = y0 === y1 ? 1 : 0;
      ctx.beginPath();
      ctx.moveTo(x0 - dx, y0 - dy);
      ctx.lineTo(x1 - dx, y1 - dy);
      ctx.moveTo(x0 + dx, y0 + dy);
      ctx.lineTo(x1 + dx, y1 + dy);
      ctx.stroke();
      return;
    }
    ctx.lineWidth = Math.max(edgeWidth(e.style), 1 / scale);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  };
  for (const cell of slide.cells) {
    const b = cell.style.border;
    if (!b.top && !b.bottom && !b.left && !b.right) continue;
    const m = mergeAt.get(cell.row * 16384 + cell.col);
    const a = cellRect(slide, cell.row, cell.col);
    // inside a merged range only the edges on its outline are drawn
    if (b.top && (!m || cell.row === m.r0)) line(b.top, a.x, a.y, a.x + a.w, a.y);
    if (b.bottom && (!m || cell.row === m.r1)) line(b.bottom, a.x, a.y + a.h, a.x + a.w, a.y + a.h);
    if (b.left && (!m || cell.col === m.c0)) line(b.left, a.x, a.y, a.x, a.y + a.h);
    if (b.right && (!m || cell.col === m.c1)) line(b.right, a.x + a.w, a.y, a.x + a.w, a.y + a.h);
  }
  ctx.setLineDash([]);
}

function drawTexts(ctx: Ctx, slide: Slide, mergeAt: Map<number, Merge>): void {
  const occupied = new Set<number>();
  for (const c of slide.cells) if (c.text) occupied.add(c.row * 16384 + c.col);
  for (const m of slide.merges) for (let r = m.r0; r <= m.r1; r++) for (let c = m.c0; c <= m.c1; c++) if (r !== m.r0 || c !== m.c0) occupied.add(r * 16384 + c);
  const cols = slide.colX.length - 1;
  for (const cell of slide.cells) {
    if (!cell.text) continue;
    const m = mergeAt.get(cell.row * 16384 + cell.col);
    if (m && (cell.row !== m.r0 || cell.col !== m.c0)) continue; // only the top-left cell of a merged range shows
    const box = m ? cellRect(slide, m.r0, m.c0, m.r1, m.c1) : cellRect(slide, cell.row, cell.col);
    if (box.w <= 0 || box.h <= 0) continue;
    drawCellText(ctx, slide, cell, box, !m, occupied, cols);
  }
}

function drawCellText(ctx: Ctx, slide: Slide, cell: Cell, box: Rect, canSpill: boolean, occupied: Set<number>, cols: number): void {
  const st = cell.style;
  const px = st.font.size * PT;
  const f = fontFor(st.font.name, px, st.font.bold, st.font.italic);
  ctx.font = f.font;
  let scaleX = f.scaleX;
  ctx.fillStyle = cell.color ?? st.font.color;
  const isNumber = cell.kind === 'number';
  let h = st.h;
  if (h === 'general') h = isNumber ? 'right' : cell.kind === 'boolean' || cell.kind === 'error' ? 'center' : 'left';
  if (h === 'centerContinuous' || h === 'distributed') h = 'center';
  if (h === 'justify' || h === 'fill') h = 'left';
  const pad = 2.5;
  const indent = st.indent * 9;
  const innerW = Math.max(1, box.w - pad * 2 - indent);

  // text may spill into empty neighbours (strings that are not wrapped); numbers never do
  let clip = { ...box };
  let text = cell.text.replace(/\s+$/u, (s) => (s.includes('\n') ? '' : s));
  let lines = [text];
  if (st.wrap) {
    lines = wrapText(ctx, text, innerW, scaleX);
  } else {
    text = text.replace(/\n/g, ' ');
    lines = [text];
    const width = measureScaled(ctx, text, scaleX);
    if (width > innerW) {
      if (isNumber || st.shrink) {
        // Excel would show ##### for a number too wide for its column; the missing font is the likelier cause here, so squeeze it
        const s = innerW / width;
        if (s >= 0.6) scaleX *= s;
        else lines = ['#'.repeat(Math.max(1, Math.floor(innerW / (px * 0.55))))];
      } else if (canSpill && cell.kind === 'string') {
        let left = box.x;
        let right = box.x + box.w;
        const need = width + pad * 2 + indent;
        if (h === 'left') {
          for (let c = cell.col + 1; c < cols && right - box.x < need && !occupied.has(cell.row * 16384 + c); c++) right = slide.colX[c + 1];
        } else if (h === 'right') {
          for (let c = cell.col - 1; c >= 0 && box.x + box.w - left < need && !occupied.has(cell.row * 16384 + c); c--) left = slide.colX[c];
        } else {
          const extra = (need - box.w) / 2;
          for (let c = cell.col + 1; c < cols && right - (box.x + box.w) < extra && !occupied.has(cell.row * 16384 + c); c++) right = slide.colX[c + 1];
          for (let c = cell.col - 1; c >= 0 && box.x - left < extra && !occupied.has(cell.row * 16384 + c); c--) left = slide.colX[c];
        }
        clip = { x: left, y: box.y, w: right - left, h: box.h };
      }
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.w, clip.h);
  ctx.clip();
  const lineH = px * 1.22;
  const blockH = lineH * lines.length;
  let y: number;
  if (st.v === 'top') y = box.y + 2 + px * 0.95;
  else if (st.v === 'center' || st.v === 'distributed' || st.v === 'justify') y = box.y + (box.h - blockH) / 2 + px * 0.95;
  else y = box.y + box.h - blockH - 2 + px * 0.95;
  // keep wrapped text that is taller than the cell starting at the top, as Excel does
  if (blockH > box.h && st.v !== 'bottom') y = box.y + 2 + px * 0.95;
  ctx.textBaseline = 'alphabetic';
  const rotate = st.rotation > 0 && st.rotation <= 180 && st.rotation !== 255;
  if (rotate) {
    const deg = st.rotation <= 90 ? -st.rotation : st.rotation - 90;
    ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
    ctx.rotate((deg * Math.PI) / 180);
    ctx.textAlign = 'center';
    lines.forEach((l, i) => fillTextScaled(ctx, l, 0, (i - (lines.length - 1) / 2) * lineH + px * 0.35, scaleX));
    ctx.restore();
    return;
  }
  for (const l of lines) {
    let x: number;
    if (h === 'right') {
      ctx.textAlign = 'right';
      x = (clip.x === box.x ? box.x + box.w : clip.x + clip.w) - pad - indent;
      if (clip.x < box.x) x = box.x + box.w - pad - indent;
    } else if (h === 'center') {
      ctx.textAlign = 'center';
      x = box.x + box.w / 2;
    } else {
      ctx.textAlign = 'left';
      x = box.x + pad + indent;
    }
    fillTextScaled(ctx, l, x, y, scaleX);
    if (st.font.underline || st.font.strike) {
      const w = measureScaled(ctx, l, scaleX);
      const x0 = ctx.textAlign === 'right' ? x - w : ctx.textAlign === 'center' ? x - w / 2 : x;
      ctx.fillRect(x0, st.font.underline ? y + px * 0.12 : y - px * 0.3, w, Math.max(1, px / 14));
    }
    y += lineH;
  }
  ctx.restore();
}

function wrapText(ctx: Ctx, text: string, width: number, scaleX: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const next = line + w;
      if (line && measureScaled(ctx, next.trimEnd(), scaleX) > width) {
        out.push(line.trimEnd());
        line = w.trimStart();
      } else {
        line = next;
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}
