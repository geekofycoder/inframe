// Development only: draws every slide of a workbook on one page, for looking at with the eye or a screenshot.
// npm run dev, then http://localhost:5173/dev/slides.html (?file=/some.pptx or .xlsx, &scale=1). Not part of the build.
import { readOfficeFile } from '../src/sheet/open.ts';
import { decodePictures, drawSlide } from '../src/sheet/draw-sheet.ts';

const q = new URLSearchParams(location.search);
const file = q.get('file') ?? '/sample-deck.pptx';
const scale = Number(q.get('scale') ?? 1);
const status = document.getElementById('status')!;
const bytes = new Uint8Array(await (await fetch(file)).arrayBuffer());
const t0 = performance.now();
const deck = readOfficeFile(bytes);
const t1 = performance.now();
const times: string[] = [];
for (const slide of deck.slides) {
  const fig = document.createElement('figure');
  const cap = document.createElement('figcaption');
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(slide.width * scale);
  canvas.height = Math.ceil(slide.height * scale);
  canvas.style.width = `${slide.width}px`;
  const s0 = performance.now();
  drawSlide(canvas.getContext('2d')!, slide, scale, await decodePictures(slide));
  times.push(`${slide.name} ${(performance.now() - s0).toFixed(0)} ms`);
  cap.textContent = `${slide.name} (${slide.kind}, ${Math.round(slide.width)} × ${Math.round(slide.height)})${slide.missing.length ? ' · not shown: ' + slide.missing.join(', ') : ''}${slide.truncated ? ' · cut to fit' : ''}`;
  fig.append(cap, canvas);
  document.body.append(fig);
}
status.textContent = `read in ${(t1 - t0).toFixed(0)} ms; drawn: ${times.join(', ')}; skipped: ${deck.skipped.map((s) => `${s.name} (${s.why})`).join(', ') || 'none'}`;
document.body.dataset.done = '1';
