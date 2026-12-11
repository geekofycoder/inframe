// Offline checks for the laser pointer: it comes up when turned on, follows the index fingertip whatever the hand is doing (no pose
// to wait for), keeps up with a moving hand, outlasts the tracker's dropouts, holds a while and fades out when no hand is in
// view, and is where the person sees their own fingertip in Meet's mirrored picture. Hands are synthetic (src/hands/synthetic.ts),
// fed at the rates the tracker gives (about 30 a second at best, 8 to 12 with dropouts in Meet). Drawing is run against a recording
// stand-in for the canvas.
import { HandRig } from '../src/hands/rig.ts';
import { poseHand } from '../src/hands/synthetic.ts';
import type { Pose } from '../src/hands/synthetic.ts';
import type { RawHandLike } from '../src/common/hand-input.ts';
import { HOLD_MS, Laser } from '../src/meet/laser.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};
const near = (a: number, b: number, e = 0.01): boolean => Math.abs(a - b) < e;
const ASPECT = 16 / 9;

/** A hand in `pose` whose index fingertip is at raw (camera picture) x, y: poseHand wants x mirrored, in picture heights. */
const hand = (pose: Pose, rawX: number, rawY: number, label: 'Left' | 'Right' = 'Right'): RawHandLike => poseHand(pose, { x: (1 - rawX) * ASPECT, y: rawY }, label, ASPECT);

type Reading = RawHandLike[] | undefined;
class Run {
  rig = new HandRig(ASPECT, ASPECT);
  laser: Laser;
  t = 100000;
  live = true;
  private nextReading = 0;
  constructor(reduce = false) {
    this.laser = new Laser(() => {}, reduce);
  }
  /** Runs `ms` of 16 ms frames; a reading comes every `every` ms from `reading()` (undefined = the tracker is silent). */
  go(ms: number, reading: () => Reading, every = 66): void {
    const end = this.t + ms;
    while (this.t < end) {
      this.t += 16;
      if (this.t >= this.nextReading) {
        const r = reading();
        if (r) this.rig.push(this.t, r);
        this.nextReading = this.t + every;
      }
      this.rig.tick(this.t);
      this.laser.update(this.t, this.rig.frame(this.t), this.live);
    }
  }
}
const at = (pose: Pose, x = 0.3, y = 0.4, label: 'Left' | 'Right' = 'Right') => (): Reading => [hand(pose, x, y, label)];

// ---- the rig carries the fingertip, not mirrored, whatever the pose
{
  for (const pose of ['open', 'fist', 'two'] as const) {
    const rig = new HandRig(ASPECT, ASPECT);
    rig.push(1000, [hand(pose, 0.3, 0.4)]);
    const f = rig.frame(1000);
    const hit = f.a.tracked ? f.a : f.b;
    check(`rig: the index fingertip of a hand that is ${pose} is where the camera sees it (0.3, 0.4)`, hit.tracked && near(hit.tip.x, 0.3, 0.003) && near(hit.tip.y, 0.4, 0.003), JSON.stringify(hit.tip));
  }
  const rig = new HandRig(ASPECT, ASPECT);
  rig.push(1000, [hand('open', 0.3, 0.4)]);
  rig.tick(1400);
  check('rig: once the tracker goes quiet the hand is lost', !rig.frame(1400).a.tracked && !rig.frame(1400).b.tracked);
}

// ---- off, and turned on
{
  const run = new Run();
  run.live = false;
  run.go(500, at('open'));
  check('off: the laser is off at first, and shows nothing even with a hand in view', !run.laser.on && !run.laser.drawing());
  run.laser.setOn(true);
  check('off: turning it on is the person\'s switch', run.laser.on);
}
{
  // turned on with no hand in view: the dot comes up at the middle, so it is plain it is on
  const run = new Run();
  run.go(160, () => []);
  const i = run.laser.info();
  check('on, no hand: a dot is up at once, at the middle of the video', run.laser.isShowing() && near(i.x, 0.5, 0.01) && near(i.y, 0.5, 0.01) && i.alpha > 0.9, JSON.stringify(i));
  run.go(HOLD_MS - 400, () => []);
  check('on, no hand: and it stays for a while', run.laser.isShowing());
  run.go(700, () => []);
  check('on, no hand: then it goes quietly, with nothing left to draw', !run.laser.isShowing() && !run.laser.drawing());
  run.go(300, at('open', 0.7, 0.6));
  check('on, a hand comes back: the dot comes up on it', run.laser.isShowing() && near(run.laser.info().x, 0.7, 0.02) && near(run.laser.info().y, 0.6, 0.02), JSON.stringify(run.laser.info()));
}

