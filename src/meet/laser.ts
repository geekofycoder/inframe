// The laser pointer, for presentation mode. Press "Laser pointer": the hands stop moving cards (the hands are the laser now) and a
// red dot comes up in the video. It follows your hand: the dot is at the tip of your index finger, whatever the hand is doing
// (pointing, open, a fist), so it does not wait for a pose and does not drop when the other fingers curl. Plain state and maths
// here, drawing in `draw`, so the offline checks can run it (scripts/check-laser.mts). The hands' readings come in from
// hands/rig.ts; the camera and the model are main.ts's.
//
// Where it goes. The dot is drawn in the video that is sent, at the fingertip's own place in the camera's picture. The picture
// Meet shows you of yourself is a mirror of that video, so in it the dot sits on your fingertip and moves with your hand; everyone
// else sees the video the right way round, with the dot on the same part of the slide. One mapping, no setting.
//
// It stays up while a hand is in view and for a few seconds after (so a hand that drops out for a moment does not lose it), then
// fades out, and comes back at the fingertip when a hand does.

import type { GestureFrame, HandIn } from '../hands/types.ts';

/** The dot stays this long where it was after the last hand was seen (also how long it shows at the middle when first turned on). */
export const HOLD_MS = 2500;
/** The dot glides to each new reading over about half the time between readings (so it is smooth between them and never far behind), within these limits. */
export const GLIDE_MIN_MS = 18;
export const GLIDE_MAX_MS = 55;
const FADE_IN_MS = 80;
const FADE_OUT_MS = 220;

export interface LaserInfo {
  /** The person's switch: the hands are the laser (and nothing else) while it is on. */
  on: boolean;
  /** The dot is up (or fading out). */
  showing: boolean;
  /** Where the dot is in the sent video, as shares of its width and height. */
  x: number;
  y: number;
  /** 0 to 1. */
  alpha: number;
  /** A finger on the phone remote is holding the dot up (or has just let go of it). */
  pointing: boolean;
}

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

export class Laser {
  /** Off at first: the hands are for cards until the person asks for the laser. */
  on = false;
  private lastSeen = -Infinity;
  private lastTip: { x: number; y: number } | null = null;
  private target = { x: 0.5, y: 0.5 };
  private at = { x: 0.5, y: 0.5 };
  private alpha = 0;
  private wanted = false;
  private wasLive = false;
  /** The phone remote's finger: where it is in the video (shares of the frame's width and height) while it is down. */
  private finger: { x: number; y: number } | null = null;
  private fingerLift = -Infinity;
  private last = 0;
  /** How far apart the tracker's readings are, learnt as they come (milliseconds). */
  private gap = 66;
  private lastRead = 0;
  private reduce: boolean;
  private onChange: () => void;

  constructor(onChange: () => void, reduceMotion: boolean) {
    this.onChange = onChange;
    this.reduce = reduceMotion;
  }

  setOn(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    this.onChange();
  }

  /**
   * The phone remote's finger: down at this place in the video (shares of its width and height), or lifted. It works whether or not the
   * hands are the laser, and it never starts the hand model: the dot is the finger's alone while it is down, and stays where it was
   * let go for HOLD_MS, as it does for a hand.
   */
  touch(x: number, y: number, down: boolean, now: number): void {
    if (down) this.finger = { x: clamp01(x), y: clamp01(y) };
    else if (this.finger) {
      this.finger = null;
      this.fingerLift = now;
    }
  }

  /** The finger is down, or let go less than HOLD_MS ago. */
  private fingerActive(now: number): boolean {
    return this.finger !== null || now - this.fingerLift <= HOLD_MS;
  }

