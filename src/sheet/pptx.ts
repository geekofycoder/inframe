// Reads a PowerPoint file (.pptx) into slides: one per slide that is not hidden, in the presentation's order, laid out in
// pixels (96 per inch). Everything is done in the browser that opened the file; nothing is sent anywhere.
//
// A .pptx is a zip of XML parts. A slide names its layout, and the layout its master. Shapes on a slide that are placeholders
// (a title, a body, a picture slot) often carry no position or text style of their own: they take them from the layout's
// matching placeholder, and that from the master's. Decorations on the master and the layout (a logo, a coloured band) are drawn
// under every slide that uses them, unless the slide or layout turns that off. Text styles also come from the master's title and
// body styles and the presentation's default. Native charts carry the numbers they show, so they are drawn without Excel.
//
// Not drawn (and listed for the panel): SmartArt, video and audio (their poster picture is drawn), embedded objects other than
// their picture, ink, 3D models. Animations and transitions are not played: everything on a slide is shown at once.

import { css, drawingColor, readTheme } from './color.ts';
import type { ThemeColors } from './color.ts';
import { readChart } from './chart.ts';
import { emuToPx, lineOf, paintOf, styleColor, textBodyOf, typeface, xfrmOf } from './drawingml.ts';
import type { ThemeFonts } from './drawingml.ts';
import type { Deck, Drawing, LineStyle, Paint, Rect, Slide, TableCell, TableRow, TextBody, Turn } from './types.ts';
import { attr, child, children, descendants, path, relId, unwrapAlternate } from './xml.ts';
import type { XNode } from './xml.ts';
import { OfficeError, Package, imageType, unzipOffice } from './zip.ts';

/** The most slides a file can show. */
export const PPTX_LIMITS = { slides: 200 };

const NO_TURN: Turn = { rotation: 0, flipH: false, flipV: false };

/** Opens a .pptx. Throws OfficeError with a sentence a person can act on when it cannot be read. */
export function readPresentation(bytes: Uint8Array): Deck {
  return readPresentationFiles(unzipOffice(bytes));
}

export function readPresentationFiles(files: Record<string, Uint8Array>): Deck {
  if (!files['ppt/presentation.xml']) throw new OfficeError('This file has no presentation in it. Is it a PowerPoint .pptx file?');
  return new PptxReader(new Package(files)).read();
}

interface Placeholder {
  type: string;
  idx: string | undefined;
  node: XNode;
}

/** A master or a layout, read once. */
interface Template {
  path: string;
  xml: XNode;
  rels: Map<string, { target: string; type: string }>;
  placeholders: Placeholder[];
}

interface Master extends Template {
  theme: ThemeColors;
  fonts: ThemeFonts;
  titleStyle?: XNode;
  bodyStyle?: XNode;
  otherStyle?: XNode;
}

/** Everything a shape on a slide is read against. */
interface Context {
  slidePath: string;
  rels: Map<string, { target: string; type: string }>;
  theme: ThemeColors;
  fonts: ThemeFonts;
  master: Master;
  layout: Template | null;
  /** The tree the shapes are in: the slide, the layout or the master (placeholders on the last two are not drawn). */
  from: 'slide' | 'layout' | 'master';
  missing: Map<string, number>;
  textColor: string;
}

/** Placeholder types that take the master's title style. */
const TITLES = new Set(['title', 'ctrTitle']);
/** Placeholder types that take the master's body style. */
const BODIES = new Set(['body', 'subTitle', 'obj', 'chart', 'tbl', 'clipArt', 'dgm', 'media', 'pic']);

class PptxReader {
  private pkg: Package;
  private masters = new Map<string, Master>();
  private layouts = new Map<string, Template>();
  private defaultText: XNode | undefined;

  constructor(pkg: Package) {
    this.pkg = pkg;
  }

