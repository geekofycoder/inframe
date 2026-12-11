// The presenter bubble, for presentation mode: while something is shown, it fills the video and you move into a small circle or
// rounded square in a corner, as an online tutor does. What shows of you is a square part of the camera picture that you pick on a
// thumbnail (a box, as for a slide); optionally it follows your face. Plain state and maths here, drawing in `paint`, so the
// offline checks can run it (scripts/check-presenter.mts).

import type { Rect } from '../sheet/types.ts';
import type { FacePoint } from './face-model.ts';
import { clampRect, MAX_ZOOM, zoomRect } from './shape.ts';

export type BubbleShape = 'circle' | 'rounded';
export type Corner = 'tl' | 'tr' | 'bl' | 'br';

/** The bubble's width (and height) as a share of the video's height. */
export const BUBBLE_MIN = 0.18;
export const BUBBLE_MAX = 0.5;
export const BUBBLE_DEFAULT = 0.3;
/** Between the bubble and the video's edge, as a share of its height. Meet can trim a tile's edges, so not too close. */
const EDGE = 0.05;
/** A bubble dragged to a place of your own may go this close to the video's edge (a share of its height): all the way, but not so that its white edge is cut off. */
const FREE_EDGE = 0.01;
/** Face following: the crop's middle is put a little below the face (so shoulders show), eased over this long, and ignores moves smaller than the dead zone. */
const FACE_LIFT = 0.06;
const FOLLOW_MS = 250;
const DEAD_ZONE = 0.04;
/** The video's own size until the first frame says. */
const DEFAULT_FRAME = { w: 1280, h: 720 };
/** After this long without a face the thumbnail says it is looking. */
const LOST_MS = 2000;

