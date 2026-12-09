// The text card: pasted or typed words on their own card in the video, beside whatever the main card shows (a slide or a
// picture), or alone. It has its own words, font, size and alignment, and its own place: it starts at the bottom in the
// middle, like a caption on a story. Left, Centre and Right (as the person sees themselves, like the main card's Place) and Top, Middle and Bottom pin it;
// a hand or a drag on the preview moves it freely. Same white card as the main one (card-draw.ts). Nothing is saved.

import type { Rect } from '../sheet/types.ts';
import { renderText, TEXT_SIZE } from './clip.ts';
import type { TextAlign, TextPicture } from './clip.ts';
import { clampCenter, mirroredBox, paintCard } from './card-draw.ts';
import type { Place } from './deck.ts';

export type VPlace = 'top' | 'middle' | 'bottom';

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

export interface TextCardInfo {
  visible: boolean;
  text: TextInfo;
  /** The side and the height it is pinned to; null once a hand or the mouse has moved it that way. */
  place: Place | null;
  vplace: VPlace | null;
  /** Where it is in the video frame (frame pixels), or null when it is not drawn. */
  card: Rect | null;
  frame: { w: number; h: number } | null;
}

type Pt = { x: number; y: number };

export class TextCard {
  visible = false;
  private value = '';
  private font = 'Arial';
  private size = TEXT_SIZE.initial;
  private align: TextAlign = 'centre';
  private pic: TextPicture | null = null;
  private laidOutFor = 16 / 9;
  private aspect = 16 / 9;
  private frameSize: { w: number; h: number } | null = null;
  private place: Place | null = 'centre';
  private vplace: VPlace | null = 'bottom';
  /** Its middle in gesture units (picture heights, x mirrored), for the parts not pinned. */
  private center: Pt | null = null;
  private shownCenter: Pt | null = null;
  private shownSize = 0;
  private handDriven = false;
  private alpha = 0;
  private last = 0;
  private resizeBase: number | null = null;
  private reduce: boolean;
  private onChange: () => void;
  lastCard: Rect | null = null;
  private disposed = false;

  constructor(onChange: () => void, reduceMotion: boolean) {
    this.onChange = onChange;
    this.reduce = reduceMotion;
  }

  setText(patch: { text?: string; font?: string; size?: number; align?: TextAlign }): void {
    if (this.disposed) return;
    if (patch.text !== undefined) this.value = patch.text;
    if (patch.font) this.font = patch.font;
    if (patch.align) this.align = patch.align;
    if (patch.size !== undefined && Number.isFinite(patch.size)) this.size = Math.round(Math.max(TEXT_SIZE.min, Math.min(TEXT_SIZE.max, patch.size)));
    this.layout();
    this.onChange();
  }

  private layout(): void {
    const next = renderText(this.value, this.font, this.size, this.aspect, this.align);
    const old = this.pic;
    this.pic = next;
    this.laidOutFor = this.aspect;
    old?.level.bitmap.close();
    if (!next) this.visible = false; // emptied while showing: nothing left to show
  }

  toggle(): void {
    if (this.visible) this.hide();
    else if (this.pic) {
      this.visible = true;
      this.onChange();
    }
  }

  hide(): void {
    this.visible = false;
    this.onChange();
  }

  /** Pinned to a side, keeping its height (Top, Middle, Bottom or where a hand left it). */
  setPlace(place: Place): void {
    this.place = place;
    this.handDriven = false;
    this.onChange();
  }

  setVPlace(vplace: VPlace): void {
    this.vplace = vplace;
    this.handDriven = false;
    this.onChange();
  }

  moveTo(center: Pt, notify = true): void {
    this.center = { ...center };
    this.place = null;
    this.vplace = null;
    this.handDriven = !notify;
    if (notify) this.onChange();
  }

  /** Moved by a share of the sent frame's width and height (as dragged on the preview, which is not mirrored). */
  dragBy(dxShare: number, dyShare: number): void {
    const c = this.center ?? this.shownCenter ?? { x: this.aspect / 2, y: 0.85 };
    this.moveTo({ x: c.x - dxShare * this.aspect, y: c.y + dyShare });
  }