  read(): Deck {
    const pres = this.pkg.xml('ppt/presentation.xml');
    if (!pres) throw new OfficeError('The presentation part of this file could not be read.');
    const size = child(pres, 'sldSz');
    const W = emuToPx(attr(size, 'cx'), 960);
    const H = emuToPx(attr(size, 'cy'), 540);
    this.defaultText = child(pres, 'defaultTextStyle');
    const rels = this.pkg.rels('ppt/presentation.xml');
    const deck: Deck = { slides: [], skipped: [] };
    const ids = children(child(pres, 'sldIdLst'), 'sldId');
    ids.forEach((s, n) => {
      const target = rels.get(relId(s) ?? '')?.target;
      const label = `Slide ${n + 1}`;
      if (!target) return deck.skipped.push({ name: label, why: 'it could not be found in the file' });
      const xml = this.pkg.xml(target);
      if (!xml) return deck.skipped.push({ name: label, why: 'it could not be read' });
      if (attr(xml, 'show') === '0') return deck.skipped.push({ name: label, why: 'hidden in PowerPoint' });
      if (deck.slides.length >= PPTX_LIMITS.slides) return deck.skipped.push({ name: label, why: `only the first ${PPTX_LIMITS.slides} slides are shown` });
      try {
        deck.slides.push(this.slide(target, xml, n + 1, W, H));
      } catch (error) {
        deck.skipped.push({ name: label, why: `it could not be read (${(error as Error).message})` });
      }
    });
    return deck;
  }

  // ------------------------------------------------------------------ masters and layouts

  private placeholdersOf(xml: XNode): Placeholder[] {
    const out: Placeholder[] = [];
    for (const sp of descendants(path(xml, 'cSld', 'spTree'), 'sp').concat(descendants(path(xml, 'cSld', 'spTree'), 'pic'))) {
      const ph = phOf(sp);
      if (ph) out.push({ type: attr(ph, 'type') ?? 'obj', idx: attr(ph, 'idx'), node: sp });
    }
    return out;
  }

  private master(p: string): Master | null {
    const known = this.masters.get(p);
    if (known) return known;
    const xml = this.pkg.xml(p);
    if (!xml) return null;
    const rels = this.pkg.rels(p);
    let themeXml: XNode | undefined;
    for (const r of rels.values()) if (r.type === 'theme') themeXml = this.pkg.xml(r.target);
    const colors = readTheme(themeXml) as ThemeColors;
    const map: Record<string, string> = {};
    const cm = child(xml, 'clrMap');
    for (const k in cm?.attrs ?? {}) map[k] = cm!.attrs[k];
    colors.clrMap = map;
    const fs = themeXml ? descendants(themeXml, 'fontScheme')[0] : undefined;
    const fonts: ThemeFonts = {
      major: attr(path(fs, 'majorFont', 'latin'), 'typeface') || 'Calibri Light',
      minor: attr(path(fs, 'minorFont', 'latin'), 'typeface') || 'Calibri',
    };
    const tx = child(xml, 'txStyles');
    const m: Master = { path: p, xml, rels, placeholders: this.placeholdersOf(xml), theme: colors, fonts, titleStyle: child(tx, 'titleStyle'), bodyStyle: child(tx, 'bodyStyle'), otherStyle: child(tx, 'otherStyle') };
    this.masters.set(p, m);
    return m;
  }

  private layout(p: string): Template | null {
    const known = this.layouts.get(p);
    if (known) return known;
    const xml = this.pkg.xml(p);
    if (!xml) return null;
    const t: Template = { path: p, xml, rels: this.pkg.rels(p), placeholders: this.placeholdersOf(xml) };
    this.layouts.set(p, t);
    return t;
  }

  // ------------------------------------------------------------------ one slide

