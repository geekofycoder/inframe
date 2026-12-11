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

/** The most a box can be zoomed in. */
export const MAX_ZOOM = 8;

/** A box kept inside a W by H picture, its shape kept. */
export function clampRect(r: Rect, W: number, H: number): Rect {
  let { w, h } = r;
  const aspect = w / h;
  if (w > W) {
    w = W;
    h = w / aspect;
  }
  if (h > H) {
    h = H;
    w = h * aspect;
  }
  return { x: Math.max(0, Math.min(W - w, r.x)), y: Math.max(0, Math.min(H - h, r.y)), w, h };
}

/** Zoomed to `z` (1 is the biggest box of its shape), keeping the box's shape and the point `around` where it is in the box. */
export function zoomRect(target: Rect, z: number, around: { x: number; y: number } | undefined, W: number, H: number): Rect {
  z = Math.max(1, Math.min(MAX_ZOOM, z));
  const aspect = target.w / target.h;
  const w = fitWidth(aspect, W, H) / z;
  const h = w / aspect;
  const at = around ?? { x: target.x + target.w / 2, y: target.y + target.h / 2 };
  const ux = (at.x - target.x) / target.w;
  const uy = (at.y - target.y) / target.h;
  return clampRect({ x: at.x - ux * w, y: at.y - uy * h, w, h }, W, H);
}
