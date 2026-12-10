// The shape of the card (its width over its height) and the part of a picture that fills it. Original follows the picture: a
// slide is wide, a phone screenshot tall. Landscape, Portrait and Square make the card that shape whatever is in it, and what is
// shown is then a part of the picture (a box of that shape that can be moved and zoomed, as on the thumbnail). Plain maths, so the
// offline checks can run it.

import type { Rect } from '../sheet/types.ts';

/** The shapes the buttons give (width over height). Original is no number: the card keeps the picture's own shape. */
export const SHAPES = { landscape: 16 / 9, portrait: 9 / 16, square: 1 } as const;
/** Dragging a card's side can make any shape between these. */
export const SHAPE_MIN = 0.4;
export const SHAPE_MAX = 2.4;

export function clampShape(aspect: number): number {
  return Math.max(SHAPE_MIN, Math.min(SHAPE_MAX, aspect));
}

/** The widest box of this shape that fits a W by H picture. */
export function fitWidth(aspect: number, W: number, H: number): number {
  return Math.min(W, H * aspect);
}

/** The biggest box of this shape inside a W by H picture, in its middle. */
export function fitRect(aspect: number, W: number, H: number): Rect {
  const w = fitWidth(aspect, W, H);
  const h = w / aspect;
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

/** How far in a box is: 1 is the biggest box of its own shape. */
export function zoomOf(r: Rect, W: number, H: number): number {
  return r.w > 0 && r.h > 0 ? fitWidth(r.w / r.h, W, H) / r.w : 1;
}

/** A box of this shape with the same middle and the same zoom as `r`, kept inside the picture. */
export function reshape(r: Rect, aspect: number, W: number, H: number): Rect {
  const z = zoomOf(r, W, H);
  const w = fitWidth(aspect, W, H) / z;
  const h = w / aspect;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  return { x: Math.max(0, Math.min(W - w, cx - w / 2)), y: Math.max(0, Math.min(H - h, cy - h / 2)), w, h };
}