  private slide(p: string, xml: XNode, number: number, W: number, H: number): Slide {
    const rels = this.pkg.rels(p);
    let layoutPath: string | undefined;
    for (const r of rels.values()) if (r.type === 'slideLayout') layoutPath = r.target;
    const layout = layoutPath ? this.layout(layoutPath) : null;
    let masterPath: string | undefined;
    for (const r of (layout?.rels ?? new Map()).values()) if (r.type === 'slideMaster') masterPath = r.target;
    const master = masterPath ? this.master(masterPath) : null;
    if (!master) throw new Error('its master slide is missing');

    // the colour map: the master's, unless the layout or the slide overrides it
    const theme = master.theme.slice() as ThemeColors;
    theme.clrMap = { ...master.theme.clrMap };
    for (const x of [layout?.xml, xml]) {
      const o = path(x, 'clrMapOvr', 'overrideClrMapping');
      if (o) for (const k in o.attrs) theme.clrMap[k] = o.attrs[k];
    }
    const textColor = schemeCss(theme, 'tx1') ?? '#000000';
    const missing = new Map<string, number>();
    const base: Omit<Context, 'from' | 'rels' | 'slidePath'> = { theme, fonts: master.fonts, master, layout, missing, textColor };

    const drawings: Drawing[] = [];
    const showMaster = attr(xml, 'showMasterSp') !== '0' && attr(layout?.xml, 'showMasterSp') !== '0';
    const showLayout = attr(xml, 'showMasterSp') !== '0';
    if (showMaster) this.tree(path(master.xml, 'cSld', 'spTree'), { ...base, from: 'master', rels: master.rels, slidePath: master.path }, drawings);
    if (layout && showLayout) this.tree(path(layout.xml, 'cSld', 'spTree'), { ...base, from: 'layout', rels: layout.rels, slidePath: layout.path }, drawings);
    this.tree(path(xml, 'cSld', 'spTree'), { ...base, from: 'slide', rels, slidePath: p }, drawings);

    if (child(xml, 'timing') && descendants(child(xml, 'timing'), 'par').length) missing.set('animations (everything is shown at once)', 1);

    // its name: the title's words, else its number
    let name = `Slide ${number}`;
    for (const sp of descendants(path(xml, 'cSld', 'spTree'), 'sp')) {
      const t = attr(phOf(sp), 'type');
      if (t && TITLES.has(t)) {
        const words = descendants(child(sp, 'txBody'), 't').map((n) => n.text).join(' ').replace(/\s+/g, ' ').trim();
        if (words) name = words.length > 48 ? words.slice(0, 47) + '…' : words;
        break;
      }
    }

    return {
      name,
      kind: 'slide',
      background: this.background([xml, layout?.xml, master.xml], [rels, layout?.rels, master.rels], theme),
      width: W,
      height: H,
      gridLines: false,
      colX: [0, W],
      rowY: [0, H],
      backgrounds: [[undefined]],
      cells: [],
      merges: [],
      drawings,
      missing: [...missing].map(([what, n]) => (n > 1 ? `${n} ${what}` : what)),
      truncated: false,
      defaultFont: { name: master.fonts.minor, size: 18, bold: false, italic: false, underline: false, strike: false, color: textColor },
      digitWidth: 9,
    };
  }

  private background(xmls: (XNode | undefined)[], rels: (Map<string, { target: string; type: string }> | undefined)[], theme: ThemeColors): Slide['background'] {
    for (let i = 0; i < xmls.length; i++) {
      const bg = path(xmls[i], 'cSld', 'bg');
      if (!bg) continue;
      const pr = child(bg, 'bgPr');
      if (pr) {
        const paint = paintOf(pr, theme);
        const blip = path(pr, 'blipFill', 'blip');
        const media = blip ? rels[i]?.get(relId(blip, 'embed') ?? '')?.target : undefined;
        const type = media ? imageType(media) : null;
        return { color: paint.color, gradient: paint.gradient, image: media && type && this.pkg.files[media] ? { bytes: this.pkg.files[media], type } : undefined };
      }
      const ref = child(bg, 'bgRef');
      if (ref) return { color: css(drawingColor(ref.children[0], theme)) };
    }
    return { color: schemeCss(theme, 'bg1') ?? '#FFFFFF' };
  }

  // ------------------------------------------------------------------ the shapes

  /** Reads a shape tree (or a group's children) into drawings. `map` places a child of a group in the slide's pixels. */
  private tree(node: XNode | undefined, ctx: Context, out: Drawing[], map?: (r: Rect) => Rect): void {
    if (!node) return;
    const drawable = (n: XNode): boolean => ['sp', 'pic', 'graphicFrame', 'grpSp', 'cxnSp'].includes(n.local);
    for (const top of node.children) {
      for (const n of unwrapAlternate(top, drawable)) {
        try {
          this.shape(n, ctx, out, map);
        } catch (error) {
          console.warn('A shape could not be read.', error);
        }
      }
    }
  }

