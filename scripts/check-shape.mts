// Offline checks for the card's shape maths (src/meet/shape.ts): the biggest box of a shape, zoom, and changing shape.
import { clampShape, fitRect, reshape, SHAPES, zoomOf } from '../src/meet/shape.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};
const near = (a: number, b: number, e = 1e-6): boolean => Math.abs(a - b) < e;

const land = fitRect(SHAPES.landscape, 1280, 720);
check('fit: landscape in a 16:9 slide is the whole slide', near(land.w, 1280) && near(land.h, 720) && near(land.x, 0) && near(land.y, 0), JSON.stringify(land));
const port = fitRect(SHAPES.portrait, 1280, 720);
check('fit: portrait in a 16:9 slide is a full-height slice, in the middle', near(port.h, 720) && near(port.w, 405) && near(port.x, (1280 - 405) / 2) && near(port.y, 0), JSON.stringify(port));
const sq = fitRect(SHAPES.square, 1000, 1500);
check('fit: a square in a tall picture is as wide as the picture, in the middle', near(sq.w, 1000) && near(sq.h, 1000) && near(sq.y, 250), JSON.stringify(sq));
check('zoom: the biggest box of any shape is zoom 1', near(zoomOf(port, 1280, 720), 1) && near(zoomOf(land, 1280, 720), 1) && near(zoomOf(sq, 1000, 1500), 1));
check('zoom: half the width is zoom 2', near(zoomOf({ x: 0, y: 0, w: 640, h: 360 }, 1280, 720), 2));

const zoomed = { x: 300, y: 100, w: 320, h: 180 }; // zoom 4, centre 460,190
const toPortrait = reshape(zoomed, SHAPES.portrait, 1280, 720);
check('reshape: the zoom stays when the shape changes', near(zoomOf(toPortrait, 1280, 720), 4), String(zoomOf(toPortrait, 1280, 720)));
check('reshape: the middle stays when it can', near(toPortrait.x + toPortrait.w / 2, 460) && near(toPortrait.y + toPortrait.h / 2, 190), JSON.stringify(toPortrait));
check('reshape: the new box has the new shape', near(toPortrait.w / toPortrait.h, SHAPES.portrait));
const edge = reshape({ x: 1100, y: 600, w: 180, h: 120 }, SHAPES.portrait, 1280, 720);
check('reshape: a box that would stick out is moved back inside', edge.x >= 0 && edge.y >= 0 && edge.x + edge.w <= 1280 + 1e-6 && edge.y + edge.h <= 720 + 1e-6, JSON.stringify(edge));
const back = reshape(toPortrait, 1280 / 720, 1280, 720);
check('reshape: there and back again keeps the zoom', near(zoomOf(back, 1280, 720), 4));
check('shape: dragged shapes stop at a sensible width and height', clampShape(0.1) === 0.4 && clampShape(9) === 2.4 && clampShape(1.3) === 1.3);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
