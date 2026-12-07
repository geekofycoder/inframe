// DrawingML, the drawing language Excel and PowerPoint share: fills, outlines, positions and text in shapes. Both the Excel
// reader (read.ts, for shapes on a sheet) and the PowerPoint reader (pptx.ts) use these. Distances come out in pixels at 96 per
// inch (an EMU is 1/914400 inch, so 9525 EMU make a pixel); text sizes in points.
//
// Text properties are inherited: a run's size, say, comes from the run itself, else from its paragraph's level in the shape's
// own list style, else from the layout's and the master's placeholder, else from the master's text styles, else from the
// presentation's default. The caller passes that chain of paragraph-property nodes, most specific first; here the first one
// that says something wins.

import { css, drawingColor } from './color.ts';
import type { ThemeColors } from './color.ts';
import type { LineStyle, Paint, Paragraph, Rect, TextBody, TextRun, Turn } from './types.ts';
import { attr, child, children } from './xml.ts';
import type { XNode } from './xml.ts';

export const EMU_PER_PX = 9525;

export function emuToPx(v: string | number | undefined, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n / EMU_PER_PX : fallback;
}

export interface ThemeFonts {
  major: string;
  minor: string;
}

/** The colour of a fill-like element (solidFill, buClr, a gradient stop): its first child is the colour. */
export function colorOf(node: XNode | undefined, theme: ThemeColors): string | undefined {
  return node ? css(drawingColor(node.children[0], theme)) : undefined;
}

/** A shape's fill from its spPr. `set` says whether spPr said anything about the fill (else a style may give one). */
export function paintOf(spPr: XNode | undefined, theme: ThemeColors): Paint & { set: boolean } {
  if (!spPr) return { set: false };
  if (child(spPr, 'noFill')) return { set: true };
  const solid = child(spPr, 'solidFill');
  if (solid) return { set: true, color: colorOf(solid, theme) };
  const grad = child(spPr, 'gradFill');
  if (grad) {
    const stops = children(child(grad, 'gsLst'), 'gs')
      .map((gs) => ({ pos: Number(attr(gs, 'pos') ?? 0) / 100000, color: colorOf(gs, theme) ?? '#FFFFFF' }))
      .sort((a, b) => a.pos - b.pos);
    const ang = Number(attr(child(grad, 'lin'), 'ang') ?? 5400000) / 60000;
    return stops.length ? { set: true, gradient: { angle: ang, stops } } : { set: true };
  }
  if (child(spPr, 'blipFill') || child(spPr, 'pattFill') || child(spPr, 'grpFill')) {
    // a picture or pattern fill: shown as the pattern's foreground or nothing
    const fg = child(child(spPr, 'pattFill'), 'fgClr');
    return { set: true, color: fg ? colorOf(fg, theme) : undefined };
  }
  return { set: false };
}

const DASHES: Record<string, number[]> = {
  dash: [4, 3], sysDash: [3, 1], dot: [1, 2], sysDot: [1, 1], lgDash: [8, 3], dashDot: [4, 3, 1, 3], lgDashDot: [8, 3, 1, 3],
  lgDashDotDot: [8, 3, 1, 3, 1, 3], sysDashDot: [3, 1, 1, 1], sysDashDotDot: [3, 1, 1, 1, 1, 1],
};

/**
 * A shape's outline from an `ln` element: a LineStyle, null when it says "no line", undefined when it says nothing
 * (then a style may give one).
 */
export function lineOf(ln: XNode | undefined, theme: ThemeColors, fallbackColor?: string): LineStyle | null | undefined {
  if (!ln) return undefined;
  if (child(ln, 'noFill')) return null;
  const solid = child(ln, 'solidFill');
  const grad = child(ln, 'gradFill');
  const color = solid ? colorOf(solid, theme) : grad ? colorOf(children(child(grad, 'gsLst'), 'gs')[0], theme) : fallbackColor;
  if (!color && !attr(ln, 'w')) return undefined;
  const dash = attr(child(ln, 'prstDash'), 'val');
  const end = (name: string): string | undefined => {
    const t = attr(child(ln, name), 'type');
    return t && t !== 'none' ? t : undefined;
  };
  return {
    color: color ?? '#000000',
    width: Math.max(0.5, emuToPx(attr(ln, 'w'), 1)),
    dash: dash && dash !== 'solid' ? (DASHES[dash] ?? [4, 3]) : null,
    head: end('headEnd'),
    tail: end('tailEnd'),
  };
}

/** Where a shape is (an `a:xfrm` or `p:xfrm`), in pixels, with its rotation and mirroring. */
export function xfrmOf(xfrm: XNode | undefined): { rect: Rect; turn: Turn } | null {
  const off = child(xfrm, 'off');
  const ext = child(xfrm, 'ext');
  if (!xfrm || !off || !ext) return null;
  return {
    rect: { x: emuToPx(attr(off, 'x')), y: emuToPx(attr(off, 'y')), w: emuToPx(attr(ext, 'cx')), h: emuToPx(attr(ext, 'cy')) },
    turn: { rotation: Number(attr(xfrm, 'rot') ?? 0) / 60000, flipH: attr(xfrm, 'flipH') === '1', flipV: attr(xfrm, 'flipV') === '1' },
  };
}

