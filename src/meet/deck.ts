// The presentation in your Meet video. A dropped .pptx (one slide per visible slide, ../sheet/pptx.ts) or .xlsx (one per
// visible sheet, ../sheet/read.ts) becomes slides. Each slide is drawn once into a picture; while it is showing, every camera
// frame gets the part of the current slide being shown, on a white card beside you. The part shown is the "crop".
//
// Two modes. Entire: the crop is the whole slide, or a zoomed-in piece of it (the zoom, the chart buttons, the box on the
// thumbnail). Specific: the crop is a snapshot, a part of a slide the person boxed in the picker; snapshots are kept in a list
// (and remembered for the file), so they can be prepared before the meeting and stepped through, or taken on the spot.
//
// A pasted picture (clip.ts) uses the same card: one thing is in it at a time, the one last shown ("source"), and the card
// keeps its place, size and the hand's grip when that changes. No name label above a picture. (Text is its own card beside
// this one: text-card.ts.) Slides and pictures share the Size setting. A picture can be zoomed like a slide.
//
// Placement: "Left" means on your left as you see yourself in Meet's mirrored preview. The video that is sent is not mirrored,
// so there the card sits on the other side, and its writing reads the right way for everyone else. The card's middle is kept
// in the gestures' units (picture heights, x mirrored), so the hands can hold it where they are (deck-gestures.ts). Left,
// Centre and Right pin it to a side until a hand or the mouse moves it.

import { BRAND } from '../brand.ts';
import { OfficeError, readOfficeFile } from '../sheet/open.ts';
import { decodePictures, drawSlide, slideScale } from '../sheet/draw-sheet.ts';
import type { Rect, Slide } from '../sheet/types.ts';
import { decodePicture, PictureError } from './clip.ts';
import type { Level } from './clip.ts';
import { clampCenter, mirroredBox, paintCard, paintSource, roundRect } from './card-draw.ts';
import type { RemoteView } from './remote-protocol.ts';
import { clampRect, clampShape, fitRect, reshape, zoomOf, zoomRect } from './shape.ts';
import { ScreenShare } from './screen.ts';
import type { ScreenInfo } from './screen.ts';
import { TerminalCard } from './terminal-card.ts';
import type { TerminalInfo } from './terminal-card.ts';

export type Place = 'left' | 'centre' | 'right';
export type Mode = 'entire' | 'specific';
/** What the card shows: the open file's slides, the pasted picture, a shared window, or the terminal. */
export type Source = 'slides' | 'picture' | 'screen' | 'terminal';

export interface PictureInfo {
  state: 'empty' | 'reading' | 'ready' | 'error';
  error: string;
  name: string;
  width: number;
  height: number;
  /** The part of the picture shown, in its pixels. */
  crop: Rect | null;
  zoom: number;
  /** Its smallest size, for the panel's thumbnail. */
  picture: ImageBitmap | null;
  pictureScale: number;
}

/** A part of a slide, boxed in the picker: which slide, and the box in that slide's pixels. */
export interface Snapshot {
  slide: number;
  rect: Rect;
}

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
  /** What the open file is. */
  kind: 'pptx' | 'xlsx' | '';
  error: string;
  slides: DeckSlideInfo[];
  skipped: { name: string; why: string }[];
  index: number;
  visible: boolean;
  /** The part of the current slide being shown, in slide pixels (where it is going, not where an animation is now). */
  crop: Rect | null;
  zoom: number;
  size: number;
  /** The card's shape (width over height) when it is not the picture's own, else null. */
  shape: number | null;
  /** Presentation mode: the picture fills the video, so size, shape and place do not apply. */
  presenting: boolean;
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
  mode: Mode;
  snapshots: Snapshot[];
  /** The snapshot being shown in Specific mode, or -1. */
  snapshot: number;
  /** What the card shows (when visible), or last showed. */
  shown: Source;
  pic: PictureInfo;
  screen: ScreenInfo;
  terminal: TerminalInfo;
}

interface Rendered {
  levels: Level[];
}

interface Picture {
  levels: Level[];
  width: number;
  height: number;
  name: string;
  target: Rect;
  crop: Rect;
}

/** Decks are often large because of photos (and video, which is skipped). */
const MAX_FILE = 200 * 1024 * 1024;
const CACHE = 5;
/** A snapshot smaller than this (slide pixels) is a slip of the mouse, not a box. */
const MIN_SNAPSHOT = 12;

