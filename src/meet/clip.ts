// Pasted text and pictures, made into pictures the card can show (deck.ts draws them like a slide, with no name label).
//
// Text: the person's words on a white card, in the chosen font and size. The size is a number of pixels on a video 720 pixels
// tall, so it is a share of the frame's height and reads the same in any window (Meet sends smaller videos when the network is
// slow; 40 is still readable at 360). Lines wrap at about 60% of the video's width; text too tall for the video is made smaller
// to fit, and past the smallest size only its start is shown. The words are drawn once, when they change, never per frame.
//
// Pictures: a pasted screenshot or a dropped image, decoded once in this browser (PNG, JPEG, WebP, GIF, BMP), at a few sizes
// like slides, so each frame copies from one near the card's size. Nothing here is uploaded or saved.

import { hasFont } from '../sheet/fonts.ts';

export interface Level {
  bitmap: ImageBitmap;
  /** Bitmap pixels per content pixel. */
  scale: number;
}

/** Fonts every Mac and Windows computer has. The panel lists those this browser can find. */
export const TEXT_FONTS = ['Arial', 'Verdana', 'Trebuchet MS', 'Georgia', 'Times New Roman', 'Courier New', 'Comic Sans MS'];
export const TEXT_SIZE = { min: 20, max: 120, initial: 40, smallest: 14 };
export const TEXT_MAX_CHARS = 5000;
/** The tallest a text card may be, as a share of the video's height. */
const MAX_HEIGHT = 0.9;
/** The widest the words may run, as a share of the video's width. */
const WRAP = 0.6;
/** Pixels drawn per video height: about 1.9 times a 720 video, so text stays sharp when it is drawn smaller. */
const PX = 1350;
const PAD_X = 0.6;
const PAD_Y = 0.45;
const LINE = 1.3;
export const TEXT_INK = '#202124';

export function availableFonts(): string[] {
  const found = TEXT_FONTS.filter((f) => hasFont(f));
  return found.length ? found : ['Arial'];
}

export interface TextPicture {
  level: Level;
  /** The card's size in content pixels (the bitmap's, as its scale is 1). */
  width: number;
  height: number;
  /** The card's height as a share of the video's height. */
  heightShare: number;
  /** The size used: the one asked for, or smaller to fit. */
  sizeUsed: number;
  fit: 'ok' | 'shrunk' | 'cut';
}

function fontOf(family: string, px: number): string {
  return `${px}px "${family.replace(/"/g, '')}", Arial, sans-serif`;
}

/**
 * Breaks the text into lines no wider than `max` pixels: at spaces (runs of spaces and indents are kept), and inside a word
 * too long for a line. Characters are kept whole (an emoji is never split).
 */
export function wrapText(measure: (s: string) => number, text: string, max: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line: string | null = null;
    for (const word of paragraph.split(' ')) {
      const candidate: string = line === null ? word : `${line} ${word}`;
      if (measure(candidate) <= max) {
        line = candidate;
        continue;
      }
      if (line !== null && line !== '') lines.push(line);
      let rest = Array.from(word);
      while (rest.length > 1 && measure(rest.join('')) > max) {
        let lo = 1;
        let hi = rest.length - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (measure(rest.slice(0, mid).join('')) <= max) lo = mid;
          else hi = mid - 1;
        }
        lines.push(rest.slice(0, lo).join(''));
        rest = rest.slice(lo);
      }
      line = rest.join('');
    }
    lines.push(line ?? '');
  }
  return lines;
}

/** Tidies pasted text: Windows line ends, tabs, and very long pastes. */
export function cleanText(text: string): { text: string; cut: boolean } {
  let t = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  t = t.replace(/^\n+|\s+$/g, '');
  const cut = t.length > TEXT_MAX_CHARS;
  return { text: cut ? t.slice(0, TEXT_MAX_CHARS) : t, cut };
}

/**
 * Draws the words on a white card. `size` is pixels on a 720 video; `aspect` is the video's width over its height.
 * Returns null for empty text.
 */
export type TextAlign = 'left' | 'centre' | 'right';