  beginResize(): void {
    this.resizeBase = this.size;
  }

  /** The hands' resize: `scale` times the text's size when they took hold. */
  resizeFromGrab(scale: number): void {
    if (this.resizeBase === null) this.beginResize();
    const n = Math.round(Math.max(TEXT_SIZE.min, Math.min(TEXT_SIZE.max, this.resizeBase! * scale)));
    if (n !== this.size) this.setText({ size: n });
  }

  resizeShown(factor: number): void {
    this.setText({ size: this.size * factor });
  }

  /** The card for the hand gestures, with where it is drawn (gesture units) so the nearest card can be picked. */
  card(): { ready: boolean; visible: boolean; center: Pt; size: number; box?: Rect } {
    const box = this.lastCard && this.frameSize ? mirroredBox(this.lastCard, this.frameSize.h, this.aspect) : undefined;
    return { ready: !!this.pic, visible: this.visible, center: this.center ?? this.shownCenter ?? { x: this.aspect / 2, y: 0.85 }, size: this.size, box };
  }

  info(): TextCardInfo {
    return {
      visible: this.visible,
      text: {
        text: this.value,
        font: this.font,
        align: this.align,
        size: this.size,
        sizeUsed: this.pic?.sizeUsed ?? this.size,
        fit: this.pic?.fit ?? 'ok',
        ready: !!this.pic,
        picture: this.pic?.level.bitmap ?? null,
      },
      place: this.place,
      vplace: this.vplace,
      card: this.lastCard ? { ...this.lastCard } : null,
      frame: this.frameSize ? { ...this.frameSize } : null,
    };
  }

  drawing(): boolean {
    return this.visible || this.alpha > 0.001;
  }

  /** Lets go of its picture and words (the × on the panel). */
  dispose(): void {
    this.disposed = true;
    this.visible = false;
    this.alpha = 0;
    this.pic?.level.bitmap.close();
    this.pic = null;
    this.value = '';
    this.lastCard = null;
    this.onChange = () => {};
  }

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
    this.aspect = width / height;
    this.frameSize = { w: width, h: height };
    if (this.pic && Math.abs(this.laidOutFor - this.aspect) > 0.02) this.layout();
    const t = this.pic;
    if (!t) return false;
    const kc = this.reduce ? 1 : 1 - Math.exp(-dt / (this.handDriven ? 40 : 90));
    this.shownSize = this.shownSize ? this.shownSize + (t.heightShare - this.shownSize) * kc : t.heightShare;
    const margin = Math.round(height * 0.04);
    let H = height * this.shownSize;
    let W = H * (t.width / t.height);
    if (W > width - margin * 2) {
      W = width - margin * 2;
      H = W / (t.width / t.height);
    }
    const halfW = W / 2 / height;
    const halfH = H / 2 / height;
    const m = margin / height;
    const free = this.center ?? { x: this.aspect / 2, y: 0.5 };
    const x = this.place === null ? free.x : this.place === 'centre' ? this.aspect / 2 : this.place === 'left' ? m + halfW : this.aspect - m - halfW;
    const y = this.vplace === null ? free.y : this.vplace === 'middle' ? 0.5 : this.vplace === 'top' ? m + halfH : 1 - m - halfH;
    const target = clampCenter({ x, y }, halfW, halfH, m, this.aspect);
    this.center = target; // where it is going, so a later drag or grab starts from here
    const shown = this.shownCenter ?? target;
    this.shownCenter = clampCenter({ x: shown.x + (target.x - shown.x) * kc, y: shown.y + (target.y - shown.y) * kc }, halfW, halfH, m, this.aspect);
    const card = { x: (this.aspect - this.shownCenter.x) * height - W / 2, y: this.shownCenter.y * height - H / 2, w: W, h: H };
    this.lastCard = card;
    paintCard(ctx, [t.level], { x: 0, y: 0, w: t.width, h: t.height }, card, this.alpha, height);
    return true;
  }
}