function storageKey(file: string, bytes: number, slides: number): string {
  return `${BRAND.id}:snapshots:${file}:${bytes}:${slides}`;
}

export class Deck {
  private slides: Slide[] = [];
  private skipped: { name: string; why: string }[] = [];
  private rendered = new Map<number, Rendered>();
  private rendering = new Map<number, Promise<Rendered | null>>();
  private state: DeckInfo['state'] = 'empty';
  private error = '';
  private file = '';
  private kind: DeckInfo['kind'] = '';
  private bytes = 0;
  private index = 0;
  private mode: Mode = 'entire';
  private snapshots: Snapshot[] = [];
  private snapshot = -1;
  private target: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private crop: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private size = 0.8;
  /** The card's shape, width over height; null: the picture's own (a slide is wide, a phone screenshot tall). */
  private shape: number | null = null;
  /** Presentation mode: the picture fills the video (fitted, never cut) in place of a card beside you. */
  private presenting = false;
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
  private source: Source = 'slides';
  private pic: Picture | null = null;
  private picState: PictureInfo['state'] = 'empty';
  private picError = '';
  private picName = '';
  private picGen = 0;
  readonly screen: ScreenShare;
  /** The terminal on the card: the Terminal tab feeds it its screen. */
  readonly terminal = new TerminalCard();
  private alpha = 0;
  private last = 0;
  private reduce: boolean;
  private onChange: () => void;
  /** Where the card was last drawn in the video frame, in frame pixels (for the checks). */
  lastCard: Rect | null = null;
  /** Set by dispose(): this deck is finished with, and nothing more is read or drawn. */
  private disposed = false;

  constructor(onChange: () => void, reduceMotion: boolean) {
    this.onChange = onChange;
    this.reduce = reduceMotion;
    this.screen = new ScreenShare(
      () => this.onChange(),
      () => {
        if (this.source === 'screen') this.hide(); // Chrome's "Stop sharing": the card leaves the video
      },
    );
  }

  // ------------------------------------------------------------------ opening a file

