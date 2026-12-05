// What the hands do to the dashboard card in Meet. No camera, drawing or DOM in here: it is fed the same hand frames as the
// globe's gestures (from a HandRig) and the card as it is now, and says what to do to the card. Erasable TypeScript only, so
// the offline checks run it under plain `node`.
//
//   card hidden:   pinch with both hands and bring them together -> armed;  pull them apart -> the card opens between them,
//                  at the size it had last. Two hands do nothing else.
//   card showing:  two fingers (index and middle) up on one hand, the other hand not pinching -> move: the card follows that
//                  hand, as far as the hand goes
//                  one hand with the middle, ring and little fingers curled -> resize: spreading the thumb and index finger
//                  apart makes it bigger, bringing them together smaller; it stays where it is. Small changes back the
//                  other way are ignored (slack), so relaxing the fingers at the end does not undo it.
//                  a flat open hand swiped quickly sideways -> another sheet: to the person's left is the next sheet, to the
//                  right the previous one (as on a phone). The hand coming back after a swipe does not count.
//                  anything else -> it stays as it was left
//
// Positions are the gestures' own: picture heights, x mirrored like the person's own preview, so the card sits between the
// hands in what the person sees, and "left" is the person's left as they see themselves.

import type { Vec2 } from '../common/geometry.ts';
import { clamp } from '../common/geometry.ts';
import type { GestureFrame } from '../globe/gestures.ts';
import { TUNING } from '../globe/gestures.ts';

/** First guesses, not tried on real hands. */
export const DECK_TUNING = {
  /** The card's height, as a share of the picture's height. */
  sizeMin: 0.3,
  sizeMax: 0.96,
  /** The card moves this far for each unit the two-finger hand moves. */
  moveGain: 1,
  /**
   * The two-finger pose must show this long to start a move, and may be missing this long before the move ends (seconds). In Meet
   * the pose reading drops out for two or three readings at a time; ending and restarting the move on each made it stick.
   * While it is missing the card holds still and keeps its grab, so nothing jumps.
   */
  moveDwellS: 0.12,
  moveGraceS: 0.45,
  /** Resizing: the card's height changes by this share of the picture for each palm length the thumb and index move apart. */
  sizePerGap: 0.5,
  /**
   * Slack in the resize, in palm lengths: the gap has to move this far before the size follows, and after a change one way it
   * has to come back twice this far before the size goes the other way. It takes up the tracker's jitter and the small closing
   * of the fingers when a person relaxes after making it big.
   */
  gapBacklash: 0.1,
  /**
   * Swiping. In Meet the hands are read on the page's own thread, often only 8 to 12 times a second, and a fast hand blurs and
   * is lost for a reading or two. So a swipe is judged from where the hand was when the stroke began to where it is now, over
   * however many readings there are: it must travel this far (picture heights) in one direction...
   */
  swipeTravel: 0.2,
  /** ...at this average speed at least (picture heights per second)... */
  swipeAvgSpeed: 0.7,
  /** ...within this long (seconds). */
  swipeMaxS: 0.75,
  /** Readings older than this are forgotten; a hand lost for longer than this starts again (seconds). */
  swipeWindowS: 0.9,
  swipeLostS: 0.45,
  /** A step back the other way smaller than this (picture heights) is jitter and does not end the stroke. */
  swipeBacktrack: 0.03,
  /** After a swipe, no other for this long (seconds). */
  swipeCooldownS: 0.8,
  /** For this long after a swipe, one the other way must be at least this share as fast, so the hand coming back does not count. */
  swipeReverseS: 1.4,
  swipeReverseShare: 0.85,
  /** The resize shape has to hold this long to count, and may flicker this long without ending (seconds). */
  foldDwellS: 0.2,
  foldGraceS: 0.25,
  /** How quickly the measured gap follows the hand, as a time constant in seconds (it is noisy). */
  gapTau: 0.08,
};

export type DeckMode = 'off' | 'idle' | 'armed' | 'still' | 'move' | 'resize';

/** The card as it is now. `ready` is false while no file is open: then the hands do nothing to it. */
export interface DeckCard {
  ready: boolean;
  visible: boolean;
  center: Vec2;
  size: number;
}

export interface DeckHands {
  mode: DeckMode;
  /** Open the card here, this tall. */
  open?: { center: Vec2; size: number };
  /** Move the card's middle here. */
  center?: Vec2;
  /** Make the card this tall. */
  size?: number;
  /** The hand that is moving or resizing the card. */
  hand?: 'a' | 'b';
  /** Go to another sheet: 1 the next one, -1 the previous one. */
  turn?: 1 | -1;
  events: string[];
}