  private shape(n: XNode, ctx: Context, out: Drawing[], map?: (r: Rect) => Rect): void {
    const nv = n.children.find((c) => c.local.startsWith('nv'));
    if (attr(child(nv, 'cNvPr'), 'hidden') === '1') return;
    const name = attr(child(nv, 'cNvPr'), 'name') ?? n.local;
    const ph = phOf(n);
    // placeholders on a master or layout are templates for slides, not drawn themselves
    if (ph && ctx.from !== 'slide') return;
    const place = (r: Rect): Rect => (map ? map(r) : r);

    if (n.local === 'grpSp') {
      const x = path(n, 'grpSpPr', 'xfrm');
      const g = xfrmOf(x);
      const chOff = child(x, 'chOff');
      const chExt = child(x, 'chExt');
      if (!g) return this.tree(n, ctx, out, map);
      const cx = emuToPx(attr(chOff, 'x'));
      const cy = emuToPx(attr(chOff, 'y'));
      const cw = emuToPx(attr(chExt, 'cx')) || g.rect.w || 1;
      const ch = emuToPx(attr(chExt, 'cy')) || g.rect.h || 1;
      const outer = place(g.rect);
      const sub = (r: Rect): Rect => ({ x: outer.x + ((r.x - cx) / cw) * outer.w, y: outer.y + ((r.y - cy) / ch) * outer.h, w: (r.w / cw) * outer.w, h: (r.h / ch) * outer.h });
      const inner = n.children.filter((c) => c.local !== 'nvGrpSpPr' && c.local !== 'grpSpPr');
      this.tree({ ...n, children: inner }, ctx, out, sub);
      return;
    }

    if (n.local === 'graphicFrame') {
      const g = xfrmOf(child(n, 'xfrm')) ?? this.inherited(ph, ctx, (sp) => xfrmOf(path(sp, 'spPr', 'xfrm')));
      if (!g) return;
      const rect = place(g.rect);
      const data = path(n, 'graphic', 'graphicData');
      const uri = attr(data, 'uri') ?? '';
      if (uri.endsWith('/chart')) {
        const ref = data?.children[0];
        const target = ctx.rels.get(relId(ref) ?? '')?.target;
        const xml = target ? this.pkg.xml(target) : undefined;
        if (!xml) return miss(ctx, 'chart that could not be read');
        const chart = readChart(xml, ctx.theme, () => undefined, false, { textSize: 18 });
        for (const u of chart.unsupported) miss(ctx, `${u} chart`);
        out.push({ kind: 'chart', rect, chart, name, label: chart.title?.text || name, focus: rect });
      } else if (uri.endsWith('/table')) {
        const tbl = child(data, 'tbl');
        if (tbl) out.push(this.table(tbl, rect, name, ctx));
      } else if (uri.includes('diagram')) {
        miss(ctx, 'SmartArt graphic');
      } else if (uri.endsWith('/ole')) {
        const pic = descendants(data, 'pic')[0];
        if (pic) this.picture(pic, rect, NO_TURN, name, ctx, out);
        else miss(ctx, 'embedded object');
      } else {
        miss(ctx, 'embedded object');
      }
      return;
    }

    if (n.local === 'pic') {
      const own = xfrmOf(path(n, 'spPr', 'xfrm'));
      const g = own ?? this.inherited(ph, ctx, (sp) => xfrmOf(path(sp, 'spPr', 'xfrm')));
      if (!g) return;
      if (descendants(child(n, 'nvPicPr'), 'videoFile').length || descendants(child(n, 'nvPicPr'), 'audioFile').length) miss(ctx, 'video or sound (its picture is shown)');
      this.picture(n, place(g.rect), g.turn, name, ctx, out);
      return;
    }

    if (n.local === 'sp' || n.local === 'cxnSp') {
      const spPr = child(n, 'spPr');
      const g = xfrmOf(path(spPr, 'xfrm')) ?? this.inherited(ph, ctx, (sp) => xfrmOf(path(sp, 'spPr', 'xfrm')));
      if (!g) return;
      const layoutPh = ph ? this.layoutPh(ph, ctx) : undefined;
      const masterPh = ph ? this.masterPh(ph, ctx) : undefined;
      const style = child(n, 'style');
      // fill and outline: the shape's own, else its placeholder's, else its style's
      const chainSpPr = [spPr, child(layoutPh, 'spPr'), child(masterPh, 'spPr')];
      let paint: Paint = {};
      let paintSet = false;
      for (const s of chainSpPr) {
        const p = paintOf(s, ctx.theme);
        if (p.set) {
          paint = { color: p.color, gradient: p.gradient };
          paintSet = true;
          break;
        }
      }
      if (!paintSet) paint = { color: styleColor(style, 'fillRef', ctx.theme) };
      let line: LineStyle | null | undefined;
      for (const s of chainSpPr) {
        line = lineOf(child(s, 'ln'), ctx.theme, styleColor(style, 'lnRef', ctx.theme));
        if (line !== undefined) break;
      }
      if (line === undefined) {
        const c = styleColor(style, 'lnRef', ctx.theme);
        line = c ? { color: c, width: Math.max(1, emuToPx(9525 * Math.max(1, Number(attr(child(style, 'lnRef'), 'idx') ?? 1)))), dash: null } : null;
      }
      const geom = attr(child(spPr, 'prstGeom'), 'prst') ?? (child(spPr, 'custGeom') ? 'rect' : n.local === 'cxnSp' ? 'line' : 'rect');
      const adj = children(child(child(spPr, 'prstGeom'), 'avLst'), 'gd').map((gd) => Number((attr(gd, 'fmla') ?? '').replace(/^val\s+/, '')) || 0);
      let text: TextBody | undefined;
      const tx = child(n, 'txBody');
      if (tx) {
        const type = ph ? (attr(ph, 'type') ?? 'obj') : '';
        const styleOf = TITLES.has(type) ? ctx.master.titleStyle : BODIES.has(type) || (ph && !type) ? ctx.master.bodyStyle : ctx.master.otherStyle;
        const lvlName = (l: number): string => `lvl${l + 1}pPr`;
        text = textBodyOf(
          tx,
          [path(layoutPh, 'txBody', 'bodyPr'), path(masterPh, 'txBody', 'bodyPr')],
          (l) => [child(path(layoutPh, 'txBody', 'lstStyle'), lvlName(l)), child(path(masterPh, 'txBody', 'lstStyle'), lvlName(l)), child(styleOf, lvlName(l)), child(this.defaultText, lvlName(l))],
          ctx.theme,
          ctx.fonts,
          { size: 18, color: styleColor(style, 'fontRef', ctx.theme) ?? ctx.textColor, font: TITLES.has(type) ? ctx.fonts.major : ctx.fonts.minor },
        );
        if (text && text.paragraphs.every((p) => p.runs.every((r) => !r.text))) text = undefined;
      }
      // an empty placeholder shows nothing on a slide (its prompt text is only for editing)
      if (ph && !text && !paint.color && !paint.gradient && !line) return;
      out.push({ kind: 'shape', rect: place(g.rect), name, geometry: geom, adj, paint, line: line ?? undefined, text, turn: g.turn });
      return;
    }
    if (n.local === 'contentPart') miss(ctx, 'ink drawing');
  }