/** A colour from a shape's `style` (fillRef, lnRef, fontRef), when its index says one is used. */
export function styleColor(style: XNode | undefined, which: 'fillRef' | 'lnRef' | 'fontRef', theme: ThemeColors): string | undefined {
  const ref = child(style, which);
  if (!ref) return undefined;
  if (which !== 'fontRef' && Number(attr(ref, 'idx') ?? 0) === 0) return undefined;
  return css(drawingColor(ref.children[0], theme));
}

/** A typeface, with the theme's "+mj-lt" (headings) and "+mn-lt" (body) resolved. */
export function typeface(name: string | undefined, fonts: ThemeFonts): string | undefined {
  if (!name) return undefined;
  if (name.startsWith('+mj')) return fonts.major;
  if (name.startsWith('+mn')) return fonts.minor;
  return name;
}

export interface TextDefaults {
  size: number;
  color: string;
  font: string;
}

/**
 * Reads a txBody. `bodyPrs` are the body properties from most to least specific (the shape's own, then its layout's and
 * master's placeholder); `levels(lvl)` are the paragraph-property nodes for a level (0 to 8) from most to least specific,
 * not counting the paragraph's own.
 */
export function textBodyOf(txBody: XNode | undefined, bodyPrs: (XNode | undefined)[], levels: (lvl: number) => (XNode | undefined)[], theme: ThemeColors, fonts: ThemeFonts, defaults: TextDefaults): TextBody | undefined {
  if (!txBody) return undefined;
  const bps = [child(txBody, 'bodyPr'), ...bodyPrs].filter((n): n is XNode => !!n);
  const battr = (name: string): string | undefined => {
    for (const b of bps) {
      const v = attr(b, name);
      if (v !== undefined) return v;
    }
    return undefined;
  };
  const own = child(txBody, 'bodyPr');
  const fit = child(own, 'normAutofit');
  const anchor = battr('anchor');
  const ins = (name: string, d: number): number => emuToPx(battr(name), d / EMU_PER_PX);
  const body: TextBody = {
    paragraphs: [],
    anchor: anchor === 'ctr' ? 'ctr' : anchor === 'b' ? 'b' : 't',
    inset: [ins('lIns', 91440), ins('tIns', 45720), ins('rIns', 91440), ins('bIns', 45720)],
    wrap: battr('wrap') !== 'none',
    fontScale: fit ? Number(attr(fit, 'fontScale') ?? 100000) / 100000 : 1,
    spacingReduction: fit ? Number(attr(fit, 'lnSpcReduction') ?? 0) / 100000 : 0,
  };
  const ownLst = child(txBody, 'lstStyle');
  const counters: number[] = [];
  let lastNumberType: string[] = [];
  for (const p of children(txBody, 'p')) {
    const pPr = child(p, 'pPr');
    const lvl = Math.max(0, Math.min(8, Number(attr(pPr, 'lvl') ?? 0)));
    const lvlName = `lvl${lvl + 1}pPr`;
    const chain = [pPr, child(ownLst, lvlName), ...levels(lvl)].filter((n): n is XNode => !!n);
    const pget = (name: string): string | undefined => {
      for (const n of chain) {
        const v = attr(n, name);
        if (v !== undefined) return v;
      }
      return undefined;
    };
    const pchild = (name: string): XNode | undefined => {
      for (const n of chain) {
        const c = child(n, name);
        if (c) return c;
      }
      return undefined;
    };
    const defs = chain.map((n) => child(n, 'defRPr')).filter((n): n is XNode => !!n);
    const run = (rPr: XNode | undefined, text: string): TextRun => {
      const rs = [rPr, ...defs].filter((n): n is XNode => !!n);
      const rget = (name: string): string | undefined => {
        for (const n of rs) {
          const v = attr(n, name);
          if (v !== undefined) return v;
        }
        return undefined;
      };
      let color: string | undefined;
      let font: string | undefined;
      for (const n of rs) {
        if (color === undefined) {
          const f = child(n, 'solidFill');
          if (f) color = colorOf(f, theme);
        }
        if (font === undefined) font = typeface(attr(child(n, 'latin'), 'typeface'), fonts);
      }
      const cap = rget('cap');
      return {
        text,
        size: Number(rget('sz') ?? defaults.size * 100) / 100,
        bold: rget('b') === '1' || rget('b') === 'true',
        italic: rget('i') === '1' || rget('i') === 'true',
        underline: !!rget('u') && rget('u') !== 'none',
        strike: !!rget('strike') && rget('strike') !== 'noStrike',
        color: color ?? defaults.color,
        font: font ?? defaults.font,
        caps: cap === 'all' ? 'all' : cap === 'small' ? 'small' : undefined,
      };
    };
    const runs: TextRun[] = [];
    for (const k of p.children) {
      if (k.local === 'r' || k.local === 'fld') runs.push(run(child(k, 'rPr'), child(k, 't')?.text ?? ''));
      else if (k.local === 'br') runs.push(run(child(k, 'rPr'), '\n'));
    }
    const endRun = run(child(p, 'endParaRPr'), '');
    // bullets: the most specific of buNone, buChar and buAutoNum wins
    let bullet: Paragraph['bullet'];
    let numberType = '';
    for (const n of chain) {
      if (child(n, 'buNone')) break;
      const ch = child(n, 'buChar');
      if (ch) {
        bullet = { char: attr(ch, 'char') ?? '•', sizePct: 1 };
        break;
      }
      const num = child(n, 'buAutoNum');
      if (num) {
        numberType = attr(num, 'type') ?? 'arabicPeriod';
        const start = Number(attr(num, 'startAt') ?? 1);
        if (lastNumberType[lvl] !== numberType) counters[lvl] = start - 1;
        counters[lvl] = (counters[lvl] ?? start - 1) + 1;
        bullet = { char: autoNumber(numberType, counters[lvl]), sizePct: 1 };
        break;
      }
    }
    for (let l = lvl + 1; l < 9; l++) lastNumberType[l] = ''; // deeper lists restart under a new parent
    lastNumberType = lastNumberType.slice();
    lastNumberType[lvl] = numberType;
    if (bullet && runs.every((r) => !r.text.trim())) bullet = undefined; // an empty line shows no bullet
    if (bullet) {
      const clr = pchild('buClr');
      const sz = pchild('buSzPct');
      const bf = pchild('buFont');
      bullet.color = clr ? colorOf(clr, theme) : undefined;
      bullet.sizePct = sz ? Number(attr(sz, 'val') ?? 100000) / 100000 : 1;
      const face = attr(bf, 'typeface');
      bullet.font = face && !/wingdings|symbol/i.test(face) ? typeface(face, fonts) : undefined;
      if (face && /wingdings/i.test(face)) bullet.char = wingding(bullet.char);
    }
    const spacing = (name: string): number => {
      const n = pchild(name);
      const pts = child(n, 'spcPts');
      if (pts) return Number(attr(pts, 'val') ?? 0) / 100;
      const pct = child(n, 'spcPct');
      if (pct) return (Number(attr(pct, 'val') ?? 0) / 100000) * (runs[0]?.size ?? endRun.size);
      return 0;
    };
    const ln = pchild('lnSpc');
    const algn = pget('algn');
    body.paragraphs.push({
      runs,
      align: algn === 'ctr' ? 'ctr' : algn === 'r' ? 'r' : algn === 'just' || algn === 'dist' ? 'just' : 'l',
      marL: emuToPx(pget('marL')),
      indent: emuToPx(pget('indent')),
      bullet,
      spaceBefore: spacing('spcBef'),
      spaceAfter: spacing('spcAft'),
      lineSpacing: child(ln, 'spcPct') ? Number(attr(child(ln, 'spcPct'), 'val') ?? 100000) / 100000 : 1,
      lineSpacingPt: child(ln, 'spcPts') ? Number(attr(child(ln, 'spcPts'), 'val') ?? 0) / 100 : undefined,
      emptySize: endRun.size,
    });
  }
  while (body.paragraphs.length > 1 && body.paragraphs[body.paragraphs.length - 1].runs.every((r) => !r.text)) body.paragraphs.pop();
  return body;
}

function autoNumber(type: string, n: number): string {
  const alpha = (k: number): string => {
    let s = '';
    while (k > 0) {
      k--;
      s = String.fromCharCode(97 + (k % 26)) + s;
      k = Math.floor(k / 26);
    }
    return s;
  };
  const roman = (k: number): string => {
    const t: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
    let s = '';
    for (const [v, r] of t) while (k >= v) {
      s += r;
      k -= v;
    }
    return s;
  };
  const body = /^alpha/.test(type) ? alpha(n) : /^roman/.test(type) ? roman(n) : String(n);
  const cased = /Uc/.test(type) ? body.toUpperCase() : body;
  if (/ParenBoth$/.test(type)) return `(${cased})`;
  if (/ParenR$/.test(type)) return `${cased})`;
  if (/Plain$/.test(type)) return cased;
  return `${cased}.`;
}

/** Wingdings bullets have their own code points; the common ones, as ordinary characters. */
function wingding(ch: string): string {
  const map: Record<string, string> = { '§': '■', 'Ø': '➢', 'ü': '✔', 'q': '❑', 'v': '❖', 'n': '■', 'l': '●', 'Ÿ': '•', 'à': '➔' };
  return map[ch] ?? '•';
}