/** One reading of a hand, for following a swipe: when, where across, and its shape. */
interface Sample {
  t: number;
  x: number;
  open: boolean;
  /** The shape of another gesture (two fingers, the resize shape, a pinch): a swipe does not run through it. */
  other: boolean;
}

type SideKey = 'a' | 'b';

export class DeckGestures {
  private mode: DeckMode = 'idle';
  private lastT: number | null = null;
  private armLost = 0;
  private lastPalm = TUNING.palmDefault;
  private twoFor = { a: 0, b: 0 };
  private twoGap = { a: 0, b: 0 };
  private foldFor = { a: 0, b: 0 };
  private foldGap = { a: 0, b: 0 };
  /** The thumb-to-index gap, smoothed, per hand. */
  private gapS = { a: 0, b: 0 };
  /** Moving: which hand, where it was when it took hold, and where the card was then. */
  private grab: { hand: SideKey; from: Vec2; center: Vec2 } | null = null;
  /**
   * Resizing: which hand; `eff` is the gap with the slack taken out (it follows the hand only once the hand has moved more than
   * the slack); the size is `size` when `eff` is at `base`.
   */
  private squeeze: { hand: SideKey; eff: number; base: number; size: number } | null = null;
  /** Recent readings of each hand, for swipes, when each hand was last seen, and the last swipe that changed the sheet. */
  private trail: { a: Sample[]; b: Sample[] } = { a: [], b: [] };
  private seenAt = { a: -Infinity, b: -Infinity };
  private lastSwipe: { t: number; sign: number; speed: number } | null = null;

  reset(): void {
    this.mode = 'idle';
    this.armLost = 0;
    this.twoFor = { a: 0, b: 0 };
    this.twoGap = { a: 0, b: 0 };
    this.foldFor = { a: 0, b: 0 };
    this.foldGap = { a: 0, b: 0 };
    this.grab = null;
    this.squeeze = null;
    this.clearTrails();
  }

  private clearTrails(): void {
    this.trail = { a: [], b: [] };
  }

  /** Keeps the recent readings of one hand: a new one when the hand's position has changed (a new reading from the tracker). */
  private record(side: SideKey, h: GestureFrame['a'], t: number): void {
    const tr = this.trail[side];
    if (h.tracked) {
      const last = tr[tr.length - 1];
      if (!last || last.x !== h.pos.x) tr.push({ t, x: h.pos.x, open: !!h.open, other: !!h.two || !!h.folded || h.pinched });
      this.seenAt[side] = t;
    } else if (t - this.seenAt[side] > DECK_TUNING.swipeLostS * 1000) {
      tr.length = 0;
    }
    while (tr.length && t - tr[0].t > DECK_TUNING.swipeWindowS * 1000) tr.shift();
  }

  /**
   * Whether one hand's recent readings make a swipe: the way it went, 1 to the right, -1 to the left (as the person sees
   * themselves), or 0. The stroke runs back from the newest reading for as long as the hand keeps going the same way and
   * shows no other gesture's shape; it must start with an open hand, mostly be one, and travel far and fast enough.
   */
  private swipeOf(side: SideKey, t: number): number {
    const tr = this.trail[side];
    if (tr.length < 2) return 0;
    const end = tr[tr.length - 1];
    if (end.other) return 0;
    const step = end.x - tr[tr.length - 2].x;
    if (Math.abs(step) < 0.004) return 0; // not moving now
    const sign = step > 0 ? 1 : -1;
    // Any reading back along the stroke may be where it began: a hand held still gives no new readings, so the one before the
    // move can be much older than the move itself. The swipe counts if from some open-hand start it went far and fast enough.
    let found: { travel: number; speed: number } | null = null;
    let open = end.open ? 1 : 0;
    for (let i = tr.length - 2; i >= 0; i--) {
      const sm = tr[i];
      if (sm.other) break;
      if ((tr[i + 1].x - sm.x) * sign < -DECK_TUNING.swipeBacktrack) break; // it went back the other way here
      if (end.t - sm.t > DECK_TUNING.swipeMaxS * 1000) break;
      if (sm.open) open++;
      if (!sm.open) continue;
      const travel = (end.x - sm.x) * sign;
      const speed = travel / Math.max(0.05, (end.t - sm.t) / 1000);
      const count = tr.length - i;
      if (travel >= DECK_TUNING.swipeTravel && speed >= DECK_TUNING.swipeAvgSpeed && open * 2 >= count) {
        found = { travel, speed };
        break;
      }
    }
    if (!found) return 0;
    const speed = found.speed;
    const last = this.lastSwipe;
    if (last && t - last.t < DECK_TUNING.swipeCooldownS * 1000) return 0;
    if (last && sign !== last.sign && t - last.t < DECK_TUNING.swipeReverseS * 1000 && speed < DECK_TUNING.swipeReverseShare * last.speed) return 0;
    this.lastSwipe = { t, sign, speed };
    tr.splice(0, tr.length - 1); // this stroke is used up: the next swipe starts from here
    return sign;
  }

