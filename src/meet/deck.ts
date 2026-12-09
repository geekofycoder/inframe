// The presentation in your Meet video. A dropped .pptx (one slide per visible slide, ../sheet/pptx.ts) or .xlsx (one per
// visible sheet, ../sheet/read.ts) becomes slides. Each slide is drawn once into a picture; while it is showing, every camera
// frame gets the part of the current slide being shown, on a white card beside you. The part shown is the "crop".
//
// Two modes. Entire: the crop is the whole slide, or a zoomed-in piece of it (the zoom, the chart buttons, the box on the
// thumbnail). Specific: the crop is a snapshot, a part of a slide the person boxed in the picker; snapshots are kept in a list
// (and remembered for the file), so they can be prepared before the meeting and stepped through, or taken on the spot.
//
// Pasted text and pictures (clip.ts) use the same card: one thing is in the video at a time, the one last shown ("source"),
// and the card keeps its place, size and the hand's grip when that changes. They have no name label above the card. Text sets
// the card's height from its size; slides and pictures share the Size setting. A picture can be zoomed like a slide.
//
// Placement: "Left" means on your left as you see yourself in Meet's mirrored preview. The video that is sent is not mirrored,
// so there the card sits on the other side, and its writing reads the right way for everyone else. The card's middle is kept
// in the gestures' units (picture heights, x mirrored), so the hands can hold it where they are (deck-gestures.ts). Left,
// Centre and Right pin it to a side until a hand or the mouse moves it.

import { BRAND } from '../brand.ts';
import { OfficeError, readOfficeFile } from '../sheet/open.ts';
import { decodePictures, drawSlide, slideScale } from '../sheet/draw-sheet.ts';
import type { Rect, Slide } from '../sheet/types.ts';
import { decodePicture, PictureError, renderText, TEXT_SIZE } from './clip.ts';
import type { Level, TextAlign, TextPicture } from './clip.ts';

export type Place = 'left' | 'centre' | 'right';
export type Mode = 'entire' | 'specific';
/** What the card shows: the open file's slides, the pasted text, or the pasted picture. */
export type Source = 'slides' | 'text' | 'picture';