// ---- following the hand, in any pose
for (const pose of ['open', 'fist', 'two', 'pinch'] as const) {
  const run = new Run();
  run.go(150, at(pose, 0.3, 0.4));
  const i = run.laser.info();
  // a pinch's own point is where the thumb and index meet: its index tip is a little off it
  const e = pose === 'pinch' ? 0.1 : 0.012;
  check(`follow: a hand that is ${pose} gets the dot at once (no pose to wait for, nothing to hold up)`, run.laser.isShowing() && near(i.x, 0.3, e) && near(i.y, 0.4, e) && i.alpha > 0.9, JSON.stringify(i));
}
{
  // the pose changes while it moves: the dot does not drop or jump
  const run = new Run();
  let t = 0;
  let worst = 0;
  const poses: Pose[] = ['open', 'fist', 'two', 'open', 'fist'];
  let prev = 0.3;
  run.go(300, at('open', 0.3, 0.4));
  for (let k = 0; k < 5; k++) {
    run.go(300, () => [hand(poses[k], 0.3, 0.4)]);
    worst = Math.max(worst, Math.abs(run.laser.info().x - prev));
    prev = run.laser.info().x;
    t++;
  }
  check('follow: opening, closing and curling the fingers while the hand stays does not drop or move the dot', run.laser.isShowing() && worst < 0.01, `most it moved ${worst.toFixed(4)}`);
}
{
  // keeping up: a hand crossing the picture, read 30 a second and 10 a second. The dot trails the fingertip by how much?
  for (const [every, limit] of [[33, 0.035], [100, 0.085]] as const) {
    const run = new Run();
    run.go(300, at('open', 0.2, 0.5), every);
    const start = run.t;
    let worst = 0;
    const SPEED = 0.6; // pictures per second: a brisk sweep
    const fingerAt = (): number => 0.2 + (SPEED * (run.t - start)) / 1000;
    run.go(900, () => [hand('open', Math.min(0.9, fingerAt()), 0.5)], every);
    // sample the lag every frame in a second pass
    const run2 = new Run();
    run2.go(300, at('open', 0.2, 0.5), every);
    const s2 = run2.t;
    const lags: number[] = [];
    let end = run2.t + 900;
    let next = 0;
    while (run2.t < end) {
      run2.t += 16;
      if (run2.t >= next) {
        run2.rig.push(run2.t, [hand('open', Math.min(0.9, 0.2 + (SPEED * (run2.t - s2)) / 1000), 0.5)]);
        next = run2.t + every;
      }
      run2.rig.tick(run2.t);
      run2.laser.update(run2.t, run2.rig.frame(run2.t), true);
      if (run2.t - s2 > 300) lags.push(Math.min(0.9, 0.2 + (SPEED * (run2.t - s2)) / 1000) - run2.laser.info().x);
    }
    worst = Math.max(...lags);
    check(`keeping up: sweeping at ${SPEED} of the picture a second, read ${Math.round(1000 / every)} times a second, the dot trails the fingertip by at most ${(limit * 100).toFixed(1)}% of the picture`, worst < limit && Math.min(...lags) > -0.02, `trails by ${(worst * 100).toFixed(1)}% at worst`);
  }
}
{
  // stopped: a still hand gives a still dot (no shimmer from the filters)
  const run = new Run();
  run.go(500, at('open', 0.4, 0.4), 33);
  const a = run.laser.info();
  run.go(400, at('open', 0.4, 0.4), 33);
  const b = run.laser.info();
  check('still: a hand that is still gives a dot that is still', Math.abs(a.x - b.x) < 0.002 && Math.abs(a.y - b.y) < 0.002);
}