  async open(bytes: Uint8Array, name: string): Promise<void> {
    if (this.disposed) return;
    if (bytes.byteLength > MAX_FILE) return this.fail(`${name} is larger than 200 MB. Save a copy with only the slides you need and try that.`);
    const before = this.state;
    const beforeFile = this.file;
    this.file = name;
    this.state = 'reading';
    this.error = '';
    this.onChange();
    await new Promise((r) => setTimeout(r, 0)); // let the panel say "Reading" before the work starts
    if (this.disposed) return; // closed while it was starting
    let slides: Slide[];
    let skipped: { name: string; why: string }[];
    let kind: DeckInfo['kind'];
    try {
      const read = readOfficeFile(bytes);
      slides = read.slides;
      skipped = read.skipped;
      kind = read.kind;
    } catch (error) {
      this.file = before === 'ready' ? beforeFile : name;
      this.state = before === 'ready' ? 'ready' : 'error';
      return this.fail(`${name}: ${error instanceof OfficeError ? error.message : `the file could not be read (${(error as Error).message}).`}`);
    }
    if (!slides.length) {
      this.file = before === 'ready' ? beforeFile : name;
      this.state = before === 'ready' ? 'ready' : 'error';
      return this.fail(`${name}: ${skipped.length ? 'every slide in this file is hidden, so there is nothing to show.' : 'this file has nothing to show.'}`);
    }
    for (const r of this.rendered.values()) for (const l of r.levels) l.bitmap.close();
    this.rendered.clear();
    this.rendering.clear();
    this.slides = slides;
    this.skipped = skipped;
    this.kind = kind;
    this.bytes = bytes.byteLength;
    this.index = 0;
    this.mode = 'entire';
    this.snapshots = this.loadSnapshots();
    this.snapshot = -1;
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
        console.warn(`[${BRAND.name}] A slide could not be drawn.`, error);
        return null;
      } finally {
        this.rendering.delete(i);
        this.onChange();
      }
    })();
    this.rendering.set(i, job);
    return job;
  }

  /**
   * Closing the tool: the card leaves the video, and the file and every picture drawn from it are let go. A slide still being
   * drawn finds its file gone and lets its pictures go too (see ensure). Saved snapshot boxes stay in the browser's storage.
   */
  dispose(): void {
    this.disposed = true;
    this.visible = false;
    this.alpha = 0;
    for (const r of this.rendered.values()) for (const l of r.levels) l.bitmap.close();
    this.rendered.clear();
    this.rendering.clear();
    this.slides = [];
    this.skipped = [];
    this.snapshots = [];
    this.snapshot = -1;
    this.file = '';
    this.bytes = 0;
    this.state = 'empty';
    this.lastCard = null;
    for (const l of this.pic?.levels ?? []) l.bitmap.close();
    this.pic = null;
    this.picGen++;
    this.picState = 'empty';
    this.screen.stop();
    this.terminal.feed(null);
    this.onChange = () => {};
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

  /** Shows the slides in the video. */
  show(): void {
    this.showSource('slides');
  }

  /** Puts this in the video, in place of whatever was there (the card keeps its place). Nothing happens if it is empty. */
  showSource(source: Source): void {
    if (!this.hasContent(source)) return;
    this.source = source;
    this.visible = true;
    this.onChange();
  }

  /** Takes the card out of the video if it shows this (a paste into a tab that is in the video waits for Show). */
  hideIf(source: Source): void {
    if (this.visible && this.source === source) this.hide();
  }

  /** Shows this, or hides the card if this is what it shows. */
  toggle(source: Source): void {
    if (this.visible && this.source === source) this.hide();
    else this.showSource(source);
  }

  private hasContent(source: Source): boolean {
    if (source === 'picture') return !!this.pic;
    if (source === 'screen') return this.screen.ready();
    if (source === 'terminal') return this.terminal.ready();
    return this.state === 'ready' && this.slides.length > 0;
  }

  // ------------------------------------------------------------------ a pasted picture

  /** Opens a pasted or dropped picture, in place of the last one. It is not shown until the person asks. */
  async openPicture(blob: Blob, name: string): Promise<void> {
    if (this.disposed) return;
    const gen = ++this.picGen;
    this.picState = 'reading';
    this.picError = '';
    this.picName = name;
    this.onChange();
    try {
      const d = await decodePicture(blob, name);
      if (this.disposed || gen !== this.picGen) {
        for (const l of d.levels) l.bitmap.close();
        return;
      }
      const old = this.pic;
      const whole = fitRect(this.shapeFor(d.width, d.height), d.width, d.height);
      this.pic = { levels: d.levels, width: d.width, height: d.height, name, target: whole, crop: { ...whole } };
      for (const l of old?.levels ?? []) l.bitmap.close();
      this.picState = 'ready';
    } catch (error) {
      if (this.disposed || gen !== this.picGen) return;
      // a picture already open stays open (as with a wrong file dropped mid-call)
      this.picState = this.pic ? 'ready' : 'error';
      this.picName = this.pic?.name ?? name;
      this.picError = `${name}: ${error instanceof PictureError ? error.message : 'this picture could not be opened.'}`;
    }
    this.onChange();
  }

  pictureZoomTo(z: number, around?: { x: number; y: number }): void {
    const p = this.pic;
    if (!p) return;
    p.target = zoomRect(p.target, z, around, p.width, p.height);
    this.onChange();
  }

  pictureZoomBy(factor: number, around?: { x: number; y: number }): void {
    if (this.pic) this.pictureZoomTo(zoomOf(this.pic.target, this.pic.width, this.pic.height) * factor, around);
  }

  pictureCentreOn(x: number, y: number): void {
    const p = this.pic;
    if (!p) return;
    p.target = clampRect({ ...p.target, x: x - p.target.w / 2, y: y - p.target.h / 2 }, p.width, p.height);
    this.onChange();
  }

  pictureHome(): void {
    const p = this.pic;
    if (!p) return;
    p.target = fitRect(this.shapeFor(p.width, p.height), p.width, p.height);
    this.onChange();
  }

  // ------------------------------------------------------------------ a shared window

  screenZoomTo(z: number, around?: { x: number; y: number }): void {
    const s = this.screen;
    if (!s.width) return;
    s.target = zoomRect(s.target, z, around, s.width, s.height);
    this.onChange();
  }

  screenZoomBy(factor: number, around?: { x: number; y: number }): void {
    const s = this.screen;
    if (s.width) this.screenZoomTo(zoomOf(s.target, s.width, s.height) * factor, around);
  }

  screenCentreOn(x: number, y: number): void {
    const s = this.screen;
    if (!s.width) return;
    s.target = clampRect({ ...s.target, x: x - s.target.w / 2, y: y - s.target.h / 2 }, s.width, s.height);
    this.onChange();
  }

  screenHome(): void {
    const s = this.screen;
    if (s.width) s.target = fitRect(this.shapeFor(s.width, s.height), s.width, s.height);
    this.onChange();
  }

  private resizeBase: number | null = null;

  /** Both hands took hold to resize: sizes are measured from now. */
  beginResize(): void {
    this.resizeBase = this.size;
  }

  /** The hands' resize: `scale` times the size when they took hold. */
  resizeFromGrab(scale: number): void {
    if (this.resizeBase === null) this.beginResize();
    this.setSize(this.resizeBase! * scale, false);
  }

  hide(): void {
    this.visible = false;
    this.onChange();
  }

  /** Shows a whole slide (Entire mode). */
  goTo(i: number): void {
    if (!this.slides.length) return;
    const n = this.slides.length;
    this.mode = 'entire';
    this.index = ((i % n) + n) % n;
    this.home(true);
    this.prefetch();
    this.onChange();
  }

  private prefetch(): void {
    void this.ensure(this.index).then(() => {
      void this.ensure(this.index + 1);
      void this.ensure(this.index - 1);
    });
  }

  /** The next slide, or in Specific mode the next snapshot. */
  next(): void {
    if (this.mode === 'specific') this.stepSnapshot(1);
    else this.goTo(this.index + 1);
  }

  prev(): void {
    if (this.mode === 'specific') this.stepSnapshot(-1);
    else this.goTo(this.index - 1);
  }

  /** The whole slide. */
  home(snap = false): void {
    const s = this.slides[this.index];
    if (!s) return;
    this.target = fitRect(this.shapeFor(s.width, s.height), s.width, s.height);
    if (snap) this.crop = { ...this.target };
    this.onChange();
  }

  // ------------------------------------------------------------------ Entire and Specific, and the snapshots

  setMode(mode: Mode): void {
    if (!this.slides.length) return;
    if (mode === 'entire') {
      this.mode = 'entire';
      this.home();
      return;
    }
    this.mode = 'specific';
    if (this.snapshots.length) this.showSnapshot(Math.max(0, Math.min(this.snapshots.length - 1, this.snapshot)));
    else this.onChange();
  }

  /** Keeps a part of a slide; `present` shows it at once (and switches to Specific). Returns its place in the list. */
  addSnapshot(slide: number, rect: Rect, present: boolean): number {
    const s = this.slides[slide];
    if (!s || rect.w < MIN_SNAPSHOT || rect.h < MIN_SNAPSHOT) return -1;
    const r = {
      x: Math.max(0, Math.min(s.width - MIN_SNAPSHOT, rect.x)),
      y: Math.max(0, Math.min(s.height - MIN_SNAPSHOT, rect.y)),
      w: 0,
      h: 0,
    };
    r.w = Math.min(s.width - r.x, rect.w);
    r.h = Math.min(s.height - r.y, rect.h);
    this.snapshots.push({ slide, rect: r });
    this.saveSnapshots();
    const at = this.snapshots.length - 1;
    if (present) {
      // "present it then and there": shown in the video at once, even if the card was hidden
      this.showSnapshot(at);
      this.show();
    } else {
      this.onChange();
    }
    return at;
  }

  /** Shows a snapshot (Specific mode): its slide, cropped to its box. */
  showSnapshot(i: number): void {
    const sn = this.snapshots[i];
    if (!sn) return;
    const sameSlide = sn.slide === this.index;
    this.mode = 'specific';
    this.snapshot = i;
    this.index = sn.slide;
    this.target = { ...sn.rect };
    if (!sameSlide) this.crop = { ...this.target };
    this.prefetch();
    this.onChange();
  }

  stepSnapshot(d: number): void {
    const n = this.snapshots.length;
    if (!n) return;
    this.showSnapshot((((this.snapshot < 0 ? (d > 0 ? -1 : 0) : this.snapshot) + d) % n + n) % n);
  }

  removeSnapshot(i: number): void {
    if (!this.snapshots[i]) return;
    this.snapshots.splice(i, 1);
    this.saveSnapshots();
    if (this.snapshot === i) {
      this.snapshot = -1;
      if (this.mode === 'specific') {
        if (this.snapshots.length) this.showSnapshot(Math.min(i, this.snapshots.length - 1));
        else this.home();
      }
    } else if (this.snapshot > i) {
      this.snapshot--;
    }
    this.onChange();
  }

  /** The full-size picture of a slide, for the snapshot picker (drawn if it is not yet). */
  async fullPicture(i: number): Promise<{ bitmap: ImageBitmap; scale: number; width: number; height: number } | null> {
    const r = await this.ensure(i);
    const s = this.slides[i];
    if (!r || !s) return null;
    return { bitmap: r.levels[0].bitmap, scale: r.levels[0].scale, width: s.width, height: s.height };
  }

  /** A slide's smallest picture (about 700 pixels wide), for the snapshot list's thumbnails. */
  async smallPicture(i: number): Promise<{ bitmap: ImageBitmap; scale: number } | null> {
    const r = await this.ensure(i);
    if (!r) return null;
    const l = r.levels[r.levels.length - 1];
    return { bitmap: l.bitmap, scale: l.scale };
  }

  private loadSnapshots(): Snapshot[] {
    try {
      const raw = localStorage.getItem(storageKey(this.file, this.bytes, this.slides.length));
      const list = raw ? (JSON.parse(raw) as Snapshot[]) : [];
      // keep only boxes that still fit a slide of this file
      return list.filter((sn) => {
        const s = this.slides[sn?.slide];
        const r = sn?.rect;
        return !!s && !!r && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w >= MIN_SNAPSHOT && r.h >= MIN_SNAPSHOT && r.x + r.w <= s.width + 1 && r.y + r.h <= s.height + 1;
      });
    } catch {
      return [];
    }
  }

  private saveSnapshots(): void {
    try {
      const key = storageKey(this.file, this.bytes, this.slides.length);
      if (this.snapshots.length) localStorage.setItem(key, JSON.stringify(this.snapshots));
      else localStorage.removeItem(key);
    } catch {
      // storage blocked: the list lasts until the page reloads
    }
  }

  /** One chart on the slide, with a little room round it. */
  zoomToChart(n: number): void {
    if (this.mode === 'specific') return;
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
    if (!s || this.mode === 'specific') return; // in Specific mode the part shown is the snapshot
    this.target = zoomRect(this.target, z, around, s.width, s.height);
    this.onChange();
  }

  zoomBy(factor: number, around?: { x: number; y: number }): void {
    this.zoomTo(this.zoom() * factor, around);
  }

  /** Moves the crop so its middle is at this point of the slide. */
  centreOn(x: number, y: number): void {
    if (this.mode === 'specific') return;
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

  /** The shape the card takes for a picture of this size. In presentation mode the picture keeps its own shape, whatever Shape says. */
  private shapeFor(w: number, h: number): number {
    return this.presenting ? w / h : (this.shape ?? w / h);
  }

  /** Re-fits what is shown to the shape now wanted: the same middle and zoom, a part of the picture of that shape. */
  private applyShape(): void {
    const s = this.slides[this.index];
    if (s && this.mode === 'entire') this.target = reshape(this.target, this.shapeFor(s.width, s.height), s.width, s.height);
    const p = this.pic;
    if (p) p.target = reshape(p.target, this.shapeFor(p.width, p.height), p.width, p.height);
    this.screen.shape = this.presenting ? null : this.shape;
    if (this.screen.width) this.screen.target = reshape(this.screen.target, this.shapeFor(this.screen.width, this.screen.height), this.screen.width, this.screen.height);
  }

  /**
   * Makes the card this shape (width over height), or null for the picture's own. What is shown becomes a part of the picture
   * with the same middle and zoom. A snapshot (Specific mode) is its own shape, so it is left alone.
   */
  setShape(shape: number | null): void {
    this.shape = shape === null ? null : clampShape(shape);
    this.applyShape();
    this.onChange();
  }

  /** Presentation mode on or off. The shape the person chose for the card is kept for when they come back. */
  setPresenting(on: boolean): void {
    if (on === this.presenting) return;
    this.presenting = on;
    this.applyShape();
    this.onChange();
  }

  /** Lets go of Left, Centre or Right, where the card is now (the mouse is about to resize it from its middle). */
  unpin(): void {
    if (this.place) this.moveTo(this.cardCenter());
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

  /** Where the card's middle is now (gesture units), pinned or not: what the hands take hold of. */
  cardCenter(): { x: number; y: number } {
    return this.shownCenter ?? this.center ?? { x: this.aspect / 2, y: 0.5 };
  }

  /** The card for the hand gestures. */
  card(): { ready: boolean; visible: boolean; center: { x: number; y: number }; size: number; box?: Rect } {
    // where it is going, not where the easing has got to: a grab taken from the lagging place would pull it back
    const box = this.lastCard && this.frameSize ? mirroredBox(this.lastCard, this.frameSize.h, this.aspect) : undefined;
    return { ready: !this.presenting && this.hasContent(this.source), visible: this.visible, center: this.center ?? this.cardCenter(), size: this.size, box }; // in presentation mode it fills the video: nothing for a hand to move
  }

  zoom(): number {
    const s = this.slides[this.index];
    return s ? zoomOf(this.target, s.width, s.height) : 1;
  }

  /** What the phone remote shows: the current slide, and the part of it that is going into the video. Null unless slides are what the card shows. */
  remoteView(): RemoteView | null {
    const s = this.slides[this.index];
    if (!s || this.source !== 'slides') return null;
    return { key: `${this.file}|${this.bytes}|${this.index}`, index: this.index, count: this.slides.length, name: s.name, w: s.width, h: s.height, crop: { ...this.target }, canZoom: this.mode === 'entire' };
  }

  /** A slide's picture for the phone: the biggest one that is at most `maxWidth` wide (else the smallest there is). */
  async remoteBitmap(index: number, maxWidth: number): Promise<ImageBitmap | null> {
    const r = await this.ensure(index);
    if (!r) return null;
    return (r.levels.find((l) => l.bitmap.width <= maxWidth) ?? r.levels[r.levels.length - 1]).bitmap;
  }

  /** Where a point of the card (shares across and down it) is in the video frame (shares of the frame), or null when the card is not drawn. */
  spotAt(u: number, v: number): { x: number; y: number } | null {
    const c = this.lastCard;
    const f = this.frameSize;
    if (!c || !f || this.alpha < 0.5) return null;
    return { x: (c.x + u * c.w) / f.w, y: (c.y + v * c.h) / f.h };
  }

  private clamp(r: Rect): Rect {
    const s = this.slides[this.index];
    return s ? clampRect(r, s.width, s.height) : r;
  }

  info(): DeckInfo {
    const r = this.rendered.get(this.index);
    const top = r?.levels[0];
    return {
      state: this.state,
      file: this.file,
      kind: this.kind,
      error: this.error,
      slides: this.slides.map((s) => ({ name: s.name, kind: s.kind, width: s.width, height: s.height, charts: chartsOf(s).map((c) => ({ label: c.label, rect: c.rect })), missing: s.missing, truncated: s.truncated })),
      skipped: this.skipped,
      index: this.index,
      visible: this.visible,
      crop: this.slides.length ? { ...this.target } : null,
      zoom: this.zoom(),
      size: this.size,
      shape: this.shape,
      presenting: this.presenting,
      place: this.place,
      card: this.lastCard ? { ...this.lastCard } : null,
      frame: this.frameSize ? { ...this.frameSize } : null,
      picture: r ? r.levels[r.levels.length - 1].bitmap : null,
      pictureScale: r ? r.levels[r.levels.length - 1].scale : 1,
      mode: this.mode,
      snapshots: this.snapshots.map((sn) => ({ slide: sn.slide, rect: { ...sn.rect } })),
      snapshot: this.mode === 'specific' ? this.snapshot : -1,
      shown: this.source,
      pic: this.pictureInfo(),
      screen: this.screen.info(),
      terminal: this.terminal.info(),
    };
  }

  private pictureInfo(): PictureInfo {
    const p = this.pic;
    const small = p?.levels[p.levels.length - 1];
    return {
      state: this.picState,
      error: this.picError,
      name: p?.name ?? this.picName,
      width: p?.width ?? 0,
      height: p?.height ?? 0,
      crop: p ? { ...p.target } : null,
      zoom: p ? zoomOf(p.target, p.width, p.height) : 1,
      picture: small?.bitmap ?? null,
      pictureScale: small?.scale ?? 1,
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
    // ease the crop toward where it is going
    const k = this.reduce ? 1 : 1 - Math.exp(-dt / 90);
    // the card itself follows the hands with a shorter time constant: the hand readings are smoothed already, and every
    // millisecond of easing on top is lag the person feels
    const kc = this.reduce ? 1 : 1 - Math.exp(-dt / (this.handDriven ? 40 : 90));
    const ease = (from: Rect, to: Rect): Rect => ({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, w: from.w + (to.w - from.w) * k, h: from.h + (to.h - from.h) * k });
    this.aspect = width / height;
    this.frameSize = { w: width, h: height };

    let levels: Level[] = [];
    let video: CanvasImageSource | null = null;
    let crop: Rect;
    let label: string | null = null;
    const wantSize = this.size;
    if (this.source === 'slides') {
      const slide = this.slides[this.index];
      const r = this.rendered.get(this.index);
      if (!slide || !r) return false;
      this.crop = ease(this.crop, this.target);
      crop = this.crop;
      levels = r.levels;
      label = `${slide.name}  ·  ${this.index + 1} of ${this.slides.length}`;
    } else if (this.source === 'screen') {
      const s = this.screen;
      if (!s.ready()) {
        this.lastCard = null;
        return false;
      }
      s.fit();
      s.crop = ease(s.crop, s.target);
      crop = s.crop;
      video = s.source;
    } else if (this.source === 'terminal') {
      const t = this.terminal;
      const picture = t.source;
      if (!picture) {
        this.lastCard = null;
        if (this.visible) this.hide(); // the terminal is gone (the program ended, the helper stopped): never leave a frozen screen in the video
        return false;
      }
      video = picture;
      crop = { x: 0, y: 0, w: t.width, h: t.height };
    } else {
      const p = this.pic;
      if (!p) return false;
      p.crop = ease(p.crop, p.target);
      crop = p.crop;
      levels = p.levels;
    }
    if (this.presenting) {
      // presentation mode: the picture fills the video, fitted and never cut, on dark where it does not reach
      const fit = fitRect(crop.w / crop.h, width, height);
      ctx.save();
      ctx.globalAlpha = this.alpha;
      ctx.fillStyle = '#0e0f11';
      ctx.fillRect(0, 0, width, height);
      ctx.restore();
      this.lastCard = fit;
      if (video) paintSource(ctx, video, crop, fit, this.alpha, height, true);
      else paintCard(ctx, levels, crop, fit, this.alpha, height, true);
      return true;
    }
    this.shownSize += (wantSize - this.shownSize) * kc;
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
    const clampTo = (c: { x: number; y: number }): { x: number; y: number } => clampCenter(c, halfW, halfH, m, this.aspect);
    target = clampTo(target ?? { x: this.aspect - m - halfW, y: 0.5 });
    if (this.center) this.center = target;
    const shown = this.shownCenter ?? target;
    this.shownCenter = clampTo({ x: shown.x + (target.x - shown.x) * kc, y: shown.y + (target.y - shown.y) * kc });
    // the sent video is not mirrored: a middle at x (mirrored) is at aspect - x in it
    const x = (this.aspect - this.shownCenter.x) * height - W / 2;
    const y = this.shownCenter.y * height - H / 2;
    const card = { x, y, w: W, h: H };
    this.lastCard = card;
    if (video) paintSource(ctx, video, crop, card, this.alpha, height);
    else paintCard(ctx, levels, crop, card, this.alpha, height);

    if (label === null) return true;
    // the slide's name and where it is in the file, small, above the card
    const fs = Math.max(11, Math.round(height * 0.024));
    ctx.save();
    ctx.font = `600 ${fs}px "Google Sans", Roboto, system-ui, sans-serif`;
    const tw = ctx.measureText(label).width;
    const ph = fs * 1.7;
    const py = y - ph - fs * 0.45 >= 4 ? y - ph - fs * 0.45 : y + fs * 0.45;
    const px = x;
    ctx.globalAlpha = this.alpha;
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

function chartsOf(s: Slide): { label: string; rect: Rect }[] {
  const out: { label: string; rect: Rect }[] = [];
  for (const d of s.drawings) if (d.kind === 'chart') out.push({ label: d.label, rect: d.focus });
  // a sheet that is only a chart does not need "zoom to chart"
  return s.kind === 'chartsheet' ? [] : out;
}
