// Offline checks of the gestures, driven by scripted hands at the rates a real camera gives: tracker results at 15 Hz,
// frames at 60 Hz. No browser or camera. Run: npm test
//
// The hands are built by src/globe/synthetic.ts, so a check that a pose is recognised proves the code does what the
// thresholds say, not that the thresholds suit real hands. Those have not been tried yet.
const src = new URL('../src/', import.meta.url).href;
const { HandRig, sidewaysSpeed } = await import(src + 'globe/hand-rig.ts');
const { GestureMachine, TUNING } = await import(src + 'globe/gestures.ts');
const { poseHand } = await import(src + 'globe/synthetic.ts');
const { reach, isTwoFingers } = await import(src + 'globe/pose.ts');
const { pinchRatio } = await import(src + 'common/hand-math.ts');

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
};

const ASPECT = 16 / 9;
type Pose = 'open' | 'pinch' | 'pinch-curled' | 'two' | 'fist' | 'size';
interface Key {
  t: number;
  pose: Pose;
  at: { x: number; y: number };
  lost?: boolean;
  angle?: number;
  /** For the 'size' pose: thumb tip to index tip, in palm lengths. */
  gap?: number;
}
interface Script {
  left: Key[];
  right: Key[];
  /** Added to every position, as tracker noise, each result. */
  jitter?: number;
  palm?: number;
  /** Tracker results per second (15 if not given). In Meet, where the hands are read on the page's thread, often 8 to 12. */
  rate?: number;
}

/** The hand at time t: the pose of the last key at or before t, moving in a straight line toward the next key if it has the same pose. */
function at(keys: Key[], t: number): Key | null {
  let i = -1;
  for (let k = 0; k < keys.length; k++) if (keys[k].t <= t) i = k;
  if (i < 0) return null;
  const a = keys[i];
  const b = keys[i + 1];
  if (!b || b.pose !== a.pose || a.lost || b.lost) return a;
  const u = (t - a.t) / (b.t - a.t);
  const gap = a.gap !== undefined && b.gap !== undefined ? a.gap + (b.gap - a.gap) * u : a.gap;
  return { ...a, gap, at: { x: a.at.x + (b.at.x - a.at.x) * u, y: a.at.y + (b.at.y - a.at.y) * u } };
}

interface Frame {
  t: number;
  state: ReturnType<InstanceType<typeof GestureMachine>['update']>;
}

let seed = 11;
const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;

/** Runs a script through the rig and the gestures, and returns what the gestures said at every drawn frame. */
function run(script: Script, seconds: number, machine = new GestureMachine(ASPECT)): { frames: Frame[]; machine: InstanceType<typeof GestureMachine> } {
  const rig = new HandRig(ASPECT, ASPECT);
  const frames: Frame[] = [];
  const palm = script.palm ?? 0.13;
  let nextResult = 0;
  for (let t = 0; t <= seconds + 1e-9; t += 1 / 60) {
    const ms = 1_000_000 + t * 1000;
    if (t >= nextResult) {
      nextResult += 1 / 15;
      const hands = [];
      for (const [label, keys] of [['Left', script.left], ['Right', script.right]] as const) {
        const k = at(keys, t);
        if (!k || k.lost) continue;
        const j = script.jitter ?? 0;
        hands.push(poseHand(k.pose, { x: k.at.x + rnd() * j, y: k.at.y + rnd() * j }, label, ASPECT, { palm, angle: k.angle }));
      }
      rig.push(ms, hands);
    }
    rig.tick(ms);
    frames.push({ t, state: machine.update(rig.frame(ms)) });
  }
  return { frames, machine };
}

const last = (f: Frame[]): Frame => f[f.length - 1];
const events = (f: Frame[]): string[] => f.flatMap((x) => x.state.events);
const L = (x: number, y = 0.5): { x: number; y: number } => ({ x, y });

// Where the hands are: left and right of the middle of the picture (1.78 wide).
const MID = ASPECT / 2;
const together = 0.1; // pinch points 0.1 apart: under a palm length (0.13)
const apart = 0.52; // ...and 0.52 apart: four palm lengths

/** Both hands pinch together, then spread: the globe opens. Starts at t0, opens by t0 + 1.2. */
function openKeys(t0 = 0.2): { left: Key[]; right: Key[] } {
  return {
    left: [
      { t: 0, pose: 'open', at: L(MID - 0.4, 0.7) },
      { t: t0, pose: 'open', at: L(MID - 0.4, 0.7) },
      { t: t0 + 0.5, pose: 'pinch', at: L(MID - together / 2) },
      { t: t0 + 1.0, pose: 'pinch', at: L(MID - together / 2) },
      { t: t0 + 1.6, pose: 'pinch', at: L(MID - apart / 2) },
    ],
    right: [
      { t: 0, pose: 'open', at: L(MID + 0.4, 0.7) },
      { t: t0, pose: 'open', at: L(MID + 0.4, 0.7) },
      { t: t0 + 0.5, pose: 'pinch', at: L(MID + together / 2) },
      { t: t0 + 1.0, pose: 'pinch', at: L(MID + together / 2) },
      { t: t0 + 1.6, pose: 'pinch', at: L(MID + apart / 2) },
    ],
  };
}

// ---- the readings -------------------------------------------------------------------------------------------------
{
  const reading = (pose: Pose, angle: number): { two: boolean; pinch: number } => {
    const h = poseHand(pose, L(0.9), 'Left', ASPECT, { angle });
    const pr = pinchRatio(h.lm, ASPECT);
    return { two: isTwoFingers(reach(h.lm, ASPECT), pr), pinch: pr };
  };
  const angles = [-Math.PI / 2, -Math.PI / 4, 0, Math.PI / 4, Math.PI / 2, Math.PI];
  check('pose: two fingers is recognised at every angle', angles.every((a) => reading('two', a).two));
  check('pose: a pinching hand is never two fingers (middle, ring, pinky out or curled)', angles.every((a) => !reading('pinch', a).two && !reading('pinch-curled', a).two));
  check('pose: an open flat hand and a fist are never two fingers', angles.every((a) => !reading('open', a).two && !reading('fist', a).two));
  check('pose: a pinch reads as a pinch, and an open hand does not', reading('pinch', -1.5).pinch < 0.35 && reading('open', -1.5).pinch > 0.55);
}

