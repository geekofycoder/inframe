// Hands with a chosen pose, for the offline and browser checks: the tracker's 21 points, built from where the hand is,
// which way it points and what it is doing. Not anatomy: just enough that the readings (pinch, how far each finger
// reaches, where the fingertips are) come out as they would from a real hand. Erasable TypeScript only.

import { add, lerp, mul, sub } from '../common/geometry.ts';
import type { Vec2 } from '../common/geometry.ts';
import type { RawHandLike } from '../common/hand-input.ts';

export type Pose = 'open' | 'pinch' | 'pinch-curled' | 'two' | 'fist';

/** The hand's 21 points, in picture heights, with the wrist at the origin and the fingers pointing along `angle`. */
function shape(pose: Pose, angle: number, palm: number): Vec2[] {
  const d: Vec2 = { x: Math.cos(angle), y: Math.sin(angle) };
  const q: Vec2 = { x: -d.y, y: d.x };
  const wrist: Vec2 = { x: 0, y: 0 };
  const pts: Vec2[] = new Array<Vec2>(21);
  pts[0] = wrist;
  // Knuckles: the middle one a palm length out, the others spread either side of it and slightly shorter.
  const knuckle = (offset: number, back: number): Vec2 => add(add(wrist, mul(d, palm * (1 - back))), mul(q, offset * palm));
  const mcp: Record<number, Vec2> = { 5: knuckle(-0.3, 0.04), 9: knuckle(0, 0), 13: knuckle(0.3, 0.04), 17: knuckle(0.58, 0.1) };
  const reachOut = (finger: number): number => (finger === 9 ? 1.0 : finger === 5 ? 0.92 : finger === 13 ? 0.9 : 0.72);
  const extended = (finger: number): boolean => {
    if (pose === 'open') return true;
    if (pose === 'pinch') return finger !== 5;
    if (pose === 'pinch-curled') return false;
    if (pose === 'two') return finger === 5 || finger === 9;
    return false;
  };
  for (const finger of [5, 9, 13, 17]) {
    const base = mcp[finger];
    pts[finger] = base;
    // Straight: the tip a full finger beyond the knuckle (about twice the palm from the wrist). Curled: the tip back by the palm.
    const tip = extended(finger) ? add(base, mul(d, palm * reachOut(finger))) : sub(add(base, mul(d, palm * 0.1)), mul(d, palm * 0.28));
    pts[finger + 3] = tip;
    pts[finger + 1] = lerp(base, tip, 0.35);
    pts[finger + 2] = lerp(base, tip, 0.7);
  }
  // The thumb: out to the side, or reaching across to meet the index finger, or tucked in.
  const thumbBase = add(wrist, mul(q, -0.22 * palm));
  let thumbTip: Vec2;
  if (pose === 'pinch' || pose === 'pinch-curled') thumbTip = add(pts[8], mul(q, -0.02 * palm));
  else if (pose === 'open') thumbTip = add(thumbBase, add(mul(d, palm * 0.55), mul(q, -0.55 * palm)));
  else thumbTip = add(mcp[13], mul(d, palm * 0.05));
  pts[4] = thumbTip;
  for (let i = 1; i <= 3; i++) pts[i] = lerp(thumbBase, thumbTip, i / 4);
  if (pose === 'pinch' || pose === 'pinch-curled') {
    // The index finger bends down to the thumb, so the two tips meet in front of the hand.
    const meet = add(add(wrist, mul(d, palm * 1.55)), mul(q, -0.12 * palm));
    pts[8] = meet;
    pts[4] = add(meet, mul(q, -0.01 * palm));
    pts[6] = lerp(pts[5], meet, 0.35);
    pts[7] = lerp(pts[5], meet, 0.7);
    for (let i = 1; i <= 3; i++) pts[i] = lerp(thumbBase, pts[4], i / 4);
  }
  return pts;
}

/**
 * A hand in this pose, placed so that its `anchor` is at `target` (picture heights, x mirrored like a mirror): the point
 * where the thumb and index fingertips meet for a pinch, or the tip of the index finger otherwise.
 */
export function poseHand(
  pose: Pose,
  target: Vec2,
  label: 'Left' | 'Right',
  aspect: number,
  opts: { angle?: number; palm?: number; score?: number } = {},
): RawHandLike {
  const angle = opts.angle ?? -Math.PI / 2;
  const palm = opts.palm ?? 0.13;
  const rel = shape(pose, angle, palm);
  const anchor = pose === 'pinch' || pose === 'pinch-curled' ? lerp(rel[4], rel[8], 0.5) : rel[8];
  const shift = sub(target, anchor);
  const lm: number[] = [];
  for (const p of rel) {
    const s = add(p, shift);
    // The tracker's picture is not mirrored: x_raw = 1 - X / aspect.
    lm.push(1 - s.x / aspect, s.y, 0);
  }
  return { label, score: opts.score ?? 0.97, lm };
}
