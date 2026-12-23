// The red dot of the phone remote: a finger pressed and held on the phone's picture of the slide is a red dot in the video, at the same
// place of the slide (remote.ts, remote-gestures.ts). Plain state and maths here, drawing in `draw`, so the offline checks can run it
// (scripts/check-remote.mts). (There used to be a hand-driven laser pointer button as well; it was taken out on 23 Dec 2026 at the user's request.)
//
// The dot is where the finger is while it is down, glides to each new place so it is smooth between the phone's touch events, stays where
// the finger was lifted for HOLD_MS, then fades out for good (so the frame is left alone again a moment after it is let go).

/** The dot stays this long where it was after the finger lifts. */
export const HOLD_MS = 2500;
/** The dot glides to each new place over about this long (the phone sends touches about 60 times a second). */
const GLIDE_MS = 30;
const FADE_IN_MS = 80;
const FADE_OUT_MS = 220;

export interface LaserInfo {
  /** The dot is up (or fading out). */
  showing: boolean;
  /** Where the dot is in the sent video, as shares of its width and height. */
  x: number;
  y: number;
  /** 0 to 1. */
  alpha: number;
  /** A finger on the phone remote is holding the dot up. */
  pointing: boolean;
}

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

export class Laser {
  /** The phone remote's finger: where it is in the video (shares of the frame's width and height) while it is down. */
  private finger: { x: number; y: number } | null = null;
  private fingerLift = -Infinity;
  private target = { x: 0.5, y: 0.5 };
  private at = { x: 0.5, y: 0.5 };
  private alpha = 0;
  private wanted = false;
  private last = 0;
  private reduce: boolean;

  constructor(reduceMotion: boolean) {
    this.reduce = reduceMotion;
  }

  /** The finger: down at this place in the video (shares of its width and height), or lifted. It never starts the hand model. */
  touch(x: number, y: number, down: boolean, now: number): void {
    if (down) this.finger = { x: clamp01(x), y: clamp01(y) };
    else if (this.finger) {
      this.finger = null;
      this.fingerLift = now;
    }
  }

  /** Call every drawn frame. */
  update(now: number): void {
    const dt = this.last ? Math.min(100, now - this.last) : 16;
    this.last = now;
    if (this.finger) this.target = { ...this.finger };
    this.wanted = this.finger !== null || now - this.fingerLift <= HOLD_MS;
    // where the dot appears: on the finger, then it follows
    if (this.alpha < 0.01 && this.wanted) this.at = { ...this.target };
    else {
      const k = 1 - Math.exp(-dt / GLIDE_MS);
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
    return { showing: this.alpha > 0.004, x: this.at.x, y: this.at.y, alpha: this.alpha, pointing: this.finger !== null };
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
