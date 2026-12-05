// The dashboard in your Meet video. A dropped .xlsx becomes slides (one per visible sheet, see ../sheet/read.ts). Each slide is
// drawn once into a picture; while the dashboard is on, every camera frame gets the part of the current slide being shown,
// on a white card beside you. The part shown is the "crop": the whole sheet, or a zoomed-in piece of it such as one chart.
//
// Placement follows the globe's rule: "Left" means on your left as you see yourself in Meet's mirrored preview. The video that
// is sent is not mirrored, so there the card sits on the other side, and its writing reads the right way for everyone else.
// The card's middle is kept in the gestures' units (picture heights, x mirrored), so the hands can hold it where they are
// (deck-gestures.ts). Left, Centre and Right pin it to a side until a hand or the mouse moves it.

import { readWorkbook, WorkbookError } from '../sheet/read.ts';
import { decodePictures, drawSlide, slideScale } from '../sheet/draw-sheet.ts';
import type { Rect, Slide } from '../sheet/types.ts';

export type Place = 'left' | 'centre' | 'right';

export interface DeckSlideInfo {
  name: string;
  kind: Slide['kind'];
  width: number;
  height: number;
  charts: { label: string; rect: Rect }[];
  missing: string[];
  truncated: boolean;
}

export interface DeckInfo {
  state: 'empty' | 'reading' | 'ready' | 'error';
  file: string;
  error: string;
  slides: DeckSlideInfo[];
  skipped: { name: string; why: string }[];
  index: number;
  visible: boolean;
  /** The part of the current slide being shown, in slide pixels (where it is going, not where an animation is now). */
  crop: Rect | null;
  zoom: number;
  size: number;
  /** The side it is pinned to, or null once a hand or the mouse has moved it. */
  place: Place | null;
  /** Where the card is in the video frame, in the frame's pixels, and the frame's size; null when it is not drawn. */
  card: Rect | null;
  frame: { w: number; h: number } | null;
  /**
   * The current slide's smallest picture (about 700 pixels wide), for the panel's thumbnail; null while it is being drawn.
   * Drawing the thumbnail from the full-size picture took about 12 ms on the thread that also reads the hands.
   */
  picture: ImageBitmap | null;
  pictureScale: number;
}

interface Rendered {
  levels: { bitmap: ImageBitmap; scale: number }[];
}

const MAX_FILE = 50 * 1024 * 1024;
const MAX_ZOOM = 8;
const CACHE = 5;

export class Deck {
  private slides: Slide[] = [];
  private skipped: { name: string; why: string }[] = [];
  private rendered = new Map<number, Rendered>();
  private rendering = new Map<number, Promise<Rendered | null>>();
  private state: DeckInfo['state'] = 'empty';
  private error = '';
  private file = '';
  private index = 0;
  private target: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private crop: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private size = 0.8;
  private shownSize = 0.8;
  /** The hands moved or resized it last: it then follows more tightly, as the hand readings are already smoothed. */
  private handDriven = false;
  private place: Place | null = 'right';
  /** The card's middle, in picture heights with x mirrored (as the person sees themselves), when it is not pinned to a side. */
  private center: { x: number; y: number } | null = null;
  private shownCenter: { x: number; y: number } | null = null;
  private aspect = 16 / 9;
  private frameSize: { w: number; h: number } | null = null;
  visible = false;
  private alpha = 0;
  private last = 0;
  private reduce: boolean;
  private onChange: () => void;
  /** Where the card was last drawn in the video frame, in frame pixels (for the checks). */
  lastCard: Rect | null = null;

  constructor(onChange: () => void, reduceMotion: boolean) {
    this.onChange = onChange;
    this.reduce = reduceMotion;
  }

  // ------------------------------------------------------------------ opening a file