export interface TextInfo {
  text: string;
  font: string;
  /** Where each line sits in the card. */
  align: TextAlign;
  /** The size asked for (pixels on a 720 video), and the one used (smaller when it had to shrink to fit). */
  size: number;
  sizeUsed: number;
  fit: TextPicture['fit'];
  /** Whether there is text to show. */
  ready: boolean;
  /** The text card as drawn, for the panel's preview. */
  picture: ImageBitmap | null;
}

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
  text: TextInfo;
  pic: PictureInfo;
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
const MAX_ZOOM = 8;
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
  private textValue = '';
  private textFont = 'Arial';
  private textSize = TEXT_SIZE.initial;
  private textAlign: TextAlign = 'centre';
  private textPic: TextPicture | null = null;
  /** The video shape the text was laid out for (its lines wrap at a share of the video's width). */
  private textAspect = 16 / 9;
  private pic: Picture | null = null;
  private picState: PictureInfo['state'] = 'empty';
  private picError = '';
  private picName = '';
  private picGen = 0;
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
    this.textPic?.level.bitmap.close();
    this.textPic = null;
    this.textValue = '';
    for (const l of this.pic?.levels ?? []) l.bitmap.close();
    this.pic = null;
    this.picGen++;
    this.picState = 'empty';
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
    if (source === 'text') return !!this.textPic;
    if (source === 'picture') return !!this.pic;
    return this.state === 'ready' && this.slides.length > 0;
  }

  // ------------------------------------------------------------------ pasted text and pictures

  /** New words, font or size for the text card. Drawn now (the panel waits for a pause in typing before sending words). */
  setText(patch: { text?: string; font?: string; size?: number; align?: TextAlign }): void {
    if (this.disposed) return;
    if (patch.text !== undefined) this.textValue = patch.text;
    if (patch.font) this.textFont = patch.font;
    if (patch.align) this.textAlign = patch.align;
    if (patch.size !== undefined && Number.isFinite(patch.size)) this.textSize = Math.round(Math.max(TEXT_SIZE.min, Math.min(TEXT_SIZE.max, patch.size)));
    this.drawText();
    this.onChange();
  }

  private drawText(): void {
    const next = renderText(this.textValue, this.textFont, this.textSize, this.aspect, this.textAlign);
    const old = this.textPic;
    this.textPic = next;
    this.textAspect = this.aspect;
    old?.level.bitmap.close(); // nothing else holds it: frames are drawn on this same thread
    if (!next && this.source === 'text') this.visible = false; // emptied while showing: nothing left to show
  }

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
      const whole = { x: 0, y: 0, w: d.width, h: d.height };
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
    if (this.pic) this.pictureZoomTo((this.pic.width / this.pic.target.w) * factor, around);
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
    p.target = { x: 0, y: 0, w: p.width, h: p.height };
    this.onChange();
  }

  private resizeBase: { size: number; text: number } | null = null;

  /** Both hands took hold to resize: sizes are measured from now. */
  beginResize(): void {
    this.resizeBase = { size: this.size, text: this.textSize };
  }

  /** The hands' resize: `scale` times the size when they took hold (the text's size while text is shown). */
  resizeFromGrab(scale: number): void {
    if (!this.resizeBase) this.beginResize();
    const base = this.resizeBase!;
    if (this.visible && this.source === 'text') {
      const n = Math.round(Math.max(TEXT_SIZE.min, Math.min(TEXT_SIZE.max, base.text * scale)));
      if (n !== this.textSize) this.setText({ size: n });
    } else {
      this.setSize(base.size * scale, false);
    }
  }

  /** Bigger or smaller: the text's size while text is shown, else the card's size. */
  resizeShown(factor: number): void {
    if (this.visible && this.source === 'text') this.setText({ size: this.textSize * factor });
    else this.resizeBy(factor);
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
    this.target = { x: 0, y: 0, w: s.width, h: s.height };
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
  card(): { ready: boolean; visible: boolean; center: { x: number; y: number }; size: number } {
    // where it is going, not where the easing has got to: a grab taken from the lagging place would pull it back
    return { ready: this.hasContent(this.source), visible: this.visible, center: this.center ?? this.cardCenter(), size: this.size };
  }

  zoom(): number {
    const s = this.slides[this.index];
    return s ? s.width / this.target.w : 1;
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
      place: this.place,
      card: this.lastCard ? { ...this.lastCard } : null,
      frame: this.frameSize ? { ...this.frameSize } : null,
      picture: r ? r.levels[r.levels.length - 1].bitmap : null,
      pictureScale: r ? r.levels[r.levels.length - 1].scale : 1,
      mode: this.mode,
      snapshots: this.snapshots.map((sn) => ({ slide: sn.slide, rect: { ...sn.rect } })),
      snapshot: this.mode === 'specific' ? this.snapshot : -1,
      shown: this.source,
      text: {
        text: this.textValue,
        font: this.textFont,
        align: this.textAlign,
        size: this.textSize,
        sizeUsed: this.textPic?.sizeUsed ?? this.textSize,
        fit: this.textPic?.fit ?? 'ok',
        ready: !!this.textPic,
        picture: this.textPic?.level.bitmap ?? null,
      },
      pic: this.pictureInfo(),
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
      zoom: p ? p.width / p.target.w : 1,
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

    let levels: Level[];
    let crop: Rect;
    let label: string | null = null;
    let wantSize = this.size;
    if (this.source === 'slides') {
      const slide = this.slides[this.index];
      const r = this.rendered.get(this.index);
      if (!slide || !r) return false;
      this.crop = ease(this.crop, this.target);
      crop = this.crop;
      levels = r.levels;
      label = `${slide.name}  ·  ${this.index + 1} of ${this.slides.length}`;
    } else if (this.source === 'text') {
      if (this.textPic && Math.abs(this.textAspect - this.aspect) > 0.02) this.drawText(); // laid out for another video shape
      const t = this.textPic;
      if (!t) return false;
      crop = { x: 0, y: 0, w: t.width, h: t.height };
      levels = [t.level];
      wantSize = t.heightShare;
    } else {
      const p = this.pic;
      if (!p) return false;
      p.crop = ease(p.crop, p.target);
      crop = p.crop;
      levels = p.levels;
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
    let level = levels[0];
    for (const l of levels) if (l.scale >= need) level = l;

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

    if (label === null) {
      ctx.restore();
      return true;
    }
    // the slide's name and where it is in the file, small, above the card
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

/** A box kept inside a W by H picture, its shape kept. */
function clampRect(r: Rect, W: number, H: number): Rect {
  let { w, h } = r;
  const aspect = w / h;
  if (w > W) {
    w = W;
    h = w / aspect;
  }
  if (h > H) {
    h = H;
    w = h * aspect;
  }
  return { x: Math.max(0, Math.min(W - w, r.x)), y: Math.max(0, Math.min(H - h, r.y)), w, h };
}

/** Zoomed to `z` (1 is the whole width), keeping the box's shape and the point `around` where it is in the box. */
function zoomRect(target: Rect, z: number, around: { x: number; y: number } | undefined, W: number, H: number): Rect {
  z = Math.max(1, Math.min(MAX_ZOOM, z));
  const aspect = target.w / target.h;
  let w = W / z;
  let h = w / aspect;
  if (h > H) {
    h = H;
    w = h * aspect;
  }
  const at = around ?? { x: target.x + target.w / 2, y: target.y + target.h / 2 };
  const ux = (at.x - target.x) / target.w;
  const uy = (at.y - target.y) / target.h;
  return clampRect({ x: at.x - ux * w, y: at.y - uy * h, w, h }, W, H);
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