export interface PresenterInfo {
  /** Presentation mode is on. */
  on: boolean;
  shape: BubbleShape;
  size: number;
  /** The corner it is pinned to, or null once it has been dragged to a place of its own. */
  corner: Corner | null;
  /** The part of the camera picture that shows, in camera pixels (a square), or null before the first frame. */
  crop: Rect | null;
  /** The camera picture's size. */
  frame: { w: number; h: number } | null;
  zoom: number;
  follow: boolean;
  /** Following is on and a face was seen lately. */
  seen: boolean;
  /** Where the bubble was last drawn in the sent frame (pixels), or null when it is not drawn. */
  bubble: Rect | null;
  /** 0 to 1: how far the video has moved from the plain camera to the bubble. */
  layout: number;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export class Presenter {
  on = false;
  shape: BubbleShape = 'circle';
  size = BUBBLE_DEFAULT;
  corner: Corner | null = 'br';
  /** Where a dragged bubble is: 0 to 1 along the way its top left can go across and down the video (0 = at the edge, 1 = against the far edge). Used while `corner` is null. */
  private free = { x: 1, y: 1 };
  /** The sent frame's size as last drawn (a drag is measured against it). */
  private lastFrame: { w: number; h: number } | null = null;
  /** The middle of the part of you that shows, as shares of the camera picture's width and height. */
  private cx = 0.5;
  private cy = 0.45;
  /** 1 is the biggest square that fits the camera picture. */
  private zoom = 1.35;
  private follow = false;
  /** Where following wants the middle to be. */
  private tx = 0.5;
  private ty = 0.45;
  private seenAt = 0;
  private frame: { w: number; h: number } | null = null;
  private layout = 0;
  private last = 0;
  private bubble: Rect | null = null;
  private reduce: boolean;
  private onChange: () => void;

  constructor(onChange: () => void, reduceMotion: boolean) {
    this.onChange = onChange;
    this.reduce = reduceMotion;
  }

  // ------------------------------------------------------------------ the settings

  setOn(on: boolean): void {
    this.on = on;
    this.onChange();
  }

  setShape(shape: BubbleShape): void {
    this.shape = shape;
    this.onChange();
  }

  setSize(size: number): void {
    this.size = Math.max(BUBBLE_MIN, Math.min(BUBBLE_MAX, size));
    this.onChange();
  }

  /** Pins the bubble to a corner of the video (clears a place it was dragged to). */
  setCorner(corner: Corner): void {
    this.corner = corner;
    this.onChange();
  }

  /**
   * Moves the bubble by this much of the video's width and height (a drag on the preview). It goes anywhere in the video, stops at
   * the edges, and is then no longer pinned to a corner. Where it is drawn: `home`.
   */
  moveBy(dx: number, dy: number): void {
    const f = this.lastFrame ?? DEFAULT_FRAME;
    const at = this.home(f.w, f.h);
    const span = this.span(f.w, f.h);
    this.free = {
      x: span.w > 0 ? Math.max(0, Math.min(1, (at.x + dx * f.w - span.x) / span.w)) : 0,
      y: span.h > 0 ? Math.max(0, Math.min(1, (at.y + dy * f.h - span.y) / span.h)) : 0,
    };
    this.corner = null;
    this.onChange();
  }

  /** The area the bubble's top left can be in when it is not pinned: the video less the bubble and a thin edge. */
  private span(width: number, height: number): Rect {
    const d = Math.round(this.size * height);
    const m = Math.round(height * FREE_EDGE);
    return { x: m, y: m, w: Math.max(0, width - 2 * m - d), h: Math.max(0, height - 2 * m - d) };
  }

  /** Whether the bubble follows your face. */
  following(): boolean {
    return this.follow;
  }

  setFollow(on: boolean): void {
    if (on === this.follow) return;
    this.follow = on;
    this.tx = this.cx;
    this.ty = this.cy;
    this.seenAt = 0;
    this.onChange();
  }

  /** Says how big the camera picture is (every frame; cheap). */
  frameSize(w: number, h: number): void {
    if (this.frame && this.frame.w === w && this.frame.h === h) return;
    this.frame = { w, h };
    this.settle();
    this.onChange();
  }

  private size2(): { w: number; h: number } {
    return this.frame ?? DEFAULT_FRAME;
  }

  /** The square part of the camera picture that shows, in camera pixels. */
  cropRect(): Rect {
    const { w: W, h: H } = this.size2();
    const s = Math.min(W, H) / this.zoom;
    return clampRect({ x: this.cx * W - s / 2, y: this.cy * H - s / 2, w: s, h: s }, W, H);
  }

  /** Keeps the middle where the square fits inside the camera picture. */
  private settle(): void {
    const { w: W, h: H } = this.size2();
    const r = this.cropRect();
    this.cx = (r.x + r.w / 2) / W;
    this.cy = (r.y + r.h / 2) / H;
    this.tx = Math.max(r.w / 2 / W, Math.min(1 - r.w / 2 / W, this.tx));
    this.ty = Math.max(r.h / 2 / H, Math.min(1 - r.h / 2 / H, this.ty));
  }

  /** Moves the box to this point of the camera picture (pixels). Taking the box yourself turns following off. */
  cropCentreOn(x: number, y: number): void {
    const { w: W, h: H } = this.size2();
    this.follow = false;
    this.cx = x / W;
    this.cy = y / H;
    this.settle();
    this.onChange();
  }

  /** Zooms the box to `z` (1 is the biggest square), keeping the point `at` (camera pixels) where it is in the box. */
  cropZoomTo(z: number, at?: { x: number; y: number }): void {
    const { w: W, h: H } = this.size2();
    const r = zoomRect(this.cropRect(), Math.max(1, Math.min(MAX_ZOOM, z)), at, W, H);
    this.zoom = Math.min(W, H) / r.w;
    this.cx = (r.x + r.w / 2) / W;
    this.cy = (r.y + r.h / 2) / H;
    this.settle();
    this.onChange();
  }

  cropZoomBy(factor: number, at?: { x: number; y: number }): void {
    this.cropZoomTo(this.zoom * factor, at);
  }

  // ------------------------------------------------------------------ following the face

  /** A reading of where your face is in the camera picture (null: none found this time). Small moves are ignored; a lost face holds the box where it was. */
  face(p: FacePoint | null, now: number): void {
    if (!this.follow || !p) return;
    this.seenAt = now;
    const { w: W, h: H } = this.size2();
    const side = Math.min(W, H) / this.zoom;
    const tx = p.x;
    const ty = p.y + (FACE_LIFT * side) / H;
    if (Math.hypot((tx - this.tx) * W, (ty - this.ty) * H) < DEAD_ZONE * side) return;
    this.tx = tx;
    this.ty = ty;
    this.settle();
  }

  // ------------------------------------------------------------------ every video frame

  /** Whether there is anything to draw on this frame (the bubble is up, or still moving in or out). Call update first. */
  drawing(): boolean {
    return this.layout > 0.002;
  }

  /** Every frame, drawn or not (the box follows the face even while no bubble shows): moves on by the time since the last frame. */
  update(now: number, show: boolean): void {
    const dt = this.last ? Math.min(100, now - this.last) : 16;
    this.last = now;
    const want = this.on && show ? 1 : 0;
    this.layout = this.reduce ? want : this.layout + (want - this.layout) * (1 - Math.exp(-dt / 110));
    if (Math.abs(want - this.layout) < 0.002) this.layout = want;
    if (this.layout < 0.002) this.bubble = null; // not drawn: nothing to report
    if (this.follow && (this.cx !== this.tx || this.cy !== this.ty)) {
      const k = this.reduce ? 1 : 1 - Math.exp(-dt / FOLLOW_MS);
      this.cx += (this.tx - this.cx) * k;
      this.cy += (this.ty - this.cy) * k;
      if (Math.abs(this.tx - this.cx) < 0.0005) this.cx = this.tx;
      if (Math.abs(this.ty - this.cy) < 0.0005) this.cy = this.ty;
    }
  }

  /** The bubble's own place at rest, in the sent frame's pixels. */
  home(width: number, height: number): Rect {
    this.lastFrame = { w: width, h: height };
    const d = Math.round(this.size * height);
    if (!this.corner) {
      const a = this.span(width, height);
      return { x: Math.round(a.x + this.free.x * a.w), y: Math.round(a.y + this.free.y * a.h), w: d, h: d };
    }
    const edge = Math.round(height * EDGE);
    return { x: this.corner.endsWith('r') ? width - edge - d : edge, y: this.corner.startsWith('b') ? height - edge - d : edge, w: d, h: d };
  }

  /** Draws the bubble on a frame that already holds the camera picture (and the content, in presentation mode). */
  draw(ctx: OffscreenCanvasRenderingContext2D, camera: CanvasImageSource, width: number, height: number): boolean {
    const e = this.layout;
    if (e < 0.002) {
      this.bubble = null;
      return false;
    }
    // from the whole picture to the bubble, the part of the camera that shows following it so nothing is stretched on the way
    const home = this.home(width, height);
    const dest: Rect = { x: lerp(0, home.x, e), y: lerp(0, home.y, e), w: lerp(width, home.w, e), h: lerp(height, home.h, e) };
    const crop = this.cropRect();
    const srcH = lerp(height, crop.h, e);
    const srcW = srcH * (dest.w / dest.h);
    const src = clampRect({ x: lerp(width / 2, crop.x + crop.w / 2, e) - srcW / 2, y: lerp(height / 2, crop.y + crop.h / 2, e) - srcH / 2, w: srcW, h: srcH }, width, height);
    const radius = e * (this.shape === 'circle' ? home.w / 2 : home.w * 0.22);
    this.bubble = dest;

    ctx.save();
    if (e > 0.02) {
      // a soft shadow (two faint outlines: a real blur costs too much on every frame) and a thin white edge
      ctx.fillStyle = `rgba(0,0,0,${0.1 * e})`;
      ctx.beginPath();
      ctx.roundRect(dest.x - 3, dest.y - 1, dest.w + 6, dest.h + 7, radius + 3);
      ctx.fill();
      ctx.fillStyle = `rgba(0,0,0,${0.14 * e})`;
      ctx.beginPath();
      ctx.roundRect(dest.x - 1, dest.y, dest.w + 2, dest.h + 3, radius + 1);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.roundRect(dest.x, dest.y, dest.w, dest.h, radius);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    try {
      ctx.drawImage(camera, src.x, src.y, src.w, src.h, dest.x, dest.y, dest.w, dest.h);
    } catch {
      // a frame that is already closed: the next one will do
    }
    ctx.restore();
    if (e > 0.02) {
      const ring = Math.max(2, height * 0.004);
      ctx.save();
      ctx.strokeStyle = `rgba(255,255,255,${0.95 * e})`;
      ctx.lineWidth = ring;
      ctx.beginPath();
      ctx.roundRect(dest.x + ring / 2, dest.y + ring / 2, dest.w - ring, dest.h - ring, Math.max(0, radius - ring / 2));
      ctx.stroke();
      ctx.restore();
    }
    return true;
  }

  info(): PresenterInfo {
    return {
      on: this.on,
      shape: this.shape,
      size: this.size,
      corner: this.corner,
      crop: this.frame ? this.cropRect() : null,
      frame: this.frame ? { ...this.frame } : null,
      zoom: this.zoom,
      follow: this.follow,
      seen: this.follow && this.seenAt > 0 && performance.now() - this.seenAt < LOST_MS,
      bubble: this.bubble ? { ...this.bubble } : null,
      layout: this.layout,
    };
  }
}