  async open(bytes: Uint8Array, name: string): Promise<void> {
    this.file = name;
    if (bytes.byteLength > MAX_FILE) return this.fail(`${name} is larger than 50 MB. Save a copy with only the dashboard sheets and try that.`);
    const before = this.state;
    this.state = 'reading';
    this.error = '';
    this.onChange();
    await new Promise((r) => setTimeout(r, 0)); // let the panel say "Reading" before the work starts
    let slides: Slide[];
    let skipped: { name: string; why: string }[];
    try {
      const deck = readWorkbook(bytes);
      slides = deck.slides;
      skipped = deck.skipped;
    } catch (error) {
      this.state = before === 'ready' ? 'ready' : 'error';
      return this.fail(`${name}: ${error instanceof WorkbookError ? error.message : `the file could not be read (${(error as Error).message}).`}`);
    }
    if (!slides.length) {
      this.state = before === 'ready' ? 'ready' : 'error';
      return this.fail(`${name}: ${skipped.length ? 'every sheet in this file is hidden, so there is nothing to show.' : 'this file has no sheets to show.'}`);
    }
    for (const r of this.rendered.values()) for (const l of r.levels) l.bitmap.close();
    this.rendered.clear();
    this.rendering.clear();
    this.slides = slides;
    this.skipped = skipped;
    this.index = 0;
    this.home(true);
    this.state = 'ready';
    this.onChange();
    await this.ensure(0);
    void this.ensure(1);
    this.onChange();
  }

  /** A file that cannot be shown. One already open stays open (a wrong file dropped mid-call should not take the slides away). */
  private fail(message: string): void {
    this.state = this.slides.length ? 'ready' : 'error';
    this.error = message;
    this.onChange();
  }

