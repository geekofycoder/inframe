// Offline checks of the hands: what the pose reading sees, and what the hands do to the presentation card (two fingers move
// it, both hands pinched resize it, nothing else). Driven by scripted hands at the rates a camera gives, including Meet's slower ones with dropouts. No browser
// or camera. Run: npm test
//
// The hands are built by src/hands/synthetic.ts, so a check that a pose is recognised proves the code does what the thresholds
// say, not that the thresholds suit real hands.
const src = new URL('../src/', import.meta.url).href;
const { HandRig } = await import(src + 'hands/rig.ts');
const { poseHand } = await import(src + 'hands/synthetic.ts');
const { reach, isTwoFingers } = await import(src + 'hands/pose.ts');
const { pinchRatio } = await import(src + 'common/hand-math.ts');
const { DeckGestures, DECK_TUNING } = await import(src + 'meet/deck-gestures.ts');

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
};

const ASPECT = 16 / 9;
type Pose = 'open' | 'pinch' | 'pinch-curled' | 'two' | 'fist';
interface Key {
  t: number;
  pose: Pose;
  at: { x: number; y: number };
  lost?: boolean;
}
interface Script {
  left: Key[];
  right: Key[];
  /** Tracker results per second (15 if not given). In Meet, where the hands are read on the page's thread, often 8 to 12. */
  rate?: number;
}
const L = (x: number, y = 0.5): { x: number; y: number } => ({ x, y });

/** The hand at time t: the pose of the last key at or before t, moving in a straight line toward the next key if it has the same pose. */
function at(keys: Key[], t: number): Key | null {
  let i = -1;
  for (let k = 0; k < keys.length; k++) if (keys[k].t <= t) i = k;
  if (i < 0) return null;
  const a = keys[i];
  const b = keys[i + 1];
  if (!b || b.pose !== a.pose || a.lost || b.lost) return a;
  const u = (t - a.t) / (b.t - a.t);
  return { ...a, at: { x: a.at.x + (b.at.x - a.at.x) * u, y: a.at.y + (b.at.y - a.at.y) * u } };
}

// ---- the readings
{
  const reading = (pose: Pose, angle: number): { two: boolean; pinch: number } => {
    const h = poseHand(pose, L(0.9), 'Left', ASPECT, { angle });
    const pr = pinchRatio(h.lm, ASPECT);
    return { two: isTwoFingers(reach(h.lm, ASPECT), pr), pinch: pr };
  };
  const angles = [-Math.PI / 2, -Math.PI / 4, 0, Math.PI / 4, Math.PI / 2, Math.PI];
  check('pose: two fingers is recognised at every angle', angles.every((a) => reading('two', a).two));
  check('pose: a pinching hand is never two fingers (other fingers out or curled)', angles.every((a) => !reading('pinch', a).two && !reading('pinch-curled', a).two));
  check('pose: an open flat hand and a fist are never two fingers', angles.every((a) => !reading('open', a).two && !reading('fist', a).two));
  check('pose: a pinch reads as a pinch, and an open hand does not', reading('pinch', -1.5).pinch < 0.35 && reading('open', -1.5).pinch > 0.55);
}

// ---- the card
interface Card { ready: boolean; visible: boolean; center: { x: number; y: number }; size: number }
/** Runs a script through a rig and the card's gestures, doing to a card what they say, as main.ts does. */
function run(script: Script, seconds: number, card: Card): { card: Card; modes: string[]; events: string[] } {
  const rig = new HandRig(ASPECT, ASPECT);
  const g = new DeckGestures();
  const modes: string[] = [];
  const events: string[] = [];
  let nextResult = 0;
  let base = card.size;
  for (let t = 0; t <= seconds + 1e-9; t += 1 / 60) {
    const ms = 1_000_000 + t * 1000;
    if (t >= nextResult) {
      nextResult += 1 / (script.rate ?? 15);
      const hands = [];
      for (const [label, keys] of [['Left', script.left], ['Right', script.right]] as const) {
        const k = at(keys, t);
        if (!k || k.lost) continue;
        hands.push(poseHand(k.pose, k.at, label, ASPECT));
      }
      rig.push(ms, hands);
    }
    rig.tick(ms);
    const h = g.update(rig.frame(ms), card);
    if (h.center) card = { ...card, center: h.center };
    if (h.events.includes('resize')) base = card.size;
    if (h.scale !== undefined) card = { ...card, size: base * h.scale };
    if (modes[modes.length - 1] !== h.mode) modes.push(h.mode);
    events.push(...h.events);
  }
  return { card, modes, events };
}
const shown = (x = 0.89, y = 0.5, size = 0.6): Card => ({ ready: true, visible: true, center: { x, y }, size });
const MID = ASPECT / 2;

