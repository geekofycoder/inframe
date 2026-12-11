// Offline checks for the presenter bubble (src/meet/presenter.ts): where it sits, the part of you that shows, the move in and out,
// and following the face. Drawing is run against a recording stand-in for the canvas.
import { Presenter } from '../src/meet/presenter.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};
const near = (a: number, b: number, e = 1e-6): boolean => Math.abs(a - b) < e;
const W = 1280;
const H = 720;

/** Runs frames of 16 ms from `t`; returns the time after. */
function run(p: Presenter, from: number, ms: number, show = true): number {
  let t = from;
  for (let i = 0; i < ms / 16; i++) {
    t += 16;
    p.update(t, show);
  }
  return t;
}
const fresh = (reduce = false): Presenter => {
  const p = new Presenter(() => {}, reduce);
  p.frameSize(W, H);
  return p;
};

// ---- where the bubble sits
{
  const p = fresh();
  const r = p.home(W, H);
  check('default: bottom right, a third of the height, clear of the edge', r.w === 216 && r.h === 216 && r.x === W - 36 - 216 && r.y === H - 36 - 216, JSON.stringify(r));
  check('default: a circle, bottom right', p.shape === 'circle' && p.corner === 'br');
  p.setCorner('tl');
  const a = p.home(W, H);
  p.setCorner('tr');
  const b = p.home(W, H);
  p.setCorner('bl');
  const c = p.home(W, H);
  check('corners: top left, top right, bottom left', a.x === 36 && a.y === 36 && b.x === W - 36 - 216 && b.y === 36 && c.x === 36 && c.y === H - 36 - 216, JSON.stringify([a, b, c]));
  p.setSize(0.05);
  check('size: not smaller than the minimum', near(p.size, 0.18));
  p.setSize(2);
  check('size: not bigger than the maximum', near(p.size, 0.5));
  p.setSize(0.4);
  const s = p.home(W, H);
  check('size: a share of the height, still clear of the edge', s.w === 288 && s.x === 36 && s.y === H - 36 - 288, JSON.stringify(s));
}

// ---- the bubble dragged anywhere in the video (moveBy), and the corners as quick snaps
{
  const M = Math.round(0.01 * H); // how close to the edge a dragged bubble may go
  const p = fresh();
  p.home(W, H); // what a frame being drawn does: the drag is measured against the sent frame
  const start = p.home(W, H);
  p.moveBy(-0.25, -0.2);
  const a = p.home(W, H);
  check('drag: the bubble moves by what the mouse moved (a quarter of the width left, a fifth of the height up)', Math.abs(a.x - (start.x - 0.25 * W)) <= 1 && Math.abs(a.y - (start.y - 0.2 * H)) <= 1 && a.w === start.w, JSON.stringify([start, a]));
  check('drag: it is no longer pinned to a corner', p.corner === null && p.info().corner === null);
  p.moveBy(0.05, 0);
  const b = p.home(W, H);
  check('drag: moves add up (the bubble does not jump back or come from the corner each time)', Math.abs(b.x - (a.x + 0.05 * W)) <= 1 && b.y === a.y, JSON.stringify([a, b]));
  p.moveBy(-5, -5);
  const tl = p.home(W, H);
  check('drag: dragged far past the top left it stops at the video\'s edge, all of it inside', tl.x === M && tl.y === M, JSON.stringify(tl));
  p.moveBy(9, 9);
  const br = p.home(W, H);
  check('drag: and far past the bottom right', br.x === W - M - br.w && br.y === H - M - br.h, JSON.stringify(br));
  p.moveBy(-0.4, -0.3);
  const mid = p.home(W, H);
  p.setSize(0.5);
  const big = p.home(W, H);
  check('drag: a bigger bubble stays inside the video wherever it was put', big.w === 360 && big.x >= M && big.y >= M && big.x + big.w <= W - M && big.y + big.h <= H - M, JSON.stringify([mid, big]));
  p.setSize(0.18);
  const small = p.home(W, H);
  check('drag: a smaller one too, and it is still free (not in a corner)', small.x >= M && small.x + small.w <= W - M && p.corner === null, JSON.stringify(small));
  p.setCorner('tl');
  const snap = p.home(W, H);
  check('corner: a corner button takes it back to that corner, with the usual gap', p.corner === 'tl' && p.info().corner === 'tl' && snap.x === 36 && snap.y === 36, JSON.stringify(snap));
  p.moveBy(0.1, 0.1);
  const first = p.home(W, H);
  check('drag: taken from a corner it moves from where it was, not from somewhere else', Math.abs(first.x - (36 + 0.1 * W)) <= 1 && Math.abs(first.y - (36 + 0.1 * H)) <= 1, JSON.stringify(first));

  // drawn where it was put
  type Call = [string, ...number[]];
  const calls: Call[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, name: string) => (name in target ? target[name] : (...args: unknown[]) => void calls.push([name, ...(args.filter((a) => typeof a === 'number') as number[])])),
    set: (target, name: string, value) => ((target[name] = value), true),
  }) as unknown as OffscreenCanvasRenderingContext2D;
  const q = fresh(true);
  q.setOn(true);
  q.update(10, true);
  q.draw(ctx, {} as CanvasImageSource, W, H);
  q.moveBy(-0.5, -0.4);
  q.update(20, true);
  calls.length = 0;
  q.draw(ctx, {} as CanvasImageSource, W, H);
  const di = calls.find((c) => c[0] === 'drawImage')!;
  const home = q.home(W, H);
  check('drag: the bubble is drawn where it was put, the same size', near(di[5], home.x) && near(di[6], home.y) && near(di[7], 216) && near(di[8], 216), JSON.stringify([di, home]));
  check('drag: and it reports where it is for the panel (a click on it picks it up)', q.info().bubble !== null && near(q.info().bubble!.x, home.x) && near(q.info().bubble!.y, home.y), JSON.stringify(q.info().bubble));
  // nothing measured yet (no frame drawn): it still moves, against the default video
  const n = new Presenter(() => {}, false);
  n.moveBy(-0.1, -0.1);
  check('drag: before any frame has been drawn it still works (against a 1280 x 720 video)', n.corner === null && n.home(W, H).x < W - 36 - 216, JSON.stringify(n.home(W, H)));
}