  /** Draws a slide into pictures at a few sizes (each half the last), so the video can always copy from one near its size. */
  private ensure(i: number): Promise<Rendered | null> {
    const done = this.rendered.get(i);
    if (done) return Promise.resolve(done);
    const busy = this.rendering.get(i);
    if (busy) return busy;
    const slide = this.slides[i];
    if (!slide) return Promise.resolve(null);
    const job = (async (): Promise<Rendered | null> => {
      try {
        const scale = slideScale(slide, 12_000_000);
        const pictures = await decodePictures(slide);
        const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(slide.width * scale)), Math.max(1, Math.ceil(slide.height * scale)));
        const ctx = canvas.getContext('2d')!;
        drawSlide(ctx, slide, scale, pictures);
        for (const p of pictures.values()) p.close();
        const levels = [{ bitmap: canvas.transferToImageBitmap(), scale }];
        while (levels[levels.length - 1].bitmap.width > 700 && levels.length < 4) {
          const prev = levels[levels.length - 1];
          const bitmap = await createImageBitmap(prev.bitmap, { resizeWidth: Math.round(prev.bitmap.width / 2), resizeHeight: Math.round(prev.bitmap.height / 2), resizeQuality: 'high' });
          levels.push({ bitmap, scale: prev.scale / 2 });
        }
        if (this.slides[i] !== slide) {
          for (const l of levels) l.bitmap.close();
          return null; // another file was opened meanwhile
        }
        const r = { levels };
        this.rendered.set(i, r);
        this.evict();
        return r;
      } catch (error) {
        console.warn('[Hand globe] A slide could not be drawn.', error);
        return null;
      } finally {
        this.rendering.delete(i);
        this.onChange();
      }
    })();
    this.rendering.set(i, job);
    return job;
  }

  /** Keeps only the slides near the current one in memory. */
  private evict(): void {
    if (this.rendered.size <= CACHE) return;
    const far = [...this.rendered.keys()].sort((a, b) => Math.abs(b - this.index) - Math.abs(a - this.index));
    for (const k of far.slice(0, this.rendered.size - CACHE)) {
      for (const l of this.rendered.get(k)!.levels) l.bitmap.close();
      this.rendered.delete(k);
    }
  }

  // ------------------------------------------------------------------ what the panel and the hands do

  show(): void {
    if (this.state !== 'ready') return;
    this.visible = true;
    this.onChange();
  }

  hide(): void {
    this.visible = false;
    this.onChange();
  }

  goTo(i: number): void {
    if (!this.slides.length) return;
    const n = this.slides.length;
    this.index = ((i % n) + n) % n;
    this.home(true);
    void this.ensure(this.index).then(() => {
      void this.ensure(this.index + 1);
      void this.ensure(this.index - 1);
    });
    this.onChange();
  }

  next(): void {
    this.goTo(this.index + 1);
  }

  prev(): void {
    this.goTo(this.index - 1);
  }

  /** The whole sheet. */
  home(snap = false): void {
    const s = this.slides[this.index];
    if (!s) return;
    this.target = { x: 0, y: 0, w: s.width, h: s.height };
    if (snap) this.crop = { ...this.target };
    this.onChange();
  }

  /** One chart on the slide, with a little room round it. */
  zoomToChart(n: number): void {
    const s = this.slides[this.index];
    const charts = s ? chartsOf(s) : [];
    const c = charts[n];
    if (!s || !c) return this.home();
    const pad = Math.max(8, Math.min(c.rect.w, c.rect.h) * 0.04);
    this.target = this.clamp({ x: c.rect.x - pad, y: c.rect.y - pad, w: c.rect.w + pad * 2, h: c.rect.h + pad * 2 });
    this.onChange();
  }

  /** How far in: 1 is the whole sheet's width; the crop keeps its shape and its middle. */
  zoomTo(z: number, around?: { x: number; y: number }): void {
    const s = this.slides[this.index];
    if (!s) return;
    z = Math.max(1, Math.min(MAX_ZOOM, z));
    const aspect = this.target.w / this.target.h;
    let w = s.width / z;
    let h = w / aspect;
    if (h > s.height) {
      h = s.height;
      w = h * aspect;
    }
    const at = around ?? { x: this.target.x + this.target.w / 2, y: this.target.y + this.target.h / 2 };
    // keep the point under the pointer where it is in the crop
    const ux = (at.x - this.target.x) / this.target.w;
    const uy = (at.y - this.target.y) / this.target.h;
    this.target = this.clamp({ x: at.x - ux * w, y: at.y - uy * h, w, h });
    this.onChange();
  }

  zoomBy(factor: number, around?: { x: number; y: number }): void {
    this.zoomTo(this.zoom() * factor, around);
  }

  /** Moves the crop so its middle is at this point of the slide. */
  centreOn(x: number, y: number): void {
    this.target = this.clamp({ ...this.target, x: x - this.target.w / 2, y: y - this.target.h / 2 });
    this.onChange();
  }

  panBy(dx: number, dy: number): void {
    this.target = this.clamp({ ...this.target, x: this.target.x + dx, y: this.target.y + dy });
    this.onChange();
  }

  /** `notify` false skips telling the panel (the hands do this on every frame; the panel catches up on its own timer). */
  setSize(size: number, notify = true): void {
    this.size = Math.max(0.3, Math.min(0.96, size));
    this.handDriven = !notify;
    if (notify) this.onChange();
  }

  resizeBy(factor: number): void {
    this.setSize(this.size * factor);
  }

  setPlace(place: Place): void {
    this.place = place;
    this.center = null;
    this.handDriven = false;
    this.onChange();
  }

  /** Puts the card's middle here (gesture units: picture heights, x mirrored). It is no longer pinned to a side. */
  moveTo(center: { x: number; y: number }, notify = true): void {
    this.center = { ...center };
    this.place = null;
    this.handDriven = !notify;
    if (notify) this.onChange();
  }

  /** Moves the card by a share of the sent frame's width and height (as dragged on the preview, which is not mirrored). */
  dragBy(dxShare: number, dyShare: number): void {
    const c = this.center ?? this.cardCenter(); // from where it is going, so quick drags add up rather than lag
    this.moveTo({ x: c.x - dxShare * this.aspect, y: c.y + dyShare });
  }

  /** Opens the card with its middle here and this tall, as the hands' opening gesture does. */
  openAt(center: { x: number; y: number }, size: number): void {
    if (this.state !== 'ready') return;
    this.size = Math.max(0.3, Math.min(0.96, size));
    this.shownSize = this.size;
    this.center = { ...center };
    this.shownCenter = { ...center };
    this.place = null;
    this.show();
  }

  /** Where the card's middle is now (gesture units), pinned or not: what the hands take hold of. */
  cardCenter(): { x: number; y: number } {
    return this.shownCenter ?? this.center ?? { x: this.aspect / 2, y: 0.5 };
  }

  /** The card for the hand gestures. */
  card(): { ready: boolean; visible: boolean; center: { x: number; y: number }; size: number } {
    // where it is going, not where the easing has got to: a grab taken from the lagging place would pull it back
    return { ready: this.state === 'ready', visible: this.visible, center: this.center ?? this.cardCenter(), size: this.size };
  }

  zoom(): number {
    const s = this.slides[this.index];
    return s ? s.width / this.target.w : 1;
  }

  private clamp(r: Rect): Rect {
    const s = this.slides[this.index];
    if (!s) return r;
    let { w, h } = r;
    const aspect = w / h;
    if (w > s.width) {
      w = s.width;
      h = w / aspect;
    }
    if (h > s.height) {
      h = s.height;
      w = h * aspect;
    }
    const x = Math.max(0, Math.min(s.width - w, r.x));
    const y = Math.max(0, Math.min(s.height - h, r.y));
    return { x, y, w, h };
  }

  info(): DeckInfo {
    const r = this.rendered.get(this.index);
    const top = r?.levels[0];
    return {
      state: this.state,
      file: this.file,
      error: this.error,
      slides: this.slides.map((s) => ({ name: s.name, kind: s.kind, width: s.width, height: s.height, charts: chartsOf(s).map((c) => ({ label: c.label, rect: c.rect })), missing: s.missing, truncated: s.truncated })),
      skipped: this.skipped,
      index: this.index,
      visible: this.visible,
      crop: this.slides.length ? { ...this.target } : null,
      zoom: this.zoom(),
      size: this.size,
      place: this.place,
      card: this.lastCard ? { ...this.lastCard } : null,
      frame: this.frameSize ? { ...this.frameSize } : null,
      picture: r ? r.levels[r.levels.length - 1].bitmap : null,
      pictureScale: r ? r.levels[r.levels.length - 1].scale : 1,
    };
  }

  /** Whether there is anything to draw on this frame (it is showing, or still fading out). */
  drawing(): boolean {
    return this.visible || this.alpha > 0.001;
  }

  // ------------------------------------------------------------------ every video frame

  /**
   * Draws the card onto a video frame that already holds the camera picture. `width` and `height` are the frame's pixels.
   * Returns false when nothing was drawn.
   */
  draw(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number, now: number): boolean {
    const dt = this.last ? Math.min(100, now - this.last) : 16;
    this.last = now;
    const fade = this.reduce ? 1 : 1 - Math.exp(-dt / 70);
    this.alpha += ((this.visible ? 1 : 0) - this.alpha) * fade;
    if (this.reduce) this.alpha = this.visible ? 1 : 0;
    if (this.alpha < 0.001) {
      this.lastCard = null;
      this.shownCenter = null;
      return false;
    }
    const slide = this.slides[this.index];
    const r = this.rendered.get(this.index);
    if (!slide || !r) return false;
    // ease the crop toward where it is going
    const k = this.reduce ? 1 : 1 - Math.exp(-dt / 90);
    // the card itself follows the hands with a shorter time constant: the hand readings are smoothed already, and every
    // millisecond of easing on top is lag the person feels
    const kc = this.reduce ? 1 : 1 - Math.exp(-dt / (this.handDriven ? 40 : 90));
    this.crop = {
      x: this.crop.x + (this.target.x - this.crop.x) * k,
      y: this.crop.y + (this.target.y - this.crop.y) * k,
      w: this.crop.w + (this.target.w - this.crop.w) * k,
      h: this.crop.h + (this.target.h - this.crop.h) * k,
    };
    const crop = this.crop;

    this.aspect = width / height;
    this.frameSize = { w: width, h: height };
    this.shownSize += (this.size - this.shownSize) * kc;
    // the card's size: `size` of the frame's height, unless that makes it too wide
    const margin = Math.round(height * 0.04);
    let H = height * this.shownSize;
    let W = H * (crop.w / crop.h);
    const maxW = width - margin * 2;
    if (W > maxW) {
      W = maxW;
      H = W / (crop.w / crop.h);
    }
    // Where its middle goes, in gesture units (x mirrored). Pinned: Left and Right are as the person sees themselves.
    const halfW = W / 2 / height;
    const halfH = H / 2 / height;
    const m = margin / height;
    let target = this.center;
    if (this.place) {
      const x = this.place === 'centre' ? this.aspect / 2 : this.place === 'left' ? m + halfW : this.aspect - m - halfW;
      target = { x, y: 0.5 };
    }
    // kept inside the picture; a hand or a drag past the edge stops it there
    const clampTo = (c: { x: number; y: number }): { x: number; y: number } => ({
      x: Math.max(Math.min(m + halfW, this.aspect / 2), Math.min(Math.max(this.aspect - m - halfW, this.aspect / 2), c.x)),
      y: Math.max(Math.min(m + halfH, 0.5), Math.min(Math.max(1 - m - halfH, 0.5), c.y)),
    });
    target = clampTo(target ?? { x: this.aspect - m - halfW, y: 0.5 });
    if (this.center) this.center = target;
    const shown = this.shownCenter ?? target;
    this.shownCenter = clampTo({ x: shown.x + (target.x - shown.x) * kc, y: shown.y + (target.y - shown.y) * kc });
    // the sent video is not mirrored: a middle at x (mirrored) is at aspect - x in it
    const x = (this.aspect - this.shownCenter.x) * height - W / 2;
    const y = this.shownCenter.y * height - H / 2;
    const card = { x, y, w: W, h: H };
    this.lastCard = card;

    // the closest picture at least as sharp as the card needs
    const need = W / crop.w; // frame pixels per slide pixel
    let level = r.levels[0];
    for (const l of r.levels) if (l.scale >= need) level = l;

    const radius = Math.max(4, height * 0.012);
    ctx.save();
    ctx.globalAlpha = this.alpha;
    // a soft shadow, drawn as two faint outlines (a real blur costs too much on every frame)
    ctx.fillStyle = 'rgba(0,0,0,0.10)';
    roundRect(ctx, x - 3, y - 1, W + 6, H + 7, radius + 3);
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    roundRect(ctx, x - 1, y, W + 2, H + 3, radius + 1);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    roundRect(ctx, x, y, W, H, radius);
    ctx.fill();
    ctx.save();
    roundRect(ctx, x, y, W, H, radius);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(level.bitmap, crop.x * level.scale, crop.y * level.scale, crop.w * level.scale, crop.h * level.scale, x, y, W, H);
    ctx.restore();

    // the sheet's name and where it is in the file, small, above the card
    const label = `${slide.name}  ·  ${this.index + 1} of ${this.slides.length}`;
    const fs = Math.max(11, Math.round(height * 0.024));
    ctx.font = `600 ${fs}px "Google Sans", Roboto, system-ui, sans-serif`;
    const tw = ctx.measureText(label).width;
    const ph = fs * 1.7;
    const py = y - ph - fs * 0.45 >= 4 ? y - ph - fs * 0.45 : y + fs * 0.45;
    const px = x;
    ctx.fillStyle = 'rgba(32,33,36,0.82)';
    roundRect(ctx, px, py, tw + fs * 1.4, ph, ph / 2);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(label, px + fs * 0.7, py + ph / 2 + 0.5);
    ctx.restore();
    return true;
  }
}

function roundRect(ctx: OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function chartsOf(s: Slide): { label: string; rect: Rect }[] {
  const out: { label: string; rect: Rect }[] = [];
  for (const d of s.drawings) if (d.kind === 'chart') out.push({ label: d.label, rect: d.focus });
  // a sheet that is only a chart does not need "zoom to chart"
  return s.kind === 'chartsheet' ? [] : out;
}