// ---- opening the globe --------------------------------------------------------------------------------------------
{
  const { frames } = run({ ...openKeys() }, 3);
  const s = last(frames).state;
  check('open: pinch together, then pull apart, opens the globe', s.visible && events(frames).includes('open'), `mode ${s.mode}`);
  check('open: it passes through "armed" first', events(frames).indexOf('armed') >= 0 && events(frames).indexOf('armed') < events(frames).indexOf('open'));
  const opened = frames.find((f) => f.state.events.includes('open'))!;
  check('open: it is in the middle of the hands, sized to their spread', Math.abs(opened.state.center.x - MID) < 0.06 && opened.state.diameter > 0.2, `centre ${opened.state.center.x.toFixed(2)}, diameter ${opened.state.diameter.toFixed(2)}`);
  check('open: before that, nothing is shown', frames.filter((f) => f.t < 0.6).every((f) => !f.state.visible));
}
{
  const wide = { left: [{ t: 0, pose: 'pinch' as Pose, at: L(MID - 0.3) }], right: [{ t: 0, pose: 'pinch' as Pose, at: L(MID + 0.3) }] };
  check('open: two pinches that start far apart do not open it', !last(run(wide, 3).frames).state.visible);
  const flap = openKeys();
  const letGo = (keys: Key[], x: number): Key[] => [...keys.slice(0, 4), { t: 2.2, pose: 'open', at: L(x, 0.7) }];
  const { frames } = run({ left: letGo(flap.left, MID - 0.4), right: letGo(flap.right, MID + 0.4) }, 3.5);
  check('open: armed and then let go without spreading disarms, and nothing opens', events(frames).includes('disarmed') && !last(frames).state.visible);
}
{
  const k = openKeys();
  // The right hand is lost for 0.3 s at the closest point, when two hands are nearest to overlapping.
  const withLoss = { left: k.left, right: [...k.right.slice(0, 3), { t: 0.95, pose: 'pinch' as Pose, at: L(MID + together / 2), lost: true }, { t: 1.25, pose: 'pinch' as Pose, at: L(MID + together / 2) }, ...k.right.slice(4)] };
  const { frames } = run(withLoss, 3.5);
  check('open: a hand lost 0.3 s at the closest point still lets it open', last(frames).state.visible, events(frames).join(','));
  const bk = openKeys();
  const wider = (keys: Key[], sign: number): Key[] => keys.map((k) => (k.t >= 1.8 ? { ...k, at: { x: MID + sign * 0.45, y: k.at.y } } : k));
  const bigPalm = run({ left: wider(bk.left, -1), right: wider(bk.right, 1), palm: 0.2 }, 3);
  check('open: with bigger hands (closer camera) the same gesture still works', last(bigPalm.frames).state.visible);
  const farOnly = { left: [{ t: 0, pose: 'pinch' as Pose, at: L(MID - 0.16) }], right: [{ t: 0, pose: 'pinch' as Pose, at: L(MID + 0.16) }], palm: 0.2 };
  check('open: thresholds scale with the hand: 0.32 apart is "together" for big hands', events(run(farOnly, 2).frames).includes('armed'));
}

// ---- a camera and a window of different shapes -------------------------------------------------------------------
// Positions come from the camera's picture, so hands keep their real size and shape; the window then stretches them.
{
  const runShaped = (cameraAspect: number, viewAspect: number, spreadStart: number, spreadEnd: number, seconds = 3.5) => {
    const rig = new HandRig(cameraAspect, viewAspect);
    const machine = new GestureMachine(viewAspect);
    const mid = cameraAspect / 2;
    const frames: Frame[] = [];
    let next = 0;
    for (let t = 0; t <= seconds; t += 1 / 60) {
      const ms = 1_000_000 + t * 1000;
      if (t >= next) {
        next += 1 / 15;
        // Pinch together at `spreadStart` apart from 0.5 s, then pull apart to `spreadEnd` between 1.4 s and 2.2 s.
        const open = t < 0.5;
        const spread = t < 1.4 ? spreadStart : t < 2.2 ? spreadStart + ((spreadEnd - spreadStart) * (t - 1.4)) / 0.8 : spreadEnd;
        const pose: Pose = open ? 'open' : 'pinch';
        rig.push(ms, [poseHand(pose, { x: mid - spread / 2, y: 0.5 }, 'Left', cameraAspect), poseHand(pose, { x: mid + spread / 2, y: 0.5 }, 'Right', cameraAspect)]);
      }
      rig.tick(ms);
      frames.push({ t, state: machine.update(rig.frame(ms)) });
    }
    return frames;
  };
  const shapes: [string, number, number][] = [['a 4:3 camera in a 16:9 window', 4 / 3, 16 / 9], ['a 16:9 camera in a 4:3 window', 16 / 9, 4 / 3], ['a 4:3 camera in a tall window', 4 / 3, 0.6], ['a wide 2:1 camera in a square window', 2, 1]];
  for (const [name, cam, view] of shapes) {
    // 0.2 apart on the camera's own picture is under the arm distance (1.8 palms of 0.13 = 0.234), whatever the window's shape.
    const f = runShaped(cam, view, 0.2, 0.5);
    check(`shape: ${name}: pinching 0.2 apart arms it, and pulling apart opens it`, events(f).includes('armed') && last(f).state.visible, events(f).join(','));
    const wide = runShaped(cam, view, 0.3, 0.5);
    check(`shape: ${name}: pinches 0.3 apart (past the arm distance) are not "together"`, !events(wide).includes('armed'));
  }
}

// ---- moving and resizing ------------------------------------------------------------------------------------------
function opened(extra: { left: Key[]; right: Key[] }, seconds: number, jitter = 0): ReturnType<typeof run> {
  const k = openKeys();
  return run({ left: [...k.left, ...extra.left], right: [...k.right, ...extra.right], jitter }, seconds);
}
{
  const t = 2.2;
  const { frames } = opened(
    {
      left: [{ t, pose: 'pinch', at: L(MID - apart / 2) }, { t: t + 1, pose: 'pinch', at: L(MID - 0.9 - 0.3) }],
      right: [{ t, pose: 'pinch', at: L(MID + apart / 2) }, { t: t + 1, pose: 'pinch', at: L(MID - 0.9 + 0.3) }],
    },
    4,
  );
  const s = last(frames).state;
  check('move: the globe follows both pinches to a new place', Math.abs(s.center.x - (MID - 0.9)) < 0.04, `centre ${s.center.x.toFixed(2)} (want ${(MID - 0.9).toFixed(2)})`);
  check('move: and is resized to their new spread', Math.abs(s.diameter - TUNING.diameterPerSpread * 0.6) < 0.04, `diameter ${s.diameter.toFixed(2)}`);
  const mid = frames.find((f) => f.t > t + 0.4)!.state;
  check('move: it glides there rather than jumping', mid.center.x > MID - 0.9 && mid.center.x < MID);
}
{
  const t = 2.2;
  const big = opened({ left: [{ t, pose: 'pinch', at: L(MID - 0.5) }, { t: t + 0.5, pose: 'pinch', at: L(MID - 1.5) }], right: [{ t, pose: 'pinch', at: L(MID + apart / 2) }, { t: t + 0.5, pose: 'pinch', at: L(MID + 1.5) }] }, 4);
  const small = opened({ left: [{ t, pose: 'pinch', at: L(MID - 0.26) }, { t: t + 0.5, pose: 'pinch', at: L(MID - 0.11) }], right: [{ t, pose: 'pinch', at: L(MID + 0.26) }, { t: t + 0.5, pose: 'pinch', at: L(MID + 0.11) }] }, 4);
  check('move: the size stops at its largest and smallest', Math.abs(last(big.frames).state.diameter - TUNING.diameterMax) < 0.01 && Math.abs(last(small.frames).state.diameter - TUNING.diameterMin) < 0.01, `${last(big.frames).state.diameter.toFixed(2)} / ${last(small.frames).state.diameter.toFixed(2)}`);
}