// ---- the part of you that shows
{
  const p = fresh();
  const r = p.cropRect();
  check('crop: a square', near(r.w, r.h));
  check('crop: starts a little in, head and shoulders', near(r.w, 720 / 1.35, 1e-6), String(r.w));
  check('crop: inside the camera picture', r.x >= 0 && r.y >= 0 && r.x + r.w <= W + 1e-6 && r.y + r.h <= H + 1e-6);
  p.cropCentreOn(0, 0);
  const corner = p.cropRect();
  check('box: dragged past the corner it stops inside the picture', near(corner.x, 0) && near(corner.y, 0), JSON.stringify(corner));
  p.cropCentreOn(W, H);
  const far = p.cropRect();
  check('box: and past the far corner', near(far.x + far.w, W) && near(far.y + far.h, H), JSON.stringify(far));
  p.cropZoomTo(1);
  check('zoom 1: the biggest square, as tall as the picture', near(p.cropRect().w, H) && near(p.info().zoom, 1));
  p.cropCentreOn(600, 300);
  p.cropZoomTo(2);
  const half = p.cropRect();
  check('zoom 2: half as big', near(half.w, H / 2), String(half.w));
  // a corner dragged keeps the opposite corner still: zoom about a point keeps that point at the same place in the box
  p.cropCentreOn(600, 300);
  p.cropZoomTo(2);
  const before = p.cropRect();
  const at = { x: before.x, y: before.y }; // the top left corner stays
  p.cropZoomTo(3, at);
  const after = p.cropRect();
  check('zoom about a corner keeps the corner still', near(after.x, before.x, 1e-6) && near(after.y, before.y, 1e-6) && after.w < before.w, JSON.stringify([before, after]));
  p.cropZoomTo(99);
  check('zoom: stops at the most', near(p.info().zoom, 8));
  const tall = fresh();
  tall.frameSize(720, 1280); // a camera held upright
  const t = tall.cropRect();
  check('a tall camera picture: the square is as wide as the picture at zoom 1', near(tall.info().frame!.w, 720) && near(t.w, 720 / 1.35, 1e-6) && t.y + t.h <= 1280);
}

// ---- moving in and out
{
  const p = fresh();
  p.setOn(true);
  check('not drawn until something is shown', (p.update(100, false), !p.drawing()));
  let t = run(p, 100, 1000, true);
  check('something shown: the bubble comes in', p.drawing() && p.info().layout > 0.99, String(p.info().layout));
  t = run(p, t, 60, true);
  const mid = fresh();
  mid.setOn(true);
  mid.update(0, true);
  run(mid, 0, 80, true);
  check('on the way: part of the way in', mid.info().layout > 0.05 && mid.info().layout < 0.95, String(mid.info().layout));
  t = run(p, t, 1500, false);
  check('shown no longer: it goes back to the plain camera', !p.drawing() && p.info().layout === 0, String(p.info().layout));
  p.setOn(false);
  run(p, t, 1000, true);
  check('normal mode: never drawn, whatever is shown', !p.drawing());
  const quick = fresh(true);
  quick.setOn(true);
  quick.update(10, true);
  check('reduced motion: straight in', quick.info().layout === 1 && quick.drawing());
}

