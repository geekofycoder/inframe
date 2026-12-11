// Turns the tracker's hands into the two hands the gestures need: where each pinch is, whether it is closed, whether
// two fingers are showing, and how fast the fingertip moves sideways. No camera or drawing code. Erasable TypeScript
// only, so it also runs under plain `node file.ts`.

import { OneEuro2D } from '../common/filter.ts';
import type { Vec2 } from '../common/geometry.ts';
import { Grip } from '../common/grip.ts';
import { PinchDetector } from '../common/hand-input.ts';
import type { RawHandLike } from '../common/hand-input.ts';
import { palmLength, pinchRatio } from '../common/hand-math.ts';
import { Identity } from '../common/identity.ts';
import type { Side, Sides } from '../common/identity.ts';
import type { GestureFrame, HandIn } from './types.ts';
import { isTwoFingers, reach } from './pose.ts';

/** Fingertip readings older than this are dropped, and the speed is worked out from those in the last `SPEED_WINDOW_MS`. */
const KEEP_MS = 400;
const SPEED_WINDOW_MS = 220;
/** A result older than this means the tracker has stopped giving results. */
const STALE_MS = 300;

interface Side1 {
  tracked: boolean;
  pinched: boolean;
  held: boolean;
  two: boolean;
  /** The index fingertip in the camera's picture (not mirrored), eased. */
  tip: Vec2;
  pos: Vec2;
  vx: number;
  palm: number;
  tips: { t: number; x: number }[];
  filter: OneEuro2D;
  tipFilter: OneEuro2D;
  detector: PinchDetector;
  grip: Grip;
}

function fresh(): Side1 {
  return {
    tracked: false,
    pinched: false,
    held: false,
    two: false,
    tip: { x: 0.5, y: 0.5 },
    pos: { x: 0, y: 0 },
    vx: 0,
    palm: 0,
    tips: [],
    filter: new OneEuro2D(),
    // for the laser: little smoothing once the hand moves (a laser that trails the finger is the thing to avoid), a steady dot when it is still
    tipFilter: new OneEuro2D(1.5, 14, 1),
    detector: new PinchDetector(),
    grip: new Grip(),
  };
}

/** Slope of x against time over the readings in the window (picture heights per second), or 0 if there are too few to trust. */
export function sidewaysSpeed(tips: { t: number; x: number }[], nowMs: number): number {
  const recent = tips.filter((p) => nowMs - p.t <= SPEED_WINDOW_MS);
  if (recent.length < 3) return 0;
  const span = (recent[recent.length - 1].t - recent[0].t) / 1000;
  if (span < 0.08) return 0;
  const n = recent.length;
  const mt = recent.reduce((s, p) => s + p.t / 1000, 0) / n;
  const mx = recent.reduce((s, p) => s + p.x, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of recent) {
    num += (p.t / 1000 - mt) * (p.x - mx);
    den += (p.t / 1000 - mt) ** 2;
  }
  return den > 1e-9 ? num / den : 0;
}

export class HandRig {
  readonly identity = new Identity();
  /** The hands as last seen and assigned, for drawing outlines. */
  seen: Sides = {};
  private readonly state: Record<Side, Side1> = { L: fresh(), R: fresh() };
  private lastResultT = -Infinity;
  private readonly cameraAspect: number;
  private viewAspect: number;

  /**
   * `cameraAspect` is the camera picture's width over its height, for true distances on the hand. `viewAspect` is the
   * drawing's, and positions are mapped to fill it, mirrored like a mirror.
   */
  constructor(cameraAspect: number, viewAspect: number) {
    this.cameraAspect = cameraAspect;
    this.viewAspect = viewAspect;
  }

  /** The drawing's shape changed (the window was resized). */
  setViewAspect(viewAspect: number): void {
    this.viewAspect = viewAspect;
  }

  reset(): void {
    this.identity.reset();
    this.seen = {};
    this.lastResultT = -Infinity;
    this.state.L = fresh();
    this.state.R = fresh();
  }

  private feed(side: Side, hand: RawHandLike | undefined, tMs: number): void {
    const s = this.state[side];
    if (hand) {
      const lm = hand.lm;
      const ratio = pinchRatio(lm, this.cameraAspect);
      const meet = { x: (1 - (lm[12] + lm[24]) / 2) * this.viewAspect, y: (lm[13] + lm[25]) / 2 };
      s.pos = s.filter.filter(meet, tMs / 1000);
      s.palm = palmLength(lm, this.cameraAspect);
      s.pinched = s.detector.update(ratio);
      s.two = isTwoFingers(reach(lm, this.cameraAspect), ratio);
      s.tip = s.tipFilter.filter({ x: lm[24], y: lm[25] }, tMs / 1000);
      s.tracked = true;
      // Raw fingertip readings, not the filtered ones: the filter lags, and that shrinks the speed of a swipe.
      s.tips.push({ t: tMs, x: (1 - lm[24]) * this.viewAspect });
      while (s.tips.length && tMs - s.tips[0].t > KEEP_MS) s.tips.shift();
      s.vx = sidewaysSpeed(s.tips, tMs);
    } else {
      s.tracked = false;
      s.two = false;
      s.vx = 0;
    }
    s.held = s.grip.update(tMs, s.tracked, s.pinched);
  }

  /** One result from the tracker. */
  push(tMs: number, hands: RawHandLike[]): void {
    this.lastResultT = tMs;
    this.seen = this.identity.update(hands, this.cameraAspect, tMs);
    this.feed('L', this.seen.L, tMs);
    this.feed('R', this.seen.R, tMs);
  }

  /** Call every drawn frame, so a stalled tracker counts as hands lost and the grips' timers keep running. */
  tick(tMs: number): void {
    if (tMs - this.lastResultT > STALE_MS) {
      this.seen = {};
      for (const side of ['L', 'R'] as Side[]) {
        const s = this.state[side];
        s.tracked = false;
        s.two = false;
        s.vx = 0;
        s.held = s.grip.update(tMs, false, s.pinched);
      }
    }
  }

  private hand(side: Side): HandIn {
    const s = this.state[side];
    return { tracked: s.tracked, held: s.held, pinched: s.tracked && s.pinched, two: s.two, tip: s.tip, pos: s.pos, vx: s.vx, palm: s.palm };
  }

  frame(tMs: number): GestureFrame {
    return { t: tMs, readAt: this.lastResultT, xScale: this.cameraAspect / this.viewAspect, a: this.hand('L'), b: this.hand('R') };
  }
}
