// The hands as the gestures need them, from the HandRig (rig.ts). Erasable TypeScript only, so the offline checks run it.

import type { Vec2 } from '../common/geometry.ts';

/** One hand. Positions are in picture heights, with x mirrored like a mirror (as the person sees themselves). */
export interface HandIn {
  tracked: boolean;
  /** The fingers are closed, debounced: a flicker or a short loss does not let go. Use it for "still holding". */
  held: boolean;
  /** The fingers are closed right now, not debounced. */
  pinched: boolean;
  /** The two-finger pose (index and middle up) is showing right now. */
  two: boolean;
  /** The tip of the index finger in the camera's own picture (0 to 1 across and down, NOT mirrored), eased a little. Whatever the hand is doing. */
  tip: Vec2;
  /** Where the thumb and index fingertips meet. */
  pos: Vec2;
  /** Horizontal speed of the index fingertip, in picture heights per second, from several timestamped readings. */
  vx: number;
  palm: number;
}

export interface GestureFrame {
  /** Milliseconds. */
  t: number;
  /** When the tracker last gave a result (milliseconds), so a reader can tell new readings from the same one seen again. */
  readAt?: number;
  /**
   * How much wider the drawing is stretched than the camera's own picture: the camera's width over its height, divided by the
   * drawing's. Palm lengths are measured on the camera's picture. 1 when the two have the same shape.
   */
  xScale?: number;
  /** The hand on the left of the picture, and the one on the right. */
  a: HandIn;
  b: HandIn;
}