  private twoOk(side: SideKey): boolean {
    return this.twoFor[side] >= DECK_TUNING.moveDwellS && this.twoGap[side] <= DECK_TUNING.moveGraceS;
  }

  private foldOk(side: SideKey): boolean {
    return this.foldFor[side] >= DECK_TUNING.foldDwellS && this.foldGap[side] <= DECK_TUNING.foldGraceS;
  }

  update(f: GestureFrame, card: DeckCard): DeckHands {
    const events: string[] = [];
    const dt = this.lastT === null ? 0 : clamp((f.t - this.lastT) / 1000, 0, 0.25);
    this.lastT = f.t;
    if (!card.ready) {
      if (this.mode !== 'off') this.reset();
      this.mode = 'off';
      return { mode: 'off', events };
    }
    if (this.mode === 'off') this.mode = 'idle';

    const palms = [f.a, f.b].filter((h) => h.tracked && h.palm > 0.02).map((h) => h.palm);
    if (palms.length) this.lastPalm = palms.reduce((x, y) => x + y, 0) / palms.length;
    const palm = this.lastPalm;

    const k = 1 - Math.exp(-dt / DECK_TUNING.gapTau);
    for (const side of ['a', 'b'] as const) {
      const h = f[side];
      if (h.tracked && h.two && !h.held) {
        this.twoFor[side] += dt;
        this.twoGap[side] = 0;
      } else {
        this.twoGap[side] += dt;
        if (this.twoGap[side] > DECK_TUNING.moveGraceS) this.twoFor[side] = 0;
      }
      if (h.tracked && h.folded) {
        const first = this.foldFor[side] === 0;
        this.foldFor[side] += dt;
        this.foldGap[side] = 0;
        const g = h.gap ?? 0;
        this.gapS[side] = first ? g : this.gapS[side] + (g - this.gapS[side]) * k;
      } else {
        this.foldGap[side] += dt;
        if (this.foldGap[side] > DECK_TUNING.foldGraceS) this.foldFor[side] = 0;
      }
    }

    const both = f.a.held && f.b.held;
    const grabbing = both && f.a.pinched && f.b.pinched;
    const xs = f.xScale ?? 1;
    const reach = Math.hypot((f.a.pos.x - f.b.pos.x) * xs, f.a.pos.y - f.b.pos.y);
    const between: Vec2 = { x: (f.a.pos.x + f.b.pos.x) / 2, y: (f.a.pos.y + f.b.pos.y) / 2 };

    // ---- the card is hidden: the opening gesture, as for the globe
    // the readings for swipes are kept on every frame; a hand that the tracker labels as the other one after a gap keeps its trail
    for (const [me, other] of [['a', 'b'], ['b', 'a']] as const) {
      if (f[me].tracked && !f[other].tracked && this.trail[me].length === 0 && this.trail[other].length && f.t - this.seenAt[other] <= DECK_TUNING.swipeLostS * 1000) {
        this.trail[me] = this.trail[other];
        this.trail[other] = [];
      }
    }
    this.record('a', f.a, f.t);
    this.record('b', f.b, f.t);

    if (!card.visible) {
      this.clearTrails();
      if (this.mode !== 'idle' && this.mode !== 'armed') {
        // it was put away (from the panel): start again
        this.grab = null;
        this.squeeze = null;
        this.mode = 'idle';
      }
      if (this.mode === 'idle') {
        if (both && reach < TUNING.armPalms * palm) {
          this.mode = 'armed';
          this.armLost = 0;
          events.push('armed');
        }
      } else if (!both) {
        this.armLost += dt;
        if (this.armLost > TUNING.armGraceS) {
          this.mode = 'idle';
          events.push('disarmed');
        }
      } else {
        this.armLost = 0;
        if (grabbing && reach > TUNING.openPalms * palm) {
          this.mode = 'still';
          events.push('open');
          return { mode: this.mode, open: { center: between, size: card.size }, events };
        }
      }
      return { mode: this.mode, events };
    }

    // ---- the card is showing. Both hands pinched does nothing (two hands only open it).
    if (both) {
      if (this.mode === 'move' || this.mode === 'resize') events.push('still');
      this.mode = 'still';
      this.grab = null;
      this.squeeze = null;
      this.clearTrails();
      return { mode: this.mode, events };
    }
    const swipeA = this.swipeOf('a', f.t);
    const swipeB = this.swipeOf('b', f.t);
    const mover: SideKey | null = this.twoOk('a') && !f.b.pinched ? 'a' : this.twoOk('b') && !f.a.pinched ? 'b' : null;
    // the resize hand: one hand only in the folded shape (with both folded, it is not clear which one means it)
    const foldA = this.foldOk('a');
    const foldB = this.foldOk('b');
    const sizer: SideKey | null = foldA && !foldB ? 'a' : foldB && !foldA ? 'b' : null;

    // carry on with what is under way, else start what the hands show; a move wins over a resize when both are shown
    let next: 'move' | 'resize' | null = null;
    if (this.mode === 'resize' && this.squeeze && sizer === this.squeeze.hand) next = 'resize';
    else if (this.mode === 'move' && this.grab && mover === this.grab.hand) next = 'move';
    else if (mover) next = 'move';
    else if (sizer) next = 'resize';

    if (next === 'move' && mover && f[mover].tracked) {
      if (this.mode !== 'move' || !this.grab || this.grab.hand !== mover) {
        this.grab = { hand: mover, from: { ...f[mover].pos }, center: { ...card.center } };
        events.push('move');
      }
      this.mode = 'move';
      this.squeeze = null;
      if (!f[mover].two) {
        // The pose is not showing on this frame: a flicker of the tracker, or the fingers coming down. Hold still but keep the
        // grab: if the fingers come back within the grace time, the card carries on from the same grab (no travel is lost);
        // if they do not, the grace runs out and it lets go, so a hand moving away as the fingers drop does not drag it.
        return { mode: this.mode, hand: mover, events };
      }
      const p = f[mover].pos;
      const center = { x: this.grab.center.x + (p.x - this.grab.from.x) * DECK_TUNING.moveGain, y: this.grab.center.y + (p.y - this.grab.from.y) * DECK_TUNING.moveGain };
      return { mode: this.mode, center, hand: mover, events };
    }

    if (next === 'resize' && sizer && f[sizer].tracked) {
      if (this.mode !== 'resize' || !this.squeeze || this.squeeze.hand !== sizer) {
        this.squeeze = { hand: sizer, eff: this.gapS[sizer], base: this.gapS[sizer], size: card.size };
        events.push('resize');
      }
      this.mode = 'resize';
      this.grab = null;
      if (!f[sizer].folded) return { mode: this.mode, hand: sizer, events }; // a flicker: hold, keep the grip (as for the move)
      const q = this.squeeze;
      const g = this.gapS[sizer];
      const B = DECK_TUNING.gapBacklash;
      // the slack: `eff` stays put while the gap moves within B of it, and is dragged along once it goes further
      if (g > q.eff + B) q.eff = g - B;
      else if (g < q.eff - B) q.eff = g + B;
      let size = q.size + (q.eff - q.base) * DECK_TUNING.sizePerGap;
      // at the largest or smallest size, spreading or closing further builds up nothing: coming back starts to act at once (after the slack)
      if (size > DECK_TUNING.sizeMax) {
        q.base = q.eff - (DECK_TUNING.sizeMax - q.size) / DECK_TUNING.sizePerGap;
        size = DECK_TUNING.sizeMax;
      } else if (size < DECK_TUNING.sizeMin) {
        q.base = q.eff - (DECK_TUNING.sizeMin - q.size) / DECK_TUNING.sizePerGap;
        size = DECK_TUNING.sizeMin;
      }
      if (Math.abs(size - card.size) < 1e-4) return { mode: this.mode, hand: sizer, events };
      return { mode: this.mode, size, hand: sizer, events };
    }

    // nothing is being moved or resized: a swipe changes the sheet. To the person's left (x falling, as they see themselves) is the
    // next sheet, as when swiping a phone.
    const swipe = swipeA || swipeB;
    if (swipe) {
      if (this.mode === 'move' || this.mode === 'resize') events.push('still');
      this.mode = 'still';
      this.grab = null;
      this.squeeze = null;
      events.push(swipe < 0 ? 'next' : 'previous');
      return { mode: this.mode, turn: swipe < 0 ? 1 : -1, events };
    }

    if (this.mode === 'move' || this.mode === 'resize') events.push('still');
    this.mode = 'still';
    this.grab = null;
    this.squeeze = null;
    return { mode: this.mode, events };
  }
}