// ---- spinning -----------------------------------------------------------------------------------------------------
const HOLD = 2.3; // the moment the globe is open and the hands are free to do something else
/** Left hand pinches and stays; the right hand shows two fingers and does `moves`. `swap` gives the hands each other's part. */
function spinScript(moves: Key[], swap = false, angle?: number): { left: Key[]; right: Key[] } {
  const pincher: Key[] = [{ t: HOLD, pose: 'pinch', at: L(MID - 0.35) }, { t: HOLD + 0.2, pose: 'pinch', at: L(MID - 0.5, 0.8) }];
  const raised: Key[] = [{ t: HOLD, pose: 'open', at: L(MID + 0.45, 0.6) }, ...moves.map((m) => ({ ...m, angle }))];
  return swap ? { left: raised.map((k) => ({ ...k, at: { x: 2 * MID - k.at.x, y: k.at.y } })), right: pincher.map((k) => ({ ...k, at: { x: 2 * MID - k.at.x, y: k.at.y } })) } : { left: pincher, right: raised };
}
const swipe = (t: number, from: number, to: number, sec: number, y = 0.6): Key[] => [{ t, pose: 'two', at: L(from, y) }, { t: t + sec, pose: 'two', at: L(to, y) }];
{
  const stillTwo: Key[] = [{ t: HOLD + 0.3, pose: 'two', at: L(MID + 0.45, 0.6) }];
  const { frames } = opened(spinScript(stillTwo), 5);
  const s = last(frames).state;
  check('spin: one pinch and two fingers on the other hand spins it', s.mode === 'spin' && events(frames).includes('spin'), `mode ${s.mode}`);
  check('spin: at the default speed until swiped', Math.abs(s.spin - TUNING.spinDefault) < 0.1, `${s.spin.toFixed(2)} rad/s`);
  check('spin: the globe actually turns', s.yaw > 1.5, `yaw ${s.yaw.toFixed(2)}`);
  check('spin: the globe stayed open the whole way from move to spin', frames.filter((f) => f.t > 1.9).every((f) => f.state.visible));
}
{
  const right = opened(spinScript([...swipe(HOLD + 0.3, MID + 0.2, MID + 0.2, 0.5), ...swipe(HOLD + 1.0, MID + 0.2, MID + 0.6, 0.3)]), 6).frames;
  const left = opened(spinScript([...swipe(HOLD + 0.3, MID + 0.6, MID + 0.6, 0.5), ...swipe(HOLD + 1.0, MID + 0.6, MID + 0.2, 0.3)]), 6).frames;
  check('swipe: a swipe to the right spins it faster to the right', last(right).state.spin > 3, `${last(right).state.spin.toFixed(2)} rad/s`);
  check('swipe: a swipe to the left reverses it', last(left).state.spin < -3, `${last(left).state.spin.toFixed(2)} rad/s`);
  const hard = opened(spinScript([...swipe(HOLD + 0.3, MID, MID, 0.5), ...swipe(HOLD + 1.0, MID, MID + 3, 0.5)]), 6).frames;
  check('swipe: the speed has an upper limit', last(hard).state.spin <= TUNING.spinMax + 1e-6 && last(hard).state.spin > 8, `${last(hard).state.spin.toFixed(2)} rad/s`);
  const speed = sidewaysSpeed([0, 66, 133, 200, 266, 333].map((ms, i) => ({ t: 1000 + ms, x: 1 + (i / 5) * 0.4 })), 1333);
  check('swipe: a 0.3 s swipe is only five readings, and its speed still comes out right', Math.abs(speed - 1.2 * 1.0) < 0.15 || Math.abs(speed - 1.33) < 0.2, `${speed.toFixed(2)} (true 1.2 to 1.33)`);
}
{
  const swapped = opened(spinScript([...swipe(HOLD + 0.3, MID + 0.3, MID + 0.3, 0.5), ...swipe(HOLD + 1.0, MID + 0.3, MID + 0.7, 0.3)], true), 6).frames;
  check('swap: the right hand can pinch and the left show two fingers', events(swapped).includes('spin'), `mode ${last(swapped).state.mode}`);
  const tilted = opened(spinScript([{ t: HOLD + 0.3, pose: 'two', at: L(MID + 0.45, 0.6) }], false, Math.PI / 4), 5).frames;
  const sideways = opened(spinScript([{ t: HOLD + 0.3, pose: 'two', at: L(MID + 0.45, 0.6) }], false, Math.PI / 2), 5).frames;
  check('swap: two fingers held at an angle (45 and 90 degrees) still spins it', last(tilted).state.mode === 'spin' && last(sideways).state.mode === 'spin');
}
{
  // After a swipe right, the hand returns left: slowly, then briskly. Neither should reverse the spin.
  const keys = [...swipe(HOLD + 0.3, MID + 0.2, MID + 0.2, 0.4), ...swipe(HOLD + 0.7, MID + 0.2, MID + 0.6, 0.3), ...swipe(HOLD + 1.0, MID + 0.6, MID + 0.15, 0.7)];
  const { frames } = opened(spinScript(keys), 6);
  const mins = frames.filter((f) => f.t > HOLD + 1.2).map((f) => f.state.spin);
  check('swipe: the hand coming back after a swipe does not reverse the spin', Math.min(...mins) > 0, `lowest ${Math.min(...mins).toFixed(2)} rad/s`);
}
{
  const { frames } = opened(spinScript([{ t: HOLD + 0.3, pose: 'two', at: L(MID + 0.45, 0.6) }], false), 8, 0.005);
  const spins = frames.filter((f) => f.t > HOLD + 1.2).map((f) => f.state.spin);
  check('swipe: tracker noise on a held pose does not read as a swipe', Math.max(...spins.map((x) => Math.abs(x - TUNING.spinDefault))) < 0.25, `range ${Math.min(...spins).toFixed(2)} to ${Math.max(...spins).toFixed(2)}`);
}
{
  const lost: Key[] = [{ t: HOLD + 0.3, pose: 'two', at: L(MID + 0.45, 0.6) }, { t: HOLD + 2.0, pose: 'two', at: L(MID + 0.45, 0.6), lost: true }, { t: HOLD + 2.2, pose: 'two', at: L(MID + 0.45, 0.6) }];
  const { frames } = opened(spinScript(lost), 7);
  const evs = events(frames);
  check('spin: two fingers lost for 0.2 s does not stop the spin', !evs.slice(evs.indexOf('spin') + 1).includes('coast'), evs.join(','));
  const long: Key[] = [{ t: HOLD + 0.3, pose: 'two', at: L(MID + 0.45, 0.6) }, { t: HOLD + 2.0, pose: 'two', at: L(MID + 0.45, 0.6), lost: true }, { t: HOLD + 2.8, pose: 'two', at: L(MID + 0.45, 0.6) }];
  const longer = opened(spinScript(long), 7).frames;
  check('spin: lost for 0.8 s it coasts, and picks the spin up again when the pose is back', events(longer).includes('coast') && last(longer).state.mode === 'spin');
}

// ---- negatives: poses that must not spin it ----------------------------------------------------------------------
for (const [name, pose] of [['an open flat hand', 'open'], ['a fist', 'fist']] as const) {
  const { frames } = opened(spinScript([{ t: HOLD + 0.3, pose, at: L(MID + 0.45, 0.6) }]), 5);
  check(`negative: one pinch and ${name} does not spin it`, !events(frames).includes('spin') && Math.abs(last(frames).state.spin) < 0.01, `mode ${last(frames).state.mode}`);
}
{
  const both: Key[] = [{ t: HOLD + 0.3, pose: 'two', at: L(MID + 0.45, 0.6) }];
  const bothTwo = opened({ left: [{ t: HOLD + 0.3, pose: 'two', at: L(MID - 0.45, 0.6) }], right: both }, 5).frames;
  check('negative: two fingers on both hands, no pinch, does not spin it', !events(bothTwo).includes('spin'));
}

