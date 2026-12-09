// What the hands do to the presentation card in Meet: they move it, and resize it with both hands. Opening, zooming and
// changing slide are done with the mouse and keyboard on the panel (the person asked for that, 7 December 2026; the two-hand
// opening, the one-hand resize and the swipe of earlier versions were removed; the two-hand resize came back on 9 December).
// The panel's "Lock my gestures" stops all of it (main.ts). No camera, drawing or DOM in here: it is fed the same
// hand frames as the globe's gestures (from a HandRig) and the card as it is now, and says where to move the card. Erasable
// TypeScript only, so the offline checks run it under plain `node`.
//
//   card showing:  two fingers (index and middle) up on one hand, the other hand not pinching -> move: the card follows that
//                  hand, as far as the hand goes
//                  both hands pinched -> resize: spreading them makes the card bigger, bringing them together smaller, from
//                  the size it had when they took hold; a small change in the spread is ignored, so a hand that shakes or
//                  relaxes a little does not change it
//                  anything else -> it stays where it was left
//
// With two cards in the video (the main card and the text card), a move takes the card nearest the hand when it takes hold, and a
// resize the card nearest the middle of the two pinches; that card stays the one held until the hands let go.
//
// Positions are the gestures' own: picture heights, x mirrored like the person's own preview, so the card follows the hand in
// what the person sees.

import type { Vec2 } from '../common/geometry.ts';
import { clamp, dist } from '../common/geometry.ts';
import type { GestureFrame } from '../hands/types.ts';

/** First guesses, not tried on real hands. */
export const DECK_TUNING = {
  /** The card moves this far for each unit the two-finger hand moves. */
  moveGain: 1,
  /**
   * The two-finger pose must show this long to start a move, and may be missing this long before the move ends (seconds). In Meet
   * the pose reading drops out for two or three readings at a time; ending and restarting the move on each made it stick.
   * While it is missing the card holds still and keeps its grab, so nothing jumps.
   */
  moveDwellS: 0.12,
  moveGraceS: 0.45,
  /** The spread between the pinches may change by this share before the size follows (the old one-hand resize was too touchy). */
  resizeDeadZone: 0.1,
  /** A spread shorter than this (picture heights) is too close to measure against. */
  minSpread: 0.05,
};

export type DeckMode = 'off' | 'still' | 'move' | 'resize';

/** The card as it is now. The hands do nothing unless a file is open (`ready`) and the card is showing. */
export interface DeckCard {
  ready: boolean;
  visible: boolean;
  center: Vec2;
  size: number;
  /** Where it is drawn (gesture units: picture heights, x mirrored), to find the card nearest a hand. */
  box?: { x: number; y: number; w: number; h: number };
}

export interface DeckHands {
  mode: DeckMode;
  /** Move the card's middle here. */
  center?: Vec2;
  /** The hand that is moving the card. */
  hand?: 'a' | 'b';
  /** Resizing: the card's size over its size when both hands took hold ('resize' in events marks that moment). */
  scale?: number;
  /** Which of the cards passed in is moved or resized. */
  card?: number;
  events: string[];
}

type SideKey = 'a' | 'b';

export class DeckGestures {
  private mode: DeckMode = 'off';
  private lastT: number | null = null;
  private twoFor = { a: 0, b: 0 };
  private twoGap = { a: 0, b: 0 };
  /** Moving: which hand, where it was when it took hold, and where the card was then. */
  private grab: { hand: SideKey; from: Vec2; center: Vec2; card: number } | null = null;
  /** Resizing: the spread between the pinches when both took hold, and which card. */
  private squeeze: number | null = null;
  private squeezed = 0;

  reset(): void {
    this.mode = 'off';
    this.twoFor = { a: 0, b: 0 };
    this.twoGap = { a: 0, b: 0 };
    this.grab = null;
    this.squeeze = null;
  }

  private twoOk(side: SideKey): boolean {
    return this.twoFor[side] >= DECK_TUNING.moveDwellS && this.twoGap[side] <= DECK_TUNING.moveGraceS;
  }

