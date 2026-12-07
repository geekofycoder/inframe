// Reading which fingers are out, from a hand's 21 points. `lm` is the points flattened as [x0, y0, z0, x1, ...] in the
// tracker's picture. Distances only, never "above" or "left of", so it does not matter which way the hand points.
// Erasable TypeScript only, so this also runs under plain `node file.ts`.

/** How far each finger reaches: wrist to fingertip over wrist to that finger's knuckle. About 2 when straight, under 1 when curled. */
export interface Reach {
  index: number;
  middle: number;
  ring: number;
  pinky: number;
}

/** Not measured on real hands yet: these are first guesses from the shape of a hand, and are meant to be tuned. */
export const POSE_TUNING = {
  /** At least this far counts as a straight finger. */
  extended: 1.65,
  /** No further than this counts as a curled finger. Between the two, the finger is neither. */
  curled: 1.45,
  /** A hand pinching this tightly (thumb tip to index tip over palm length) is not showing two fingers. */
  pinchAbove: 0.6,
};

function gap(lm: number[], a: number, b: number, aspect: number): number {
  return Math.hypot((lm[a * 3] - lm[b * 3]) * aspect, lm[a * 3 + 1] - lm[b * 3 + 1]);
}

function ratio(lm: number[], mcp: number, tip: number, aspect: number): number {
  const base = gap(lm, 0, mcp, aspect);
  return base > 1e-6 ? gap(lm, 0, tip, aspect) / base : 0;
}

export function reach(lm: number[], aspect: number): Reach {
  return {
    index: ratio(lm, 5, 8, aspect),
    middle: ratio(lm, 9, 12, aspect),
    ring: ratio(lm, 13, 16, aspect),
    pinky: ratio(lm, 17, 20, aspect),
  };
}

/** Index and middle fingers straight, ring and pinky curled, and not pinching: the pose that spins the globe. */
export function isTwoFingers(r: Reach, pinchRatio: number): boolean {
  return (
    r.index >= POSE_TUNING.extended &&
    r.middle >= POSE_TUNING.extended &&
    r.ring <= POSE_TUNING.curled &&
    r.pinky <= POSE_TUNING.curled &&
    pinchRatio > POSE_TUNING.pinchAbove
  );
}