// ---- dropouts and two hands
{
  const run = new Run();
  run.go(500, at('open', 0.3, 0.4));
  run.go(700, () => undefined); // the tracker says nothing for 0.7 s
  check('dropout: a tracker that goes quiet for 0.7 s leaves the dot where the hand was', run.laser.isShowing() && near(run.laser.info().x, 0.3, 0.02) && near(run.laser.info().y, 0.4, 0.02), JSON.stringify(run.laser.info()));
  run.go(500, () => []); // it sees no hand
  check('dropout: and a hand out of view for a second and a half still leaves it', run.laser.isShowing());
  run.go(HOLD_MS, () => []);
  check('dropout: for good out of view, it fades out after a while', !run.laser.isShowing());
}
{
  const run = new Run();
  run.go(600, () => [hand('open', 0.3, 0.4, 'Left')]);
  run.go(400, () => [hand('open', 0.3, 0.4, 'Left'), hand('open', 0.8, 0.7, 'Right')]);
  check('two hands: the hand that had the dot keeps it', near(run.laser.info().x, 0.3, 0.05) && near(run.laser.info().y, 0.4, 0.05), JSON.stringify(run.laser.info()));
  run.go(500, () => [hand('open', 0.8, 0.7, 'Right')]);
  check('two hands: and when only the other is left, the dot goes to it', near(run.laser.info().x, 0.8, 0.03) && near(run.laser.info().y, 0.7, 0.03), JSON.stringify(run.laser.info()));
}

// ---- turned off, and reduced motion
{
  const run = new Run();
  run.go(600, at('open'));
  check('live: the dot is up', run.laser.isShowing());
  run.live = false;
  run.go(400, at('open'));
  check('live: turned off (or the mode left) it goes, even with a hand in view, and nothing is left to draw', !run.laser.drawing());
  run.live = true;
  run.go(150, at('open'));
  check('live: and turned on again it comes straight back on the hand', run.laser.isShowing() && near(run.laser.info().x, 0.3, 0.02));
}
{
  const run = new Run(true);
  run.go(48, at('open'));
  check('reduced motion: the dot is fully up at once and fully gone at once', run.laser.isShowing() && run.laser.info().alpha === 1);
  run.live = false;
  run.go(48, at('open'));
  check('reduced motion: gone at once', run.laser.info().alpha === 0);
}

// ---- the mirror: what the person sees of themselves in Meet is the sent video flipped left and right
{
  // a hand placed where the person sees it in their mirrored picture (poseHand's own units): 0.3 of the way across, 0.45 down
  const run = new Run();
  run.go(400, () => [poseHand('open', { x: 0.3 * ASPECT, y: 0.45 }, 'Right', ASPECT)]);
  const d = run.laser.info();
  const inTheirMirror = { x: 1 - d.x, y: d.y }; // the sent video flipped, as Meet draws it for them
  check('mirror: in the picture Meet shows the person, the dot is on their fingertip (0.3, 0.45)', near(inTheirMirror.x, 0.3, 0.01) && near(inTheirMirror.y, 0.45, 0.01), JSON.stringify(inTheirMirror));
  check('mirror: and in the video everyone else gets, it is on the other side of the same slide (0.7)', near(d.x, 0.7, 0.01));
}

// ---- what is drawn
{
  const calls: string[] = [];
  const arcs: { x: number; y: number; r: number }[] = [];
  let alpha = -1;
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    fill() {},
    stroke() {},
    set globalAlpha(v: number) {
      alpha = v;
    },
    set fillStyle(v: unknown) {
      calls.push(String(v));
    },
    set strokeStyle(v: unknown) {
      calls.push(String(v));
    },
    set lineWidth(_v: number) {},
    createRadialGradient: () => ({ addColorStop() {} }),
    arc(x: number, y: number, r: number) {
      arcs.push({ x, y, r });
    },
  } as unknown as CanvasRenderingContext2D;
  const run = new Run();
  run.go(600, at('open', 0.25, 0.5));
  run.laser.draw(ctx, 1280, 720);
  const core = arcs[1];
  check('draw: a red dot at the fingertip, in the sent video\'s pixels (0.25 x 1280 = 320, 0.5 x 720 = 360)', !!core && near(core.x, 320, 3) && near(core.y, 360, 3) && calls.includes('#ff2626'), JSON.stringify(core));
  check('draw: big enough to see on a 720 line video (about 8 px) and not a blob', !!core && core.r >= 5 && core.r <= 14, String(core?.r));
  check('draw: fully opaque once up', alpha === run.laser.info().alpha && alpha > 0.95, String(alpha));
  const quiet = new Run();
  quiet.live = false;
  const before = arcs.length;
  quiet.go(100, at('open'));
  quiet.laser.draw(ctx, 1280, 720);
  check('draw: nothing is drawn when there is no dot', arcs.length === before);
}

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nAll laser checks passed');
