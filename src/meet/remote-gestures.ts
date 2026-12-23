// What the phone's fingers mean, as plain maths (no browser calls), so the offline checks can run it (scripts/check-remote.mts).
// The phone page (remote-page.ts) puts this class's own source text into the page, so it MUST stay one self-contained class: it
// may not use anything declared outside it (the page has no imports). Erasable TypeScript only.
//
//   one finger, a quick flick across      next / previous slide
//   one finger, pressed and held, moved   the laser dot follows the finger
//   two fingers, pinch or drag            zoom and move the slide
//   a double tap                          the whole slide again
//
// Positions come in as pixels of the phone's screen; `setView` says where the slide is on it. What goes out is in shares of the
// slide's view (0 to 1 across and down), so it does not depend on the phone's size.

export interface GestureView {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type GestureAction =
  | { t: 'next' }
  | { t: 'prev' }
  | { t: 'home' }
  | { t: 'zoom'; f: number; u: number; v: number }
  | { t: 'pan'; du: number; dv: number }
  | { t: 'laser'; u: number; v: number; down: boolean };

export class Gestures {
  /** A finger that stays within this many pixels is "still". */
  static SLOP = 12;
  /** Still for this long (milliseconds) and a one-finger touch becomes the laser. */
  static HOLD_MS = 220;
  /** A flick must be this quick, and at least this far (pixels, or this share of the view's width, whichever is more). */
  static FLICK_MS = 650;
  static FLICK_PX = 48;
  static FLICK_SHARE = 0.12;
  /** Two taps within this long and this close are a double tap. */
  static DOUBLE_MS = 320;
  static DOUBLE_PX = 40;
  static TAP_MS = 260;

  private out: (a: GestureAction) => void;
  private view: GestureView = { x: 0, y: 0, w: 1, h: 1 };
  /** The fingers down: id to place. At most two are followed. */
  private fingers: Map<number, { x: number; y: number }> = new Map();
  private mode: 'none' | 'pending' | 'flick' | 'laser' | 'pinch' | 'spent' = 'none';
  private startX = 0;
  private startY = 0;
  private startT = 0;
  private lastX = 0;
  private lastY = 0;
  private prevDist = 0;
  private prevMidX = 0;
  private prevMidY = 0;
  private tapAt = -Infinity;
  private tapX = 0;
  private tapY = 0;

  constructor(out: (a: GestureAction) => void) {
    this.out = out;
  }

  setView(view: GestureView): void {
    this.view = { x: view.x, y: view.y, w: Math.max(1, view.w), h: Math.max(1, view.h) };
  }

  /** What is going on now, for the checks. */
  state(): string {
    return this.mode;
  }

  private u(x: number): number {
    return Math.max(0, Math.min(1, (x - this.view.x) / this.view.w));
  }

  private v(y: number): number {
    return Math.max(0, Math.min(1, (y - this.view.y) / this.view.h));
  }

  down(id: number, x: number, y: number, t: number): void {
    if (this.fingers.has(id)) return;
    if (this.fingers.size >= 2) return; // a third finger is ignored
    this.fingers.set(id, { x, y });
    if (this.fingers.size === 1) {
      this.mode = 'pending';
      this.startX = this.lastX = x;
      this.startY = this.lastY = y;
      this.startT = t;
      return;
    }
    // a second finger: whatever the first was doing ends, and the two are a pinch
    if (this.mode === 'laser') this.out({ t: 'laser', u: this.u(this.lastX), v: this.v(this.lastY), down: false });
    this.mode = 'pinch';
    const [a, b] = [...this.fingers.values()];
    this.prevDist = Math.hypot(a.x - b.x, a.y - b.y);
    this.prevMidX = (a.x + b.x) / 2;
    this.prevMidY = (a.y + b.y) / 2;
  }

  move(id: number, x: number, y: number, t: number): void {
    const f = this.fingers.get(id);
    if (!f) return;
    f.x = x;
    f.y = y;
    if (this.mode === 'pinch') {
      if (this.fingers.size < 2) return;
      const [a, b] = [...this.fingers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      if (this.prevDist > 8 && dist > 8) {
        const ratio = dist / this.prevDist;
        if (Math.abs(ratio - 1) > 0.002) this.out({ t: 'zoom', f: ratio, u: this.u(mx), v: this.v(my) });
      }
      const du = (mx - this.prevMidX) / this.view.w;
      const dv = (my - this.prevMidY) / this.view.h;
      if (Math.abs(du) > 0.0005 || Math.abs(dv) > 0.0005) this.out({ t: 'pan', du, dv });
      this.prevDist = dist;
      this.prevMidX = mx;
      this.prevMidY = my;
      return;
    }
    if (this.fingers.size !== 1) return;
    this.lastX = x;
    this.lastY = y;
    if (this.mode === 'pending') {
      if (Math.hypot(x - this.startX, y - this.startY) > Gestures.SLOP) this.mode = 'flick'; // moved before the hold: a swipe, not the laser
    } else if (this.mode === 'laser') {
      this.out({ t: 'laser', u: this.u(x), v: this.v(y), down: true });
    }
    void t;
  }

  /** Call every 50 ms or so (and at once for the checks): a finger held still long enough becomes the laser. */
  due(t: number): void {
    if (this.mode !== 'pending' || this.fingers.size !== 1) return;
    if (t - this.startT < Gestures.HOLD_MS) return;
    this.mode = 'laser';
    this.out({ t: 'laser', u: this.u(this.lastX), v: this.v(this.lastY), down: true });
  }

  up(id: number, t: number): void {
    const f = this.fingers.get(id);
    if (!f) return;
    this.fingers.delete(id);
    if (this.mode === 'pinch') {
      this.mode = 'spent'; // the finger left on the glass does nothing until it too is lifted
      if (this.fingers.size === 0) this.mode = 'none';
      return;
    }
    if (this.mode === 'spent') {
      if (this.fingers.size === 0) this.mode = 'none';
      return;
    }
    const dx = f.x - this.startX;
    const dy = f.y - this.startY;
    if (this.mode === 'laser') {
      this.out({ t: 'laser', u: this.u(f.x), v: this.v(f.y), down: false });
    } else if (this.mode === 'flick') {
      const far = Math.max(Gestures.FLICK_PX, this.view.w * Gestures.FLICK_SHARE);
      if (t - this.startT <= Gestures.FLICK_MS && Math.abs(dx) >= far && Math.abs(dx) > Math.abs(dy) * 1.5) this.out({ t: dx < 0 ? 'next' : 'prev' });
    } else if (this.mode === 'pending') {
      // a tap (the hold did not come): two quick taps near each other are a double tap
      if (t - this.startT <= Gestures.TAP_MS) {
        if (t - this.tapAt <= Gestures.DOUBLE_MS && Math.hypot(f.x - this.tapX, f.y - this.tapY) <= Gestures.DOUBLE_PX) {
          this.tapAt = -Infinity;
          this.out({ t: 'home' });
        } else {
          this.tapAt = t;
          this.tapX = f.x;
          this.tapY = f.y;
        }
      }
    }
    this.mode = this.fingers.size ? 'spent' : 'none';
  }

  /** The browser took the touch away (a call, a system gesture): let go of everything, and take the dot out if it was up. */
  cancel(): void {
    if (this.mode === 'laser') this.out({ t: 'laser', u: this.u(this.lastX), v: this.v(this.lastY), down: false });
    this.fingers.clear();
    this.mode = 'none';
  }
}
