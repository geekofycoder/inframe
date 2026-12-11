// What every card in the video shares: the white rounded card with a soft shadow, the picture in it, and keeping the card
// inside the frame. Used by the main card (deck.ts) and the text card (text-card.ts).

import type { Rect } from '../sheet/types.ts';
import type { Level } from './clip.ts';

type Pt = { x: number; y: number };

/**
 * Keeps a card's middle (gesture units: picture heights, x mirrored) inside the picture, `m` from its edges. `halfW` and `halfH`
 * are half the card's size in picture heights.
 */
export function clampCenter(c: Pt, halfW: number, halfH: number, m: number, aspect: number): Pt {
  return {
    x: Math.max(Math.min(m + halfW, aspect / 2), Math.min(Math.max(aspect - m - halfW, aspect / 2), c.x)),
    y: Math.max(Math.min(m + halfH, 0.5), Math.min(Math.max(1 - m - halfH, 0.5), c.y)),
  };
}

/**
 * Paints the card at `card` (frame pixels): the part `crop` of the content, from the closest picture at least as sharp as needed.
 * `flat` paints the picture alone, with no white card, shadow or rounded corners (presentation mode, where it fills the video).
 */
export function paintCard(ctx: OffscreenCanvasRenderingContext2D, levels: Level[], crop: Rect, card: Rect, alpha: number, height: number, flat = false): void {
  const need = card.w / crop.w; // frame pixels per content pixel
  let level = levels[0];
  for (const l of levels) if (l.scale >= need) level = l;
  paintSource(ctx, level.bitmap, { x: crop.x * level.scale, y: crop.y * level.scale, w: crop.w * level.scale, h: crop.h * level.scale }, card, alpha, height, flat);
}

/** Paints the card at `card` (frame pixels): the part `from` (the source's own pixels) of any picture, such as a live video. */
export function paintSource(ctx: OffscreenCanvasRenderingContext2D, source: CanvasImageSource, from: Rect, card: Rect, alpha: number, height: number, flat = false): void {
  const { x, y, w: W, h: H } = card;
  if (flat) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    try {
      ctx.drawImage(source, from.x, from.y, from.w, from.h, x, y, W, H);
    } catch {
      // a video with no frame yet: the dark behind it shows until it has one
    }
    ctx.restore();
    return;
  }
  const radius = Math.max(4, height * 0.012);
  ctx.save();
  ctx.globalAlpha = alpha;
  // a soft shadow, drawn as two faint outlines (a real blur costs too much on every frame)
  ctx.fillStyle = 'rgba(0,0,0,0.10)';
  roundRect(ctx, x - 3, y - 1, W + 6, H + 7, radius + 3);
  ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.12)';
  roundRect(ctx, x - 1, y, W + 2, H + 3, radius + 1);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  roundRect(ctx, x, y, W, H, radius);
  ctx.fill();
  roundRect(ctx, x, y, W, H, radius);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  try {
    ctx.drawImage(source, from.x, from.y, from.w, from.h, x, y, W, H);
  } catch {
    // a video with no frame yet: the white card shows until it has one
  }
  ctx.restore();
}

export function roundRect(ctx: OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** A card drawn at `card` (frame pixels) in a frame `height` tall, as a box in gesture units (picture heights, x mirrored). */
export function mirroredBox(card: Rect, height: number, aspect: number): Rect {
  return { x: aspect - (card.x + card.w) / height, y: card.y / height, w: card.w / height, h: card.h / height };
}