// ---- coasting and catching ----------------------------------------------------------------------------------------
{
  const fast = [...swipe(HOLD + 0.3, MID + 0.2, MID + 0.2, 0.4), ...swipe(HOLD + 0.7, MID + 0.2, MID + 0.6, 0.3), { t: HOLD + 1.2, pose: 'open' as Pose, at: L(MID + 0.6, 0.6) }];
  const { frames } = opened(spinScript(fast), 16);
  const coast = frames.filter((f) => f.state.mode === 'coast' && f.t > HOLD + 1.3);
  const spins = coast.map((f) => Math.abs(f.state.spin));
  check('coast: letting go lets it coast', coast.length > 100 && events(frames).includes('coast'));
  check('coast: the spin only ever falls', spins.every((v, i) => i === 0 || v <= spins[i - 1] + 1e-9));
  check('coast: and comes to a stop', Math.abs(last(frames).state.spin) < 0.01, `${last(frames).state.spin.toFixed(3)} rad/s at the end`);
  check('coast: the globe is still open and where it was', last(frames).state.visible && Math.abs(last(frames).state.center.x - MID) < 0.2);
}
{
  const fast = [...swipe(HOLD + 0.3, MID + 0.2, MID + 0.2, 0.4), ...swipe(HOLD + 0.7, MID + 0.2, MID + 0.6, 0.3), { t: HOLD + 1.2, pose: 'open' as Pose, at: L(MID + 0.6, 0.6) }];
  const base = spinScript(fast);
  const catchAt = HOLD + 2.2;
  const { frames } = opened(
    {
      left: [...base.left, { t: catchAt, pose: 'pinch', at: L(MID - 0.3, 0.5) }],
      right: [...base.right, { t: catchAt, pose: 'pinch', at: L(MID + 0.3, 0.5) }],
    },
    catchAt + 2,
  );
  const before = frames.find((f) => f.t > catchAt - 0.1)!.state;
  const s = last(frames).state;
  check('catch: pinching with both hands stops a spinning globe', before.spin > 1 && Math.abs(s.spin) < 1e-6 && events(frames).includes('catch'), `${before.spin.toFixed(2)} -> ${s.spin.toFixed(2)} rad/s`);
  check('catch: and goes back to moving it, without it ever closing', s.mode === 'move' && frames.filter((f) => f.t > 1.9).every((f) => f.state.visible));
}