// ---- what is drawn
{
  type Call = [string, ...number[]];
  const calls: Call[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, name: string) => (name in target ? target[name] : (...args: unknown[]) => void calls.push([name, ...(args.filter((a) => typeof a === 'number') as number[])])),
    set: (target, name: string, value) => ((target[name] = value), true),
  }) as unknown as OffscreenCanvasRenderingContext2D;
  const p = fresh(true);
  p.setOn(true);
  p.setCorner('br');
  p.update(10, true);
  p.draw(ctx, {} as CanvasImageSource, W, H);
  const d = calls.find((c) => c[0] === 'drawImage')!;
  const [, sx, sy, sw, sh, dx, dy, dw, dh] = d;
  check('draw: you go to the corner, a square', near(dx, W - 36 - 216) && near(dy, H - 36 - 216) && near(dw, 216) && near(dh, 216), JSON.stringify(d));
  check('draw: from a square part of the camera, inside it', near(sw, sh) && sx >= 0 && sy >= 0 && sx + sw <= W + 1e-6 && sy + sh <= H + 1e-6, JSON.stringify(d));
  const round = calls.filter((c) => c[0] === 'roundRect');
  check('draw: a circle has corners as round as it is wide', round.some((c) => near(c[5], 108)), JSON.stringify(round[round.length - 1]));
  calls.length = 0;
  p.setShape('rounded');
  p.draw(ctx, {} as CanvasImageSource, W, H);
  const r2 = calls.filter((c) => c[0] === 'roundRect');
  check('draw: a rounded square has gentler corners', r2.every((c) => c[5] < 108) && r2.some((c) => near(c[5], 216 * 0.22)), JSON.stringify(r2[r2.length - 1]));
  // half way in, nothing stretches: the part of the camera has the same shape as where it goes
  calls.length = 0;
  const half = fresh();
  half.setOn(true);
  half.update(0, true);
  run(half, 0, 90, true);
  half.draw(ctx, {} as CanvasImageSource, W, H);
  const m = calls.find((c) => c[0] === 'drawImage')!;
  check('on the way in: the picture is not stretched', near(m[3] / m[4], m[7] / m[8], 1e-6), JSON.stringify(m));
  check('on the way in: it is smaller than the whole video and bigger than the bubble', m[7] < W && m[7] > 216, String(m[7]));
}

// ---- following the face
{
  const p = fresh(true);
  p.setOn(true);
  p.face({ x: 0.7, y: 0.4, w: 0.1 }, 1);
  check('follow off: a face changes nothing', near(p.info().crop!.x + p.info().crop!.w / 2, W / 2));
  p.setFollow(true);
  p.update(10, true);
  p.face({ x: 0.7, y: 0.45, w: 0.1 }, 20);
  p.update(30, true);
  const c = p.info().crop!;
  check('follow: the box goes to the face', near(c.x + c.w / 2, 0.7 * W, 1), String(c.x + c.w / 2));
  check('follow: a little below the face, so shoulders show', c.y + c.h / 2 > 0.45 * H, String(c.y + c.h / 2));
  const still = p.info().crop!;
  p.face({ x: 0.702, y: 0.452, w: 0.1 }, 40); // a wobble
  p.update(50, true);
  check('follow: a wobble is ignored', near(p.info().crop!.x, still.x, 1e-6));
  p.face(null, 60);
  p.update(70, true);
  check('follow: no face found holds the box where it was', near(p.info().crop!.x, still.x, 1e-6));
  p.face({ x: 0.98, y: 0.5, w: 0.1 }, 80);
  p.update(90, true);
  const e = p.info().crop!;
  check('follow: a face at the edge keeps the box inside the picture', e.x + e.w <= W + 1e-6 && e.x >= 0, JSON.stringify(e));
  check('follow: seen', p.info().seen);
  const zoomBefore = p.info().zoom;
  p.cropZoomBy(1.5);
  check('follow: zoom stays yours', p.info().zoom > zoomBefore && p.info().follow);
  p.cropCentreOn(100, 100);
  check('taking the box yourself turns following off', !p.info().follow && !p.following());
  p.setFollow(true);
  check('follow again: starts from where the box is', near(p.info().crop!.x, p.cropRect().x));
}
{
  // eased, not jumped (normal motion)
  const p = fresh(false);
  p.setOn(true);
  p.setFollow(true);
  let t = run(p, 0, 32, true);
  const start = p.info().crop!.x;
  p.face({ x: 0.8, y: 0.5, w: 0.1 }, t);
  t = run(p, t, 64, true);
  const soon = p.info().crop!.x;
  t = run(p, t, 2000, true);
  const later = p.info().crop!.x;
  check('follow: eased, not a jump', soon > start && soon < later - 1, JSON.stringify([start, soon, later]));
}

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