const move = run({ left: [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }, { t: 1.5, pose: 'two', at: L(1.0, 0.4) }, { t: 2.2, pose: 'two', at: L(1.0, 0.4) }], right: [] }, 2.4, shown(0.7, 0.5));
check('move: two fingers up and moving the hand moves the card the same distance, the same way', move.events.includes('move') && Math.abs(move.card.center.x - 1.1) < 0.04 && Math.abs(move.card.center.y - 0.3) < 0.04, `${move.modes.join('>')} to ${move.card.center.x.toFixed(2)},${move.card.center.y.toFixed(2)}`);
check('move: it does not change its size', move.card.size === 0.6);
const hidden = run({ left: [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }, { t: 1.5, pose: 'two', at: L(1.0, 0.4) }], right: [] }, 1.8, { ...shown(0.7, 0.5), visible: false });
const noFile = run({ left: [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }, { t: 1.5, pose: 'two', at: L(1.0, 0.4) }], right: [] }, 1.8, { ...shown(0.7, 0.5), ready: false });
check('move: with the card hidden, or no file open, the hands do nothing', hidden.card.center.x === 0.7 && noFile.card.center.x === 0.7 && hidden.modes.join() === 'off' && noFile.modes.join() === 'off');
const lowered = run({ left: [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }, { t: 1.2, pose: 'two', at: L(0.9, 0.6) }, { t: 1.3, pose: 'open', at: L(0.9, 0.6) }, { t: 1.6, pose: 'open', at: L(1.3, 0.2) }, { t: 2.2, pose: 'open', at: L(1.3, 0.2) }], right: [] }, 2.4, shown(0.7, 0.5));
check('move: lowering the two fingers lets go: moving the open hand afterwards leaves the card where it was put', Math.abs(lowered.card.center.x - 1.0) < 0.05 && Math.abs(lowered.card.center.y - 0.5) < 0.04 && lowered.modes[lowered.modes.length - 1] === 'still', `${lowered.modes.join('>')} at ${lowered.card.center.x.toFixed(2)},${lowered.card.center.y.toFixed(2)}`);
const flick: Key[] = [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }];
for (const f of [0.8, 1.0, 1.2]) {
  const x = (t: number): number => 0.6 + 0.4 * Math.min(1, Math.max(0, (t - 0.5) / 1.0));
  flick.push({ t: f - 0.05, pose: 'two', at: L(x(f - 0.05), 0.6) }, { t: f, pose: 'open', at: L(x(f), 0.6) }, { t: f + 0.067, pose: 'two', at: L(x(f + 0.067), 0.6) });
}
flick.push({ t: 1.5, pose: 'two', at: L(1.0, 0.6) }, { t: 2.0, pose: 'two', at: L(1.0, 0.6) });
const flickered = run({ left: flick, right: [] }, 2.2, shown(0.7, 0.5));
check('move: a pose that flickers off for one reading mid-move loses no travel (the card still ends 0.4 across)', Math.abs(flickered.card.center.x - 1.1) < 0.02, `${flickered.modes.join('>')} at ${flickered.card.center.x.toFixed(3)}`);
const blip: Key[] = [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }, { t: 0.9, pose: 'two', at: L(0.76, 0.6) }, { t: 0.92, pose: 'open', at: L(0.77, 0.6) }, { t: 1.25, pose: 'two', at: L(0.9, 0.6) }, { t: 1.6, pose: 'two', at: L(1.0, 0.6) }, { t: 2.2, pose: 'two', at: L(1.0, 0.6) }];
const blipped = run({ left: blip, right: [], rate: 10 }, 2.4, shown(0.7, 0.5));
check('move: at 10 readings a second, the pose missing for a third of a second mid-move does not stop the move, and no travel is lost', Math.abs(blipped.card.center.x - 1.1) < 0.02 && blipped.modes.join('>') === 'still>move', `${blipped.modes.join('>')} at ${blipped.card.center.x.toFixed(3)}`);
const at8 = run({ left: [{ t: 0, pose: 'two', at: L(0.6, 0.6) }, { t: 0.5, pose: 'two', at: L(0.6, 0.6) }, { t: 1.5, pose: 'two', at: L(1.0, 0.4) }, { t: 2.2, pose: 'two', at: L(1.0, 0.4) }], right: [], rate: 8 }, 2.4, shown(0.7, 0.5));
check('move: at 8 readings a second it still follows the hand the whole way', Math.abs(at8.card.center.x - 1.1) < 0.04 && Math.abs(at8.card.center.y - 0.3) < 0.04, `${at8.card.center.x.toFixed(2)},${at8.card.center.y.toFixed(2)}`);