  private picture(n: XNode, rect: Rect, turn: Turn, name: string, ctx: Context, out: Drawing[]): void {
    const blip = descendants(child(n, 'blipFill'), 'blip')[0];
    const media = ctx.rels.get(relId(blip, 'embed') ?? '')?.target;
    const bytes = media ? this.pkg.files[media] : undefined;
    const type = media ? imageType(media) : null;
    if (!bytes || !type) return miss(ctx, 'picture in a format a browser cannot show (EMF, WMF or SVG only)');
    const src = path(n, 'blipFill', 'srcRect');
    const share = (k: string): number => Number(attr(src, k) ?? 0) / 100000;
    const crop: [number, number, number, number] | undefined = src ? [share('l'), share('t'), share('r'), share('b')] : undefined;
    out.push({ kind: 'picture', rect, image: { bytes, type }, name, crop, turn });
  }

  // ------------------------------------------------------------------ placeholders

  private layoutPh(ph: XNode, ctx: Context): XNode | undefined {
    return matchPlaceholder(ph, ctx.layout?.placeholders ?? [])?.node;
  }

  private masterPh(ph: XNode, ctx: Context): XNode | undefined {
    const type = attr(ph, 'type') ?? 'obj';
    const want = TITLES.has(type) ? 'title' : ['dt', 'ftr', 'sldNum', 'hdr'].includes(type) ? type : 'body';
    return ctx.master.placeholders.find((p) => p.type === want)?.node;
  }

  /** A placeholder's value from its layout's placeholder, else its master's. */
  private inherited<T>(ph: XNode | undefined, ctx: Context, get: (sp: XNode) => T | null): T | null {
    if (!ph) return null;
    const l = this.layoutPh(ph, ctx);
    const fromLayout = l ? get(l) : null;
    if (fromLayout) return fromLayout;
    const m = this.masterPh(ph, ctx);
    return m ? get(m) : null;
  }

  // ------------------------------------------------------------------ tables