  /**
   * Call every drawn frame. `live` says the dot may be up at all: the laser is on and presentation mode is. The hands are as the
   * rig has them.
   */
  update(now: number, hands: Pick<GestureFrame, 'a' | 'b'> & { readAt?: number }, live: boolean): void {
    const dt = this.last ? Math.min(100, now - this.last) : 16;
    this.last = now;
    const finger = this.fingerActive(now);
    const active = live || finger;
    if (!active) {
      this.wasLive = false;
      this.lastSeen = -Infinity;
      this.lastTip = null;
      this.target = { x: 0.5, y: 0.5 };
    } else {
      if (!this.wasLive) {
        this.wasLive = true;
        this.lastSeen = now; // turned on: the dot comes up at the middle, so the person sees it is on, and goes to the hand when it is in view
        this.at = { ...this.target };
      }
      if (this.finger) {
        // a finger on the phone remote is the dot, whatever the hands are doing
        this.target = { ...this.finger };
        this.lastSeen = now;
        if (this.alpha < 0.01) this.at = { ...this.target };
      }
      const tracked = live && !this.finger ? [hands.a, hands.b].filter((h: HandIn) => h.tracked) : [];
      if (tracked.length) {
        // two hands in view: the one nearest where the dot was keeps it (the tracker may swap which it calls left and right)
        const last = this.lastTip;
        const use = last && tracked.length > 1 ? tracked.reduce((best, h) => (Math.hypot(h.tip.x - last.x, h.tip.y - last.y) < Math.hypot(best.tip.x - last.x, best.tip.y - last.y) ? h : best)) : tracked[0];
        this.lastTip = { x: use.tip.x, y: use.tip.y };
        this.target = { x: clamp01(use.tip.x), y: clamp01(use.tip.y) };
        this.lastSeen = now;
      }
    }
    if (hands.readAt !== undefined && hands.readAt !== this.lastRead) {
      if (this.lastRead > 0 && hands.readAt - this.lastRead < 500) this.gap += (hands.readAt - this.lastRead - this.gap) * 0.25;
      this.lastRead = hands.readAt;
    }
    this.wanted = active && now - this.lastSeen <= HOLD_MS;
    // the dot's own place: where the finger is when it appears, then it follows
    if (this.alpha < 0.01 && this.wanted) this.at = { ...this.target };
    else {
      const k = 1 - Math.exp(-dt / Math.max(GLIDE_MIN_MS, Math.min(GLIDE_MAX_MS, this.gap * 0.45)));
      this.at = { x: this.at.x + (this.target.x - this.at.x) * k, y: this.at.y + (this.target.y - this.at.y) * k };
    }
    // a straight fade of a fixed length, so the dot is really gone (and the frame left alone) a moment after it is let go
    if (this.reduce) this.alpha = this.wanted ? 1 : 0;
    else this.alpha = this.wanted ? Math.min(1, this.alpha + dt / FADE_IN_MS) : Math.max(0, this.alpha - dt / FADE_OUT_MS);
  }

  /** The dot is up (or fading out), so the frame needs drawing. */
  drawing(): boolean {
    return this.alpha > 0.004;
  }

  /** Whether it is deliberately up right now (not just fading). */
  isShowing(): boolean {
    return this.wanted;
  }

  info(): LaserInfo {
    return { on: this.on, showing: this.alpha > 0.004, x: this.at.x, y: this.at.y, alpha: this.alpha, pointing: this.finger !== null };
  }

  /** The red dot with a soft glow and a thin white ring, so it reads on a white slide, a red one and the dark bars. */
  draw(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, w: number, h: number): void {
    if (this.alpha <= 0.004) return;
    const x = this.at.x * w;
    const y = this.at.y * h;
    const r = Math.max(5, h * 0.011);
    ctx.save();
    ctx.globalAlpha = this.alpha;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 3.6);
    glow.addColorStop(0, 'rgba(255,40,40,.55)');
    glow.addColorStop(0.45, 'rgba(255,40,40,.2)');
    glow.addColorStop(1, 'rgba(255,40,40,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, r * 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ff2626';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, r * 0.26);
    ctx.strokeStyle = 'rgba(255,255,255,.92)';
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,238,238,.95)';
    ctx.beginPath();
    ctx.arc(x, y, r * 0.38, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}