// ---- the mouse and the page's buttons ----------------------------------------------------------------------------
// They act on the same globe as the hands do, through methods on the gesture machine.
{
  const { facing } = await import(src + 'globe/view.ts');
  const NONE = { tracked: false, held: false, pinched: false, two: false, pos: { x: 0, y: 0 }, vx: 0, palm: 0 };
  const run1 = (m: InstanceType<typeof GestureMachine>, from: number, seconds: number, every = 1 / 60) => {
    let s = m.update({ t: from, a: NONE, b: NONE });
    for (let t = every; t <= seconds + 1e-9; t += every) s = m.update({ t: from + t * 1000, a: NONE, b: NONE });
    return s;
  };
  const fresh = () => {
    const m = new GestureMachine(ASPECT);
    m.update({ t: 0, a: NONE, b: NONE });
    return m;
  };

  {
    const m = fresh();
    check('mouse: nothing is shown until it is asked for', !run1(m, 0, 0.2).visible);
    m.show();
    const s = run1(m, 300, 0.1);
    check('mouse: show() opens it in the middle, at its size, and leaves the hands free to take it', s.visible && Math.abs(s.center.x - MID) < 1e-9 && s.center.y === 0.5 && s.mode === 'idle');
    m.hide();
    check('mouse: hide() puts it away again', !run1(m, 600, 0.1).visible);
  }
  {
    const m = fresh();
    m.show();
    m.turn(0.5, 0.2);
    const s = run1(m, 0, 0.05);
    check('mouse: turn() moves the yaw and the tilt by what it is given, and stops any spin', Math.abs(s.yaw - 0.5) < 1e-9 && Math.abs(s.tilt - (0.4 + 0.2)) < 1e-9 && s.spin === 0);
    m.turn(0, 5);
    check('mouse: the tilt never goes past 1.3 rad, so a pole never reaches the middle', run1(m, 100, 0.05).tilt === 1.3);
    m.turn(0, -9);
    check('mouse: nor the other way', run1(m, 200, 0.05).tilt === -1.3);
  }
  {
    const m = fresh();
    m.show();
    m.fling(2);
    const s0 = run1(m, 0, 0.1);
    const s6 = run1(m, 100, 8);
    check('mouse: fling() sets it coasting, and it slows to a stop on its own', s0.mode === 'coast' && s0.spin > 1.5 && Math.abs(s6.spin) < 0.05 && s6.yaw > 1, `${s0.spin.toFixed(2)} -> ${s6.spin.toFixed(2)} rad/s, turned ${s6.yaw.toFixed(2)}`);
    m.fling(99);
    check('mouse: a fling is capped at the same top speed as the hands', run1(m, 9000, 0.02).spin <= TUNING.spinMax + 1e-9);
  }
  {
    const m = fresh();
    m.show(undefined, 0.5);
    m.resizeBy(10);
    check('mouse: resizing is capped at the largest size', run1(m, 0, 0.05).diameter === TUNING.diameterMax);
    m.resizeBy(0.001);
    check('mouse: and at the smallest', run1(m, 100, 0.05).diameter === TUNING.diameterMin);
    m.moveBy(99, 99);
    const s = run1(m, 200, 0.05);
    check('mouse: moving keeps the middle of the globe inside the picture', s.center.x === ASPECT && s.center.y === 1);
    m.moveTo(-5, -5);
    const t = run1(m, 300, 0.05);
    check('mouse: on every side', t.center.x === 0 && t.center.y === 0);
  }
  {
    const m = fresh();
    m.show();
    m.faceTo(77.2, 28.6);
    const mid = run1(m, 0, 0.2);
    const end = run1(m, 200, 2.5);
    const want = facing(77.2, 28.6);
    const wrap = (a: number): number => ((a % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
    check('face: it turns smoothly (not in one jump) and ends facing the place', mid.aiming && Math.abs(wrap(mid.yaw - want.yaw)) > 0.05 && !end.aiming && Math.abs(wrap(end.yaw - want.yaw)) < 1e-6 && Math.abs(end.tilt - want.tilt) < 1e-6, `yaw off by ${wrap(end.yaw - want.yaw).toExponential(1)}`);
    check('face: and then it holds still', run1(m, 5000, 1).yaw === end.yaw);
  }
  {
    // Starting just short of a full turn, facing a place a little further round must go forward, not nearly all the way back.
    const m = fresh();
    m.show();
    m.turn(6.0, 0);
    run1(m, 0, 0.05);
    const want = facing(-90 - ((6.0 + 0.2) * 180) / Math.PI, 0); // yaw 6.2 in effect
    m.faceTo(-90 - ((6.0 + 0.2) * 180) / Math.PI, 0);
    const end = run1(m, 100, 2.5);
    check('face: it takes the short way round', Math.abs(end.yaw - 6.2) < 1e-3 || Math.abs(end.yaw - (6.2 - 2 * Math.PI)) < 1e-3, `ended at ${end.yaw.toFixed(3)}; want ${want.yaw.toFixed(3)}`);
    const m2 = fresh();
    m2.show();
    m2.faceTo(77.2, 28.6);
    run1(m2, 0, 0.1);
    m2.turn(0.1, 0);
    check('face: a drag cancels it', !run1(m2, 100, 0.05).aiming);
  }
  {
    const m = fresh();
    m.show();
    check('idle spin: with none set, a still globe is not redrawn', !run1(m, 0, 1).changed);
    m.setIdleSpin(0.2);
    const a = run1(m, 2000, 0.01);
    const b = run1(m, 2100, 2);
    check('idle spin: a slow turn at the rate asked, and it counts as a change', Math.abs(b.yaw - a.yaw - 0.4) < 0.02 && b.changed, `turned ${(b.yaw - a.yaw).toFixed(3)} in 2 s`);
    m.setPaused(true);
    const c = run1(m, 5000, 1);
    check('idle spin: paused holds it still', Math.abs(c.yaw - b.yaw) < 0.02 && !c.changed);
    m.setPaused(false);
    m.faceTo(0, 0);
    const d = run1(m, 7000, 0.05);
    check('idle spin: and is off while it turns to face a place', d.aiming);
    m.hide();
    const e = run1(m, 9000, 1);
    const f = run1(m, 10100, 1);
    check('idle spin: and while the globe is hidden', Math.abs(e.yaw - f.yaw) < 1e-9);
  }
  {
    // Opened with the mouse, the hands can still take it: pinch together, pull apart, and it opens between them (the same gesture).
    const m = new GestureMachine(ASPECT);
    m.show(L(0.3, 0.3), 0.3);
    const { frames } = run({ ...openKeys() }, 3, m);
    const s = last(frames).state;
    check('hands after the mouse: pinching together and pulling apart still takes the globe to the hands', events(frames).includes('open') && Math.abs(s.center.x - MID) < 0.1 && s.visible, `centre ${s.center.x.toFixed(2)}`);
  }
  {
    const m = new GestureMachine(ASPECT);
    m.show();
    m.fling(1.5);
    const { frames } = run({ left: [{ t: 0, pose: 'pinch' as Pose, at: L(MID - 0.3) }], right: [{ t: 0, pose: 'pinch' as Pose, at: L(MID + 0.3) }] }, 1.5, m);
    check('hands after the mouse: pinching with both hands catches a globe the mouse flung', events(frames).includes('catch') && Math.abs(last(frames).state.spin) < 1e-6);
  }
  {
    const m = fresh();
    m.show();
    m.faceTo(10, 10);
    m.resetHands();
    check('resetHands(): the globe stays where it is and where it is turning', run1(m, 0, 0.05).visible && run1(m, 100, 0.05).aiming);
  }
}

// ---- a tap with one hand ------------------------------------------------------------------------------------------
{
  const { TapDetector } = await import(src + 'globe/tap.ts');
  /** Scripted hands through the rig into a tap detector. Returns every tap and when it was made. */
  const taps = (script: Script, seconds: number): { t: number; x: number; y: number }[] => {
    const rig = new HandRig(ASPECT, ASPECT);
    const det = new TapDetector();
    const found: { t: number; x: number; y: number }[] = [];
    let next = 0;
    for (let t = 0; t <= seconds + 1e-9; t += 1 / 60) {
      const ms = 1_000_000 + t * 1000;
      if (t >= next) {
        next += 1 / 15;
        const hands = [];
        for (const [label, keys] of [['Left', script.left], ['Right', script.right]] as const) {
          const k = at(keys, t);
          if (k && !k.lost) hands.push(poseHand(k.pose, k.at, label, ASPECT, { palm: 0.13 }));
        }
        rig.push(ms, hands);
      }
      rig.tick(ms);
      const hit = det.update(rig.frame(ms));
      if (hit) found.push({ t, ...hit });
    }
    return found;
  };
  const rest = (x: number): Key[] => [{ t: 0, pose: 'open', at: L(x, 0.8) }];
  const tapKeys = (x: number, y: number, hold: number): Key[] => [
    { t: 0, pose: 'open', at: L(x, y) },
    { t: 0.5, pose: 'pinch', at: L(x, y) },
    { t: 0.5 + hold, pose: 'open', at: L(x, y) },
  ];

  const one = taps({ left: tapKeys(MID - 0.2, 0.45, 0.25), right: rest(MID + 0.5) }, 2);
  check('tap: a quick pinch and let go with one hand makes one tap, where the fingers met', one.length === 1 && Math.abs(one[0].x - (MID - 0.2)) < 0.03 && Math.abs(one[0].y - 0.45) < 0.03, JSON.stringify(one));
  check('tap: the other hand works as well', taps({ left: rest(MID - 0.5), right: tapKeys(MID + 0.2, 0.5, 0.25) }, 2).length === 1);
  check('tap: a pinch held too long is not a tap', taps({ left: tapKeys(MID - 0.2, 0.45, 1.2), right: rest(MID + 0.5) }, 3).length === 0);
  const slide: Key[] = [{ t: 0, pose: 'open', at: L(MID - 0.3, 0.5) }, { t: 0.5, pose: 'pinch', at: L(MID - 0.3, 0.5) }, { t: 0.7, pose: 'pinch', at: L(MID - 0.1, 0.5) }, { t: 0.75, pose: 'open', at: L(MID - 0.1, 0.5) }];
  check('tap: a pinch that moves is a drag, not a tap', taps({ left: slide, right: rest(MID + 0.5) }, 2).length === 0);
  const both = taps({ left: tapKeys(MID - 0.3, 0.5, 0.25), right: tapKeys(MID + 0.3, 0.5, 0.25) }, 2);
  check('tap: two hands pinching together are moving the globe, not tapping', both.length === 0, JSON.stringify(both));
  const spinning = taps({ left: tapKeys(MID - 0.3, 0.5, 0.3), right: [{ t: 0, pose: 'two', at: L(MID + 0.3, 0.6) }] }, 2);
  check('tap: a pinch while the other hand shows two fingers is a spin, not a tap', spinning.length === 0);
  const lost = taps({ left: [{ t: 0, pose: 'open', at: L(MID - 0.2) }, { t: 0.5, pose: 'pinch', at: L(MID - 0.2) }, { t: 0.7, pose: 'pinch', at: L(MID - 0.2), lost: true }], right: rest(MID + 0.5) }, 2);
  check('tap: a hand that is lost while pinching is not a tap', lost.length === 0);
  check('tap: two taps in a row make two', taps({ left: [...tapKeys(MID - 0.2, 0.5, 0.2), { t: 1.6, pose: 'pinch', at: L(MID - 0.2, 0.5) }, { t: 1.85, pose: 'open', at: L(MID - 0.2, 0.5) }], right: rest(MID + 0.5) }, 3).length === 2);
}

// ---- the instructions ---------------------------------------------------------------------------------------------
{
  const { STEPS, stepFor } = await import(src + 'globe/guidance.ts');
  const modes = ['idle', 'armed', 'move', 'spin', 'coast'];
  check('guidance: one step for each state the gestures can be in, in order', STEPS.map((x: { mode: string }) => x.mode).join() === modes.join());
  check('guidance: every state points at its own step', modes.every((m) => stepFor(m).mode === m));
  check('guidance: every step has a title, a full instruction and a short hint', STEPS.every((x: { title: string; text: string; hint: string }) => x.title && x.text.length > x.hint.length && x.hint));
}

// ---- the dashboard card in Meet (src/meet/deck-gestures.ts): open, move with two fingers, resize with both hands pinched ----
{
  const { DeckGestures, DECK_TUNING } = await import(src + 'meet/deck-gestures.ts');
  interface Card { ready: boolean; visible: boolean; center: { x: number; y: number }; size: number }
  /** Runs a script through a rig and the dashboard's gestures, doing to a card what they say, as main.ts does. */
  const runDeck = (script: Script, seconds: number, card: Card): { card: Card; modes: string[]; events: string[]; trail: { t: number; card: Card }[]; turns: number[] } => {
    const rig = new HandRig(ASPECT, ASPECT);
    const g = new DeckGestures();
    const modes: string[] = [];
    const evs: string[] = [];
    const trail: { t: number; card: Card }[] = [];
    const turns: number[] = [];
    let nextResult = 0;
    for (let t = 0; t <= seconds + 1e-9; t += 1 / 60) {
      const ms = 1_000_000 + t * 1000;
      if (t >= nextResult) {
        nextResult += 1 / (script.rate ?? 15);
        const hands = [];
        for (const [label, keys] of [['Left', script.left], ['Right', script.right]] as const) {
          const k = at(keys, t);
          if (!k || k.lost) continue;
          hands.push(poseHand(k.pose, k.at, label, ASPECT, { palm: script.palm ?? 0.13, gap: k.gap }));
        }
        rig.push(ms, hands);
      }
      rig.tick(ms);
      const h = g.update(rig.frame(ms), card);
      if (h.open) card = { ...card, visible: true, center: h.open.center, size: h.open.size };
      if (h.center) card = { ...card, center: h.center };
      if (h.size !== undefined) card = { ...card, size: h.size };
      if (h.turn) turns.push(h.turn);
      if (modes[modes.length - 1] !== h.mode) modes.push(h.mode);
      evs.push(...h.events);
      trail.push({ t, card });
    }
    return { card, modes, events: evs, trail, turns };
  };
  const hidden = (): Card => ({ ready: true, visible: false, center: { x: 0.5, y: 0.5 }, size: 0.5 });
  const shown = (x = MID, y = 0.5, size = 0.6): Card => ({ ready: true, visible: true, center: { x, y }, size });

  const opened = runDeck(openKeys(), 2.2, hidden());
  check('dashboard hands: pinching with both hands together and pulling apart opens the card between the hands', opened.card.visible && opened.events.includes('open') && Math.abs(opened.card.center.x - MID) < 0.03 && Math.abs(opened.card.center.y - 0.5) < 0.03, `${opened.modes.join('>')} at ${opened.card.center.x.toFixed(2)},${opened.card.center.y.toFixed(2)}`);
  check('dashboard hands: it opens at the size it had (two hands only open it; pulling further does not resize it)', opened.card.size === 0.5, opened.card.size.toFixed(2));
  check('dashboard hands: with no file open, the same gesture does nothing', !runDeck(openKeys(), 2.2, { ...hidden(), ready: false }).card.visible);

  // two fingers up on one hand: the card follows that hand, as far as it goes
  const move = runDeck({ left: [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }, { t: 1.5, pose: 'two', at: L(1.0, 0.4) }, { t: 2.2, pose: 'two', at: L(1.0, 0.4) }], right: [] }, 2.4, shown(0.7, 0.5));
  check('dashboard hands: two fingers up and moving the hand moves the card the same distance, the same way', move.events.includes('move') && Math.abs(move.card.center.x - 1.1) < 0.04 && Math.abs(move.card.center.y - 0.3) < 0.04, `${move.modes.join('>')} to ${move.card.center.x.toFixed(2)},${move.card.center.y.toFixed(2)}`);
  check('dashboard hands: moving does not change its size', move.card.size === 0.6);
  const lowered = runDeck({ left: [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }, { t: 1.2, pose: 'two', at: L(0.9, 0.6) }, { t: 1.3, pose: 'open', at: L(0.9, 0.6) }, { t: 1.6, pose: 'open', at: L(1.3, 0.2) }, { t: 2.2, pose: 'open', at: L(1.3, 0.2) }], right: [] }, 2.4, shown(0.7, 0.5));
  check('dashboard hands: dropping the two fingers lets go: moving the open hand afterwards leaves the card where it was put', Math.abs(lowered.card.center.x - 1.0) < 0.05 && Math.abs(lowered.card.center.y - 0.5) < 0.04 && lowered.modes[lowered.modes.length - 1] === 'still', `${lowered.modes.join('>')} at ${lowered.card.center.x.toFixed(2)},${lowered.card.center.y.toFixed(2)}`);
  const flick: Key[] = [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }];
  for (const f of [0.8, 1.0, 1.2]) {
    const x = (t: number): number => 0.6 + 0.4 * Math.min(1, Math.max(0, (t - 0.5) / 1.0));
    flick.push({ t: f - 0.05, pose: 'two', at: L(x(f - 0.05), 0.6) }, { t: f, pose: 'open', at: L(x(f), 0.6) }, { t: f + 0.067, pose: 'two', at: L(x(f + 0.067), 0.6) });
  }
  flick.push({ t: 1.5, pose: 'two', at: L(1.0, 0.6) }, { t: 2.0, pose: 'two', at: L(1.0, 0.6) });
  const flicker = runDeck({ left: flick, right: [] }, 2.2, shown(0.7, 0.5));
  check('dashboard hands: a pose that flickers off for one reading mid-move loses no travel (the card still ends 0.4 across)', Math.abs(flicker.card.center.x - 1.1) < 0.02, `${flicker.modes.join('>')} at ${flicker.card.center.x.toFixed(3)}`);
  const blip: Key[] = [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }, { t: 0.9, pose: 'two', at: L(0.76, 0.6) }, { t: 0.92, pose: 'open', at: L(0.77, 0.6) }, { t: 1.25, pose: 'two', at: L(0.9, 0.6) }, { t: 1.6, pose: 'two', at: L(1.0, 0.6) }, { t: 2.2, pose: 'two', at: L(1.0, 0.6) }];
  const blipped = runDeck({ left: blip, right: [], rate: 10 }, 2.4, shown(0.7, 0.5));
  check('dashboard hands: at 10 readings a second, the two-finger pose missing for a third of a second mid-move does not stop the move (no restart), and no travel is lost', Math.abs(blipped.card.center.x - 1.1) < 0.02 && blipped.modes.join('>') === 'still>move', `${blipped.modes.join('>')} at ${blipped.card.center.x.toFixed(3)}`);
  const openHand = runDeck({ left: [{ t: 0, pose: 'open', at: L(0.6, 0.6) }, { t: 1.5, pose: 'open', at: L(1.2, 0.3) }], right: [{ t: 0, pose: 'fist', at: L(1.4, 0.6) }, { t: 1.5, pose: 'fist', at: L(1.0, 0.3) }] }, 1.8, shown(0.7, 0.5));
  check('dashboard hands: an open hand or a fist moving about does not move it', openHand.card.center.x === 0.7 && openHand.card.center.y === 0.5 && openHand.card.size === 0.6, openHand.modes.join('>'));

  // both hands pinched, with the card showing: nothing (two hands only open it)
  const twoPinch = (dx: number): { left: Key[]; right: Key[] } => ({
    left: [{ t: 0, pose: 'open', at: L(MID - 0.15, 0.6) }, { t: 0.2, pose: 'pinch', at: L(MID - 0.15, 0.6) }, { t: 0.7, pose: 'pinch', at: L(MID - 0.15, 0.6) }, { t: 1.6, pose: 'pinch', at: L(MID - 0.15 - dx, 0.6) }, { t: 2.0, pose: 'pinch', at: L(MID - 0.15 - dx, 0.6) }],
    right: [{ t: 0, pose: 'open', at: L(MID + 0.15, 0.6) }, { t: 0.2, pose: 'pinch', at: L(MID + 0.15, 0.6) }, { t: 0.7, pose: 'pinch', at: L(MID + 0.15, 0.6) }, { t: 1.6, pose: 'pinch', at: L(MID + 0.15 + dx, 0.6) }, { t: 2.0, pose: 'pinch', at: L(MID + 0.15 + dx, 0.6) }],
  });
  const twoHands = runDeck(twoPinch(0.15), 2.2, shown(0.5, 0.45, 0.5));
  check('dashboard hands: with the card showing, both hands pinched and spread does nothing to it (two hands only open it)', twoHands.card.size === 0.5 && twoHands.card.center.x === 0.5 && !twoHands.modes.includes('resize') && !twoHands.modes.includes('move'), twoHands.modes.join('>'));

  // one hand, middle, ring and little fingers curled: the gap between thumb and index sets the size
  const sizeKeys = (g0: number, g1: number, x = 1.2, y = 0.5): Key[] => [
    { t: 0, pose: 'size', at: L(x, y), gap: g0 },
    { t: 0.6, pose: 'size', at: L(x, y), gap: g0 },
    { t: 1.6, pose: 'size', at: L(x, y), gap: g1 },
    { t: 2.2, pose: 'size', at: L(x, y), gap: g1 },
  ];
  const want = (size: number, g0: number, g1: number): number => Math.min(DECK_TUNING.sizeMax, Math.max(DECK_TUNING.sizeMin, size + (g1 - g0 - Math.sign(g1 - g0) * DECK_TUNING.gapBacklash) * DECK_TUNING.sizePerGap));
  const grow = runDeck({ left: sizeKeys(0.2, 0.7), right: [] }, 2.4, shown(0.5, 0.45, 0.5));
  check('dashboard hands: thumb and index spread apart (other fingers curled) makes the card bigger', grow.events.includes('resize') && Math.abs(grow.card.size - want(0.5, 0.2, 0.7)) < 0.02, `${grow.modes.join('>')} ${grow.card.size.toFixed(3)} (want ${want(0.5, 0.2, 0.7).toFixed(3)})`);
  const shrink = runDeck({ left: sizeKeys(0.8, 0.15), right: [] }, 2.4, shown(0.5, 0.45, 0.7));
  check('dashboard hands: brought together makes it smaller', Math.abs(shrink.card.size - want(0.7, 0.8, 0.15)) < 0.02, `${shrink.card.size.toFixed(3)} (want ${want(0.7, 0.8, 0.15).toFixed(3)})`);
  const closed = runDeck({ left: [{ t: 0, pose: 'size', at: L(1.2), gap: 0.5 }, { t: 0.6, pose: 'size', at: L(1.2), gap: 0.5 }, { t: 1.2, pose: 'size', at: L(1.2), gap: 0.08 }, { t: 1.3, pose: 'pinch-curled', at: L(1.2) }, { t: 2.0, pose: 'pinch-curled', at: L(1.2) }], right: [] }, 2.2, shown(0.5, 0.45, 0.6));
  check('dashboard hands: closing all the way to a pinch (fingers curled) still counts, and makes it smaller, not something else', Math.abs(closed.card.size - want(0.6, 0.5, 0.01)) < 0.02 && !closed.modes.includes('move'), `${closed.modes.join('>')} ${closed.card.size.toFixed(3)} (want about ${want(0.6, 0.5, 0.01).toFixed(3)})`);
  check('dashboard hands: resizing does not move it', grow.card.center.x === 0.5 && grow.card.center.y === 0.45 && shrink.card.center.x === 0.5);
  const big = runDeck({ left: sizeKeys(0.1, 1.4), right: [] }, 2.4, shown(0.5, 0.45, 0.8));
  check('dashboard hands: it never grows past the largest size', big.card.size === DECK_TUNING.sizeMax, big.card.size.toFixed(3));
  const steady = runDeck({ left: sizeKeys(0.45, 0.52), right: [] }, 2.4, shown(0.5, 0.45, 0.55));
  check('dashboard hands: a tiny change of gap (jitter) does not resize it', steady.card.size === 0.55, steady.card.size.toFixed(3));
  const startJump = runDeck({ left: sizeKeys(0.9, 0.9), right: [] }, 2.4, shown(0.5, 0.45, 0.4));
  check('dashboard hands: making the shape with the fingers already wide apart does not resize it by itself (only changing the gap does)', startJump.card.size === 0.4, startJump.card.size.toFixed(3));
  const flickSize: Key[] = [{ t: 0, pose: 'size', at: L(1.2), gap: 0.2 }, { t: 0.6, pose: 'size', at: L(1.2), gap: 0.2 }];
  for (const f of [0.9, 1.1, 1.3]) {
    const g = (t: number): number => 0.2 + 0.5 * Math.min(1, Math.max(0, (t - 0.6) / 1.0));
    flickSize.push({ t: f - 0.05, pose: 'size', at: L(1.2), gap: g(f - 0.05) }, { t: f, pose: 'open', at: L(1.2) }, { t: f + 0.067, pose: 'size', at: L(1.2), gap: g(f + 0.067) });
  }
  flickSize.push({ t: 1.6, pose: 'size', at: L(1.2), gap: 0.7 }, { t: 2.2, pose: 'size', at: L(1.2), gap: 0.7 });
  const flickR = runDeck({ left: flickSize, right: [] }, 2.4, shown(0.5, 0.45, 0.5));
  check('dashboard hands: the shape flickering off for one reading mid-resize loses nothing', Math.abs(flickR.card.size - want(0.5, 0.2, 0.7)) < 0.03, flickR.card.size.toFixed(3));
  const notSize = runDeck({ left: [{ t: 0, pose: 'open', at: L(1.2) }, { t: 1.5, pose: 'open', at: L(1.2) }], right: [{ t: 0, pose: 'fist', at: L(0.4) }, { t: 1.5, pose: 'fist', at: L(0.4) }] }, 1.8, shown(0.5, 0.45, 0.5));
  const pinchOpenFingers = runDeck({ left: [{ t: 0, pose: 'pinch', at: L(1.2) }, { t: 1.5, pose: 'open', at: L(1.2) }, { t: 2.0, pose: 'pinch', at: L(1.2) }], right: [] }, 2.2, shown(0.5, 0.45, 0.5));
  check('dashboard hands: an open hand, a fist, or a pinch with the other fingers out does not resize it', notSize.card.size === 0.5 && pinchOpenFingers.card.size === 0.5 && !notSize.modes.includes('resize') && !pinchOpenFingers.modes.includes('resize'), `${notSize.modes.join('>')} / ${pinchOpenFingers.modes.join('>')}`);
  const bothFolded = runDeck({ left: sizeKeys(0.2, 0.7, 0.6), right: sizeKeys(0.2, 0.7, 1.2) }, 2.4, shown(0.5, 0.45, 0.5));
  check('dashboard hands: with both hands in the shape it is not clear which means it, so it does not resize', bothFolded.card.size === 0.5, bothFolded.card.size.toFixed(3));
  const moveThenSize = runDeck({ left: [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }, { t: 1.2, pose: 'two', at: L(0.8, 0.6) }, { t: 1.3, pose: 'size', at: L(0.8, 0.6), gap: 0.2 }, { t: 1.9, pose: 'size', at: L(0.8, 0.6), gap: 0.2 }, { t: 2.6, pose: 'size', at: L(0.8, 0.6), gap: 0.6 }, { t: 3.0, pose: 'size', at: L(0.8, 0.6), gap: 0.6 }], right: [] }, 3.2, shown(0.7, 0.5, 0.5));
  check('dashboard hands: two fingers move it, then the same hand curling into the shape resizes it, one after the other', Math.abs(moveThenSize.card.center.x - 0.9) < 0.05 && moveThenSize.card.size > 0.6 && moveThenSize.modes.join('>').includes('move>') && moveThenSize.modes.includes('resize'), `${moveThenSize.modes.join('>')} at ${moveThenSize.card.center.x.toFixed(2)}, size ${moveThenSize.card.size.toFixed(2)}`);
  check('dashboard hands: the two-finger move and the one-hand resize never happen together', !grow.modes.includes('move') && !move.modes.includes('resize'));

  // the slack: relaxing the fingers a little after making it big does not undo it; closing them on purpose does
  const sk = (pts: [number, number][]): Key[] => pts.map(([t, gap]) => ({ t, pose: 'size' as Pose, at: L(1.2), gap }));
  const relax = runDeck({ left: sk([[0, 0.2], [0.6, 0.2], [1.6, 1.3], [2.0, 1.3], [2.4, 1.12], [3.0, 1.12]]), right: [] }, 3.2, shown(0.5, 0.45, 0.6));
  check('dashboard resize: made as big as it goes (fingers spread past the end), then the fingers relax a little: it stays as big', relax.card.size === DECK_TUNING.sizeMax, `${relax.card.size.toFixed(3)}`);
  const relaxMid = runDeck({ left: sk([[0, 0.2], [0.6, 0.2], [1.4, 0.7], [1.8, 0.7], [2.2, 0.55], [2.8, 0.55]]), right: [] }, 3.0, shown(0.5, 0.45, 0.5));
  const peakMid = want(0.5, 0.2, 0.7);
  check('dashboard resize: and part way, a small closing back (0.15 palm) leaves the size where it got to', Math.abs(relaxMid.card.size - peakMid) < 0.005, `${relaxMid.card.size.toFixed(3)} (peak ${peakMid.toFixed(3)})`);
  const back = runDeck({ left: sk([[0, 0.2], [0.6, 0.2], [1.6, 1.3], [2.0, 1.3], [3.0, 0.9], [3.4, 0.9]]), right: [] }, 3.6, shown(0.5, 0.45, 0.6));
  const wantBack = DECK_TUNING.sizeMax - (0.4 - 2 * DECK_TUNING.gapBacklash) * DECK_TUNING.sizePerGap;
  check('dashboard resize: from the largest size, closing the fingers on purpose (0.4 palm) shrinks it at once, with no hidden slack from spreading past the end', Math.abs(back.card.size - wantBack) < 0.01, `${back.card.size.toFixed(3)} (want ${wantBack.toFixed(3)})`);

  // swiping a flat open hand sideways changes the sheet: to the person's left is the next one, to the right the previous one
  const swipe = (x0: number, x1: number, dur: number, pose: Pose = 'open', t0 = 0.4): Key[] => [{ t: 0, pose, at: L(x0, 0.5) }, { t: t0, pose, at: L(x0, 0.5) }, { t: t0 + dur, pose, at: L(x1, 0.5) }, { t: t0 + dur + 0.6, pose, at: L(x1, 0.5) }];
  const left = runDeck({ left: swipe(1.3, 0.8, 0.3), right: [] }, 1.6, shown());
  check('dashboard swipe: a quick swipe of an open hand to the left goes to the next sheet, once', JSON.stringify(left.turns) === '[1]', JSON.stringify(left.turns));
  const right = runDeck({ left: swipe(0.6, 1.1, 0.3), right: [] }, 1.6, shown());
  check('dashboard swipe: and to the right, the previous sheet', JSON.stringify(right.turns) === '[-1]', JSON.stringify(right.turns));
  check('dashboard swipe: it does not move or resize the card', left.card.center.x === MID && left.card.size === 0.6);
  const slow = runDeck({ left: swipe(1.3, 0.8, 1.6), right: [] }, 2.8, shown());
  check('dashboard swipe: an open hand drifting slowly sideways (as when talking) does not change the sheet', slow.turns.length === 0, JSON.stringify(slow.turns));
  const shortFlick = runDeck({ left: swipe(1.3, 1.18, 0.08), right: [] }, 1.4, shown());
  check('dashboard swipe: a short flick that does not travel far does not either', shortFlick.turns.length === 0, JSON.stringify(shortFlick.turns));
  const fist = runDeck({ left: swipe(1.3, 0.8, 0.3, 'fist'), right: [] }, 1.6, shown());
  const twoSw = runDeck({ left: swipe(1.3, 0.8, 0.3, 'two'), right: [] }, 1.6, shown(0.7, 0.5));
  check('dashboard swipe: a fist swiped does nothing, and two fingers swiped move the card instead (no sheet change)', fist.turns.length === 0 && twoSw.turns.length === 0 && twoSw.card.center.x < 0.5, `fist ${JSON.stringify(fist.turns)}, two ${JSON.stringify(twoSw.turns)} at ${twoSw.card.center.x.toFixed(2)}`);
  const hiddenSw = runDeck({ left: swipe(1.3, 0.8, 0.3), right: [] }, 1.6, { ...shown(), visible: false });
  check('dashboard swipe: with the dashboard hidden, a swipe does nothing', hiddenSw.turns.length === 0);
  const andBack = runDeck({ left: [{ t: 0, pose: 'open', at: L(1.3) }, { t: 0.4, pose: 'open', at: L(1.3) }, { t: 0.7, pose: 'open', at: L(0.8) }, { t: 0.9, pose: 'open', at: L(0.8) }, { t: 1.4, pose: 'open', at: L(1.3) }, { t: 2.0, pose: 'open', at: L(1.3) }], right: [] }, 2.2, shown());
  check('dashboard swipe: the hand coming back afterwards (slower) does not swipe back to the previous sheet', JSON.stringify(andBack.turns) === '[1]', JSON.stringify(andBack.turns));
  const twice = runDeck({ left: [{ t: 0, pose: 'open', at: L(1.3) }, { t: 0.4, pose: 'open', at: L(1.3) }, { t: 0.7, pose: 'open', at: L(0.8) }, { t: 0.8, pose: 'fist', at: L(0.8) }, { t: 1.2, pose: 'fist', at: L(1.3) }, { t: 1.5, pose: 'open', at: L(1.3) }, { t: 1.8, pose: 'open', at: L(0.8) }, { t: 2.4, pose: 'open', at: L(0.8) }], right: [] }, 2.6, shown());
  check('dashboard swipe: two swipes the same way, with the hand brought back closed in between, go two sheets on', JSON.stringify(twice.turns) === '[1,1]', JSON.stringify(twice.turns));
  const otherHand = runDeck({ left: [], right: swipe(1.0, 0.5, 0.3) }, 1.6, shown());
  check('dashboard swipe: either hand can swipe', JSON.stringify(otherHand.turns) === '[1]', JSON.stringify(otherHand.turns));

  // as a real camera gives them in Meet: few readings, and a fast hand blurred out of a reading or two
  const at8 = runDeck({ left: swipe(1.3, 0.8, 0.3), right: [], rate: 8 }, 1.8, shown());
  const at10 = runDeck({ left: swipe(0.6, 1.1, 0.3), right: [], rate: 10 }, 1.8, shown());
  check('dashboard swipe: with only 8 or 10 readings a second (Meet), a swipe still changes the sheet, the right way', JSON.stringify(at8.turns) === '[1]' && JSON.stringify(at10.turns) === '[-1]', `${JSON.stringify(at8.turns)} ${JSON.stringify(at10.turns)}`);
  const blur: Key[] = [{ t: 0, pose: 'open', at: L(1.3) }, { t: 0.4, pose: 'open', at: L(1.3) }, { t: 0.5, pose: 'open', at: L(1.15) }, { t: 0.52, pose: 'open', at: L(1.12), lost: true }, { t: 0.72, pose: 'open', at: L(0.82) }, { t: 0.8, pose: 'open', at: L(0.75) }, { t: 1.5, pose: 'open', at: L(0.75) }];
  const blurred = runDeck({ left: blur, right: [], rate: 10 }, 1.8, shown());
  check('dashboard swipe: the hand lost for two readings in the middle of the swipe (blurred) still changes the sheet', JSON.stringify(blurred.turns) === '[1]', JSON.stringify(blurred.turns));
  const smudge: Key[] = [{ t: 0, pose: 'open', at: L(1.3) }, { t: 0.4, pose: 'open', at: L(1.3) }, { t: 0.52, pose: 'open', at: L(1.1) }, { t: 0.53, pose: 'fist', at: L(1.08) }, { t: 0.62, pose: 'open', at: L(0.95) }, { t: 0.75, pose: 'open', at: L(0.78) }, { t: 1.4, pose: 'open', at: L(0.78) }];
  const smudged = runDeck({ left: smudge, right: [], rate: 10 }, 1.7, shown());
  check('dashboard swipe: and so does a reading in the middle that does not look like an open hand', JSON.stringify(smudged.turns) === '[1]', JSON.stringify(smudged.turns));
  const slow8 = runDeck({ left: swipe(1.3, 0.8, 1.6), right: [], rate: 8 }, 2.8, shown());
  check('dashboard swipe: at 8 readings a second, a slow drift still does not change the sheet', slow8.turns.length === 0, JSON.stringify(slow8.turns));
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