  /** `cards`: the main card, or the main card and the text card. Only those with something in the video take part. */
  update(f: GestureFrame, cards: DeckCard | DeckCard[]): DeckHands {
    const list = Array.isArray(cards) ? cards : [cards];
    const events: string[] = [];
    const dt = this.lastT === null ? 0 : clamp((f.t - this.lastT) / 1000, 0, 0.25);
    this.lastT = f.t;
    const live = (i: number): boolean => !!list[i] && list[i].ready && list[i].visible;
    if (!list.some((_, i) => live(i))) {
      if (this.mode !== 'off') this.reset();
      return { mode: 'off', events };
    }
    // the card held was taken out of the video: let go of it
    if ((this.grab && !live(this.grab.card)) || (this.squeeze !== null && !live(this.squeezed))) {
      this.grab = null;
      this.squeeze = null;
      this.mode = 'still';
    }
    const nearest = (p: Vec2): number => {
      let best = -1;
      let bestD = Infinity;
      list.forEach((c, i) => {
        if (!live(i)) return;
        const b = c.box;
        const d = b ? Math.hypot(Math.max(b.x - p.x, 0, p.x - (b.x + b.w)), Math.max(b.y - p.y, 0, p.y - (b.y + b.h))) : dist(p, c.center);
        if (d <= bestD) { // a tie (the hand on both): the later card, drawn on top, wins
          bestD = d;
          best = i;
        }
      });
      return best;
    };
    if (this.mode === 'off') this.mode = 'still';

    for (const side of ['a', 'b'] as const) {
      const h = f[side];
      if (h.tracked && h.two && !h.held) {
        this.twoFor[side] += dt;
        this.twoGap[side] = 0;
      } else {
        this.twoGap[side] += dt;
        if (this.twoGap[side] > DECK_TUNING.moveGraceS) this.twoFor[side] = 0;
      }
    }

    const both = f.a.held && f.b.held;
    if (both && f.a.tracked && f.b.tracked) {
      const spread = Math.max(dist(f.a.pos, f.b.pos), DECK_TUNING.minSpread);
      if (this.mode !== 'resize' || this.squeeze === null) {
        this.squeeze = spread;
        this.squeezed = nearest({ x: (f.a.pos.x + f.b.pos.x) / 2, y: (f.a.pos.y + f.b.pos.y) / 2 });
        this.grab = null;
        events.push('resize');
      }
      this.mode = 'resize';
      const r = spread / this.squeeze;
      const dz = 1 + DECK_TUNING.resizeDeadZone;
      return { mode: this.mode, scale: r > dz ? r / dz : r < 1 / dz ? r * dz : 1, card: this.squeezed, events };
    }
    if (this.mode === 'resize' && both) return { mode: this.mode, card: this.squeezed, events }; // a hand lost for a moment: hold still
    this.squeeze = null;
    const mover: SideKey | null = both ? null : this.twoOk('a') && !f.b.pinched ? 'a' : this.twoOk('b') && !f.a.pinched ? 'b' : null;
    const keep = this.mode === 'move' && this.grab && mover === this.grab.hand;

    if ((keep || mover) && mover && f[mover].tracked) {
      if (!keep || !this.grab) {
        const i = nearest(f[mover].pos);
        this.grab = { hand: mover, from: { ...f[mover].pos }, center: { ...list[i].center }, card: i };
        events.push('move');
      }
      this.mode = 'move';
      if (!f[mover].two) {
        // The pose is not showing on this frame: a flicker of the tracker, or the fingers coming down. Hold still but keep the
        // grab: if the fingers come back within the grace time, the card carries on from the same grab (no travel is lost);
        // if they do not, the grace runs out and it lets go, so a hand moving away as the fingers drop does not drag it.
        return { mode: this.mode, hand: mover, card: this.grab.card, events };
      }
      const g = this.grab;
      const p = f[mover].pos;
      const center = { x: g.center.x + (p.x - g.from.x) * DECK_TUNING.moveGain, y: g.center.y + (p.y - g.from.y) * DECK_TUNING.moveGain };
      return { mode: this.mode, center, hand: mover, card: g.card, events };
    }

    if (this.mode === 'move' || this.mode === 'resize') events.push('still');
    this.mode = 'still';
    this.grab = null;
    return { mode: this.mode, events };
  }
}