  private table(tbl: XNode, rect: Rect, name: string, ctx: Context): Drawing {
    const pr = child(tbl, 'tblPr');
    const firstRow = attr(pr, 'firstRow') === '1';
    const bandRow = attr(pr, 'bandRow') === '1';
    const cols = children(child(tbl, 'tblGrid'), 'gridCol').map((c) => emuToPx(attr(c, 'w')));
    // the usual built-in style ("Medium Style 2 - Accent 1"): accent header, light bands, white rules
    const accent = schemeCss(ctx.theme, 'accent1') ?? '#4472C4';
    const light = schemeCss(ctx.theme, 'lt1') ?? '#FFFFFF';
    const tint = (share: number): string => mixHex('#FFFFFF', accent, share);
    const styled = !!child(pr, 'tableStyleId') || firstRow || bandRow;
    const rule: LineStyle = { color: light, width: 1.33, dash: null };
    const rows: TableRow[] = [];
    children(tbl, 'tr').forEach((tr, ri) => {
      const cells: TableCell[] = [];
      const header = firstRow && ri === 0;
      const bodyIndex = firstRow ? ri - 1 : ri;
      for (const tc of children(tr, 'tc')) {
        const tcPr = child(tc, 'tcPr');
        const own = paintOf(tcPr, ctx.theme);
        let fill = own.set ? own.color : undefined;
        if (!own.set && styled) fill = header ? accent : bandRow && bodyIndex % 2 === 0 ? tint(0.4) : tint(0.2);
        const border = (k: string): LineStyle | undefined => {
          const l = lineOf(child(tcPr, k), ctx.theme);
          if (l === null) return undefined;
          return l ?? (styled ? rule : undefined);
        };
        const ins = (k: string, d: number): number => emuToPx(attr(tcPr, k) ?? d);
        // a table's text takes its colour and weight from the table style, not from the master's text styles
        const text =
          textBodyOf(child(tc, 'txBody'), [], () => [], ctx.theme, ctx.fonts, {
            size: 18,
            color: header && styled ? light : ctx.textColor,
            font: ctx.fonts.minor,
          }) ?? { paragraphs: [], anchor: 't', inset: [0, 0, 0, 0], wrap: true, fontScale: 1, spacingReduction: 0 };
        if (header && styled) for (const p of text.paragraphs) for (const r of p.runs) r.bold = r.bold || true;
        const anchor = attr(tcPr, 'anchor');
        text.anchor = anchor === 'ctr' ? 'ctr' : anchor === 'b' ? 'b' : 't';
        text.inset = [ins('marL', 91440), ins('marT', 45720), ins('marR', 91440), ins('marB', 45720)];
        cells.push({
          text,
          fill,
          borders: { l: border('lnL'), r: border('lnR'), t: border('lnT'), b: border('lnB') },
          span: Number(attr(tc, 'gridSpan') ?? 1),
          rowSpan: Number(attr(tc, 'rowSpan') ?? 1),
          hidden: attr(tc, 'hMerge') === '1' || attr(tc, 'vMerge') === '1',
        });
      }
      rows.push({ height: emuToPx(attr(tr, 'h')), cells });
    });
    // rows grow to fit their text in PowerPoint; the frame's height is the best guide to the total
    const total = rows.reduce((s, r) => s + r.height, 0);
    if (total > 0 && rect.h > total + 1) for (const r of rows) r.height *= rect.h / total;
    return { kind: 'table', rect, name, cols, rows };
  }
}

// ------------------------------------------------------------------ helpers

function phOf(n: XNode | undefined): XNode | undefined {
  const nv = n?.children.find((c) => c.local.startsWith('nv'));
  return path(nv, 'nvPr', 'ph');
}

/** The layout or master placeholder a slide's placeholder takes after: same index, else same type (titles with titles). */
function matchPlaceholder(ph: XNode, list: Placeholder[]): Placeholder | undefined {
  const idx = attr(ph, 'idx');
  const type = attr(ph, 'type') ?? 'obj';
  if (idx !== undefined) {
    const byIdx = list.find((p) => p.idx === idx);
    if (byIdx) return byIdx;
  }
  const byType = list.find((p) => p.type === type);
  if (byType) return byType;
  if (TITLES.has(type)) return list.find((p) => TITLES.has(p.type));
  if (type === 'obj' || type === 'body') return list.find((p) => p.type === 'body' || p.type === 'obj');
  return undefined;
}

function schemeCss(theme: ThemeColors, name: string): string | undefined {
  return css(drawingColor({ name: 'a:schemeClr', local: 'schemeClr', attrs: { val: name }, children: [], text: '' }, theme));
}

function miss(ctx: Context, what: string): void {
  ctx.missing.set(what, (ctx.missing.get(what) ?? 0) + 1);
}

function mixHex(a: string, b: string, share: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return '#' + pa.map((x, i) => Math.round(x + (pb[i] - x) * share).toString(16).padStart(2, '0')).join('').toUpperCase();
}