export function renderText(raw: string, family: string, size: number, aspect: number, align: TextAlign = 'centre'): TextPicture | null {
  const { text, cut: tooLong } = cleanText(raw);
  if (!text.trim()) return null;
  const probe = new OffscreenCanvas(8, 8).getContext('2d')!;
  let used = Math.max(TEXT_SIZE.smallest, Math.min(TEXT_SIZE.max, size));
  let lines: string[] = [];
  let fontPx = 0;
  let width = 0;
  let height = 0;
  let fit: TextPicture['fit'] = 'ok';
  for (let tries = 0; tries < 40; tries++) {
    fontPx = (used / 720) * PX;
    probe.font = fontOf(family, fontPx);
    const max = WRAP * aspect * PX - 2 * PAD_X * fontPx;
    lines = wrapText((s) => probe.measureText(s).width, text, max);
    width = Math.max(...lines.map((l) => probe.measureText(l).width), fontPx * 2) + 2 * PAD_X * fontPx;
    height = (lines.length * LINE + 2 * PAD_Y) * fontPx;
    if (height <= MAX_HEIGHT * PX) break;
    if (used <= TEXT_SIZE.smallest) {
      // still too tall at the smallest size: show the start, and say so
      const fits = Math.max(1, Math.floor((MAX_HEIGHT * PX / fontPx - 2 * PAD_Y) / LINE));
      const max = WRAP * aspect * PX - 2 * PAD_X * fontPx;
      lines = lines.slice(0, fits);
      let end = Array.from(lines[fits - 1]);
      while (end.length && probe.measureText(`${end.join('')}…`).width > max) end = end.slice(0, -1);
      lines[fits - 1] = `${end.join('').trimEnd()}…`;
      height = (lines.length * LINE + 2 * PAD_Y) * fontPx;
      fit = 'cut';
      break;
    }
    used = Math.max(TEXT_SIZE.smallest, used * Math.max(0.6, Math.sqrt((MAX_HEIGHT * PX) / height)) * 0.98);
    fit = 'shrunk';
  }
  if (tooLong) fit = 'cut';
  const cw = Math.max(1, Math.ceil(width));
  const ch = Math.max(1, Math.ceil(height));
  const canvas = new OffscreenCanvas(cw, ch);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cw, ch);
  ctx.fillStyle = TEXT_INK;
  ctx.font = fontOf(family, fontPx);
  ctx.textBaseline = 'middle';
  // each line placed in the card as chosen (as Instagram captions are): from the left edge, about the middle, or to the right edge
  ctx.textAlign = align === 'centre' ? 'center' : align;
  const x = align === 'left' ? PAD_X * fontPx : align === 'right' ? cw - PAD_X * fontPx : cw / 2;
  lines.forEach((line, i) => ctx.fillText(line, x, (PAD_Y + LINE * (i + 0.5)) * fontPx));
  return { level: { bitmap: canvas.transferToImageBitmap(), scale: 1 }, width: cw, height: ch, heightShare: ch / PX, sizeUsed: Math.round(used), fit };
}

export class PictureError extends Error {}

const MAX_PICTURE = 50 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;

/** Whether a file or clipboard item is a picture this tool tries to open (by type, or by name when the type is missing). */
export function looksLikePicture(file: { type: string; name?: string }): boolean {
  return /^image\//.test(file.type) || /\.(png|jpe?g|gif|webp|bmp|heic|heif|svg|avif)$/i.test(file.name ?? '');
}

/** Decodes a picture into sizes each half the last (down to about 700 pixels wide). Throws PictureError with a plain reason. */
export async function decodePicture(blob: Blob, name = ''): Promise<{ levels: Level[]; width: number; height: number }> {
  if (blob.size > MAX_PICTURE) throw new PictureError('This picture is larger than 50 MB. Use a smaller one.');
  if (/svg|heic|heif/i.test(blob.type) || /\.(svg|heic|heif)$/i.test(name)) {
    throw new PictureError('This kind of picture does not work here (iPhone HEIC photos and SVG drawings do not). Use a PNG, JPEG, WebP or GIF picture.');
  }
  let first: ImageBitmap;
  try {
    first = await createImageBitmap(blob);
  } catch {
    throw new PictureError('This picture could not be opened. Use a PNG, JPEG, WebP or GIF picture.');
  }
  const width = first.width;
  const height = first.height;
  if (!width || !height) {
    first.close();
    throw new PictureError('This picture is empty.');
  }
  // very large pictures are kept at most 16 million pixels: the video never needs more
  let scale = 1;
  if (width * height > MAX_PIXELS) {
    scale = Math.sqrt(MAX_PIXELS / (width * height));
    const smaller = await createImageBitmap(first, { resizeWidth: Math.round(width * scale), resizeHeight: Math.round(height * scale), resizeQuality: 'high' });
    first.close();
    first = smaller;
  }
  const levels: Level[] = [{ bitmap: first, scale }];
  while (levels[levels.length - 1].bitmap.width > 700 && levels.length < 5) {
    const prev = levels[levels.length - 1];
    const bitmap = await createImageBitmap(prev.bitmap, { resizeWidth: Math.round(prev.bitmap.width / 2), resizeHeight: Math.round(prev.bitmap.height / 2), resizeQuality: 'high' });
    levels.push({ bitmap, scale: prev.scale / 2 });
  }
  return { levels, width, height };
}