// ---- what the hands no longer do (the person asked for movement only): each of these leaves the card exactly as it was
const still = (r: { card: Card; modes: string[] }, c: Card): boolean => r.card.center.x === c.center.x && r.card.center.y === c.center.y && r.card.size === c.size && r.card.visible === c.visible && !r.modes.includes('move');
const openGesture = {
  left: [{ t: 0, pose: 'open', at: L(MID - 0.4, 0.7) }, { t: 0.2, pose: 'open', at: L(MID - 0.4, 0.7) }, { t: 0.7, pose: 'pinch', at: L(MID - 0.05) }, { t: 1.2, pose: 'pinch', at: L(MID - 0.05) }, { t: 1.8, pose: 'pinch', at: L(MID - 0.26) }],
  right: [{ t: 0, pose: 'open', at: L(MID + 0.4, 0.7) }, { t: 0.2, pose: 'open', at: L(MID + 0.4, 0.7) }, { t: 0.7, pose: 'pinch', at: L(MID + 0.05) }, { t: 1.2, pose: 'pinch', at: L(MID + 0.05) }, { t: 1.8, pose: 'pinch', at: L(MID + 0.26) }],
} as Script;
const hiddenCard: Card = { ...shown(), visible: false };
check('not any more: pinching with both hands and pulling apart does not open the card', still(run(openGesture, 2.4, hiddenCard), hiddenCard));
const showingCard = shown(0.7, 0.5, 0.5);
const grown = run(openGesture, 2.4, showingCard);
check('resize: both hands pinched and spread apart make the card bigger (and do not move it)', grown.events.includes('resize') && grown.card.size > 1.5 && grown.card.center.x === 0.7, `${grown.modes.join('>')} size ${grown.card.size.toFixed(2)}`);
const closer = { left: [{ t: 0, pose: 'pinch', at: L(MID - 0.3) }, { t: 0.5, pose: 'pinch', at: L(MID - 0.3) }, { t: 1.5, pose: 'pinch', at: L(MID - 0.1) }, { t: 2.2, pose: 'pinch', at: L(MID - 0.1) }], right: [{ t: 0, pose: 'pinch', at: L(MID + 0.3) }, { t: 0.5, pose: 'pinch', at: L(MID + 0.3) }, { t: 1.5, pose: 'pinch', at: L(MID + 0.1) }, { t: 2.2, pose: 'pinch', at: L(MID + 0.1) }] } as Script;
const shrunk = run(closer, 2.4, showingCard);
check('resize: bringing the pinched hands together makes it smaller', shrunk.card.size < 0.3, `size ${shrunk.card.size.toFixed(2)}`);
const wobble = { left: [{ t: 0, pose: 'pinch', at: L(MID - 0.3) }, { t: 0.5, pose: 'pinch', at: L(MID - 0.3) }, { t: 1.0, pose: 'pinch', at: L(MID - 0.32) }, { t: 1.5, pose: 'pinch', at: L(MID - 0.29) }, { t: 2.2, pose: 'pinch', at: L(MID - 0.31) }], right: [{ t: 0, pose: 'pinch', at: L(MID + 0.3) }, { t: 0.5, pose: 'pinch', at: L(MID + 0.3) }, { t: 1.0, pose: 'pinch', at: L(MID + 0.31) }, { t: 1.5, pose: 'pinch', at: L(MID + 0.28) }, { t: 2.2, pose: 'pinch', at: L(MID + 0.3) }] } as Script;
const steady = run(wobble, 2.4, showingCard);
check('resize: a small wobble of the pinched hands (a few percent) leaves the size exactly as it was', steady.events.includes('resize') && steady.card.size === 0.5, `size ${steady.card.size}`);
const slow = run({ ...closer, rate: 10 }, 2.4, showingCard);
check('resize: at 10 readings a second it still follows the hands', slow.card.size < 0.3, `size ${slow.card.size.toFixed(2)}`);
const curled = { left: [{ t: 0, pose: 'pinch-curled', at: L(1.2) }, { t: 0.6, pose: 'pinch-curled', at: L(1.2) }, { t: 1.6, pose: 'pinch', at: L(1.2) }, { t: 2.2, pose: 'pinch-curled', at: L(1.2) }], right: [] } as Script;
check('not any more: one hand pinching and opening does not resize it', still(run(curled, 2.4, showingCard), showingCard));
const swipe = { left: [{ t: 0, pose: 'open', at: L(1.3) }, { t: 0.4, pose: 'open', at: L(1.3) }, { t: 0.7, pose: 'open', at: L(0.8) }, { t: 1.3, pose: 'open', at: L(0.8) }], right: [] } as Script;
check('not any more: a quick swipe of an open hand does nothing (the slide is changed with the keys or the panel)', still(run(swipe, 1.6, showingCard), showingCard));
// ---- two cards (the main card and the text card): the hands take the one nearest them, and keep it until they let go
interface Two { center: { x: number; y: number }; size: number; w: number; h: number }
function runTwo(script: Script, seconds: number, start: Two[]): { cards: Two[]; held: number[] } {
  const rig = new HandRig(ASPECT, ASPECT);
  const g = new DeckGestures();
  let cards = start.map((c) => ({ ...c }));
  const held: number[] = [];
  let base = 0;
  let nextResult = 0;
  for (let t = 0; t <= seconds + 1e-9; t += 1 / 60) {
    const ms = 1_000_000 + t * 1000;
    if (t >= nextResult) {
      nextResult += 1 / (script.rate ?? 15);
      const hands = [];
      for (const [label, keys] of [['Left', script.left], ['Right', script.right]] as const) {
        const k = at(keys, t);
        if (!k || k.lost) continue;
        hands.push(poseHand(k.pose, k.at, label, ASPECT));
      }
      rig.push(ms, hands);
    }
    rig.tick(ms);
    const view = cards.map((c) => ({ ready: true, visible: true, center: c.center, size: c.size, box: { x: c.center.x - c.w / 2, y: c.center.y - c.h / 2, w: c.w, h: c.h } }));
    const h = g.update(rig.frame(ms), view);
    if (h.card === undefined) continue;
    if (held[held.length - 1] !== h.card) held.push(h.card);
    const i = h.card;
    if (h.events.includes('resize')) base = cards[i].size;
    cards = cards.map((c, n) => (n !== i ? c : { ...c, center: h.center ?? c.center, size: h.scale !== undefined ? base * h.scale : c.size }));
  }
  return { cards, held };
}
// a slide high up on one side, a text card low in the middle (gesture units: picture heights, x mirrored)
const pair = (): Two[] => [{ center: { x: 0.5, y: 0.4 }, size: 0.6, w: 0.8, h: 0.6 }, { center: { x: MID, y: 0.86 }, size: 32, w: 0.7, h: 0.12 }];
const capMove = runTwo({ left: [{ t: 0, pose: 'two', at: L(MID, 0.84) }, { t: 0.5, pose: 'two', at: L(MID, 0.84) }, { t: 1.5, pose: 'two', at: L(MID + 0.3, 0.7) }, { t: 2.2, pose: 'two', at: L(MID + 0.3, 0.7) }], right: [], rate: 10 }, 2.4, pair());
check('two cards: two fingers over the text card move only the text card (10 readings a second)', capMove.held.join() === '1' && Math.abs(capMove.cards[1].center.x - (MID + 0.3)) < 0.05 && capMove.cards[0].center.x === 0.5 && capMove.cards[0].center.y === 0.4, `held ${capMove.held.join('>')}, caption at ${capMove.cards[1].center.x.toFixed(2)},${capMove.cards[1].center.y.toFixed(2)}`);
const slideMove = runTwo({ left: [{ t: 0, pose: 'two', at: L(0.5, 0.4) }, { t: 0.5, pose: 'two', at: L(0.5, 0.4) }, { t: 1.6, pose: 'two', at: L(MID, 0.86) }, { t: 2.2, pose: 'two', at: L(MID, 0.86) }], right: [], rate: 10 }, 2.4, pair());
check('two cards: a move that starts on the slide stays on the slide, even when the hand passes over the text card', slideMove.held.join() === '0' && slideMove.cards[1].center.x === MID && Math.abs(slideMove.cards[0].center.x - MID) < 0.05, `held ${slideMove.held.join('>')}, slide at ${slideMove.cards[0].center.x.toFixed(2)}`);
const capGrow = runTwo({ left: [{ t: 0, pose: 'pinch', at: L(MID - 0.15, 0.86) }, { t: 0.5, pose: 'pinch', at: L(MID - 0.15, 0.86) }, { t: 1.5, pose: 'pinch', at: L(MID - 0.35, 0.86) }, { t: 2.2, pose: 'pinch', at: L(MID - 0.35, 0.86) }], right: [{ t: 0, pose: 'pinch', at: L(MID + 0.15, 0.86) }, { t: 0.5, pose: 'pinch', at: L(MID + 0.15, 0.86) }, { t: 1.5, pose: 'pinch', at: L(MID + 0.35, 0.86) }, { t: 2.2, pose: 'pinch', at: L(MID + 0.35, 0.86) }], rate: 10 }, 2.4, pair());
check('two cards: both hands pinched round the text card resize only the text card', capGrow.held.join() === '1' && capGrow.cards[1].size > 32 * 1.6 && capGrow.cards[0].size === 0.6, `held ${capGrow.held.join('>')}, caption ${capGrow.cards[1].size.toFixed(1)}, slide ${capGrow.cards[0].size}`);
check('tuning: the move needs the pose briefly, and survives short dropouts', DECK_TUNING.moveDwellS < DECK_TUNING.moveGraceS && DECK_TUNING.moveGraceS <= 0.5);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
