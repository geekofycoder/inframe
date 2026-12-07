// Reads an .xlsx file into slides: one per visible sheet, laid out in Excel's own pixels at 100% zoom, with each cell's text
// already formatted. Everything is done here, in the browser that dropped the file, and nothing is sent anywhere.
//
// An .xlsx file is a zip of XML parts. The ones read here: the workbook (which sheets, in what order, hidden or not), the
// shared strings, the styles, the theme colours, each worksheet (cells, sizes, merged ranges), the drawings on each sheet
// (charts, pictures, shapes), the charts, and the pictures. Formulas are not calculated: Excel saves the last result of every
// formula in the file, and that is what is shown.

import { cellColor, drawingColor, css, readTheme } from './color.ts';
import type { ThemeColors } from './color.ts';
import { builtinFormat, formatColorFor, formatValue } from './numfmt.ts';
import { readChart } from './chart.ts';
import type { CellLookup } from './chart.ts';
import type { Cell, CellStyle, Deck, Drawing, Font, Merge, Rect, Slide } from './types.ts';
import { lineOf, paintOf, styleColor, textBodyOf } from './drawingml.ts';
import { OfficeError, unzipOffice } from './zip.ts';
import { attr, child, children, descendants, parseXml, path, relId, unwrapAlternate } from './xml.ts';
import type { XNode } from './xml.ts';

/** The most a slide holds. A bigger sheet shows its top-left part and says so. */
export const LIMITS = { rows: 300, cols: 60, width: 6000, height: 9000, slides: 40 };

const EMU_PER_PX = 9525;
const PT_TO_PX = 96 / 72;

/** The same as OfficeError: kept under its old name for callers that only read workbooks. */
export const WorkbookError = OfficeError;

/** Opens an .xlsx. Throws OfficeError with a sentence a person can act on when it is not a readable workbook. */
export function readWorkbook(bytes: Uint8Array): Deck {
  return readWorkbookFiles(unzipOffice(bytes));
}

export function readWorkbookFiles(files: Record<string, Uint8Array>): Deck {
  if (!files['xl/workbook.xml']) throw new OfficeError('This file has no workbook in it. Is it an Excel .xlsx file (not .xlsb or .csv)?');
  return new Reader(files).read();
}

interface SheetEntry {
  name: string;
  state: string;
  path: string;
  kind: 'worksheet' | 'chartsheet';
}

interface RawCell {
  row: number;
  col: number;
  value: number | string | boolean | null;
  kind: Cell['kind'];
  xf: number;
}

interface RawSheet {
  entry: SheetEntry;
  xml: XNode;
  cells: Map<number, RawCell>; // key row * 16384 + col
}

const key = (r: number, c: number): number => r * 16384 + c;

/** "B12" to zero-based [row, col]. */
export function parseRef(ref: string): [number, number] | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(ref.trim());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]) - 1, col - 1];
}

/** "A1:C3" (or "A1") to an inclusive zero-based range. */
export function parseRange(ref: string): Merge | null {
  const [a, b] = ref.split(':');
  const p = parseRef(a);
  const q = b ? parseRef(b) : p;
  if (!p || !q) return null;
  return { r0: Math.min(p[0], q[0]), c0: Math.min(p[1], q[1]), r1: Math.max(p[0], q[0]), c1: Math.max(p[1], q[1]) };
}

/** Splits "'Sheet 1'!$A$1:$B$3" into the sheet name and the range. */
export function splitSheetRef(formula: string): { sheet?: string; range: string } {
  const f = formula.trim().replace(/^=/, '').replace(/^\(|\)$/g, '');
  const bang = f.lastIndexOf('!');
  if (bang < 0) return { range: f };
  let sheet = f.slice(0, bang);
  if (sheet.startsWith("'") && sheet.endsWith("'")) sheet = sheet.slice(1, -1).replace(/''/g, "'");
  return { sheet, range: f.slice(bang + 1) };
}

/** Excel column width (characters) to pixels, the way Excel itself rounds it. */
export function columnPixels(width: number, digit: number): number {
  return Math.trunc(((256 * width + Math.trunc(128 / digit)) / 256) * digit);
}

/** The widest digit, in pixels, of a font at a size: what Excel measures column widths in. Known fonts, else a fair guess. */
export function digitWidthOf(font: Font): number {
  const px = font.size * PT_TO_PX;
  const ratios: Record<string, number> = { calibri: 0.477, 'calibri light': 0.477, aptos: 0.505, 'aptos narrow': 0.477, arial: 0.556, 'segoe ui': 0.53, verdana: 0.636, tahoma: 0.546, 'times new roman': 0.5, cambria: 0.5 };
  const r = ratios[font.name.toLowerCase()] ?? 0.5;
  return Math.max(4, Math.round(px * r));
}

class Reader {
  private files: Record<string, Uint8Array>;
  private decoder = new TextDecoder('utf-8');
  private theme: ThemeColors = [];
  private strings: string[] = [];
  private numFmts = new Map<number, string>();
  private styles: CellStyle[] = [];
  private date1904 = false;
  private printAreas = new Map<number, string>();
  private raw = new Map<string, RawSheet>();

  constructor(files: Record<string, Uint8Array>) {
    this.files = files;
  }

  private xml(path: string): XNode | undefined {
    const b = this.files[path];
    if (!b) return undefined;
    try {
      return parseXml(this.decoder.decode(b));
    } catch {
      return undefined;
    }
  }

  /** The relationships of a part: id to the part path it points at (resolved against the part's folder). */
  private rels(partPath: string): Map<string, { target: string; type: string }> {
    const slash = partPath.lastIndexOf('/');
    const dir = partPath.slice(0, slash);
    const file = partPath.slice(slash + 1);
    const out = new Map<string, { target: string; type: string }>();
    const root = this.xml(`${dir}/_rels/${file}.rels`);
    for (const r of children(root, 'Relationship')) {
      if (attr(r, 'TargetMode') === 'External') continue;
      const t = attr(r, 'Target') ?? '';
      out.set(attr(r, 'Id') ?? '', { target: resolvePath(dir, t), type: (attr(r, 'Type') ?? '').split('/').pop() ?? '' });
    }
    return out;
  }

  read(): Deck {
    const wb = this.xml('xl/workbook.xml');
    if (!wb) throw new WorkbookError('The workbook part of this file could not be read.');
    const pr = child(wb, 'workbookPr');
    this.date1904 = attr(pr, 'date1904') === '1' || attr(pr, 'date1904') === 'true';
    const wbRels = this.rels('xl/workbook.xml');
    let themePath = 'xl/theme/theme1.xml';
    let stylesPath = 'xl/styles.xml';
    let stringsPath = 'xl/sharedStrings.xml';
    for (const r of wbRels.values()) {
      if (r.type === 'theme') themePath = r.target;
      if (r.type === 'styles') stylesPath = r.target;
      if (r.type === 'sharedStrings') stringsPath = r.target;
    }
    this.theme = readTheme(this.xml(themePath));
    this.readStyles(this.xml(stylesPath));
    this.readStrings(this.xml(stringsPath));

    for (const dn of children(child(wb, 'definedNames'), 'definedName')) {
      if (attr(dn, 'name') === '_xlnm.Print_Area' && attr(dn, 'localSheetId') !== undefined) this.printAreas.set(Number(attr(dn, 'localSheetId')), dn.text);
    }

    const entries: SheetEntry[] = [];
    for (const s of children(child(wb, 'sheets'), 'sheet')) {
      const rel = wbRels.get(relId(s) ?? '');
      if (!rel) continue;
      const kind = rel.type === 'chartsheet' ? 'chartsheet' : rel.type === 'worksheet' ? 'worksheet' : null;
      if (!kind) {
        entries.push({ name: attr(s, 'name') ?? 'Sheet', state: 'other', path: rel.target, kind: 'worksheet' });
        continue;
      }
      entries.push({ name: attr(s, 'name') ?? 'Sheet', state: attr(s, 'state') ?? 'visible', path: rel.target, kind });
    }

    // Every worksheet's values first, hidden ones included: charts often take their numbers from a hidden sheet.
    for (const e of entries) {
      if (e.kind !== 'worksheet' || e.state === 'other') continue;
      const xml = this.xml(e.path);
      if (xml) this.raw.set(e.name, { entry: e, xml, cells: this.readCells(xml) });
    }

    const deck: Deck = { slides: [], skipped: [] };
    entries.forEach((e, index) => {
      if (e.state === 'other') return deck.skipped.push({ name: e.name, why: 'a kind of sheet that cannot be shown (a macro or dialog sheet)' });
      if (e.state === 'hidden' || e.state === 'veryHidden') return deck.skipped.push({ name: e.name, why: 'hidden in Excel' });
      if (deck.slides.length >= LIMITS.slides) return deck.skipped.push({ name: e.name, why: `only the first ${LIMITS.slides} sheets are shown` });
      try {
        const slide = e.kind === 'chartsheet' ? this.chartsheet(e) : this.worksheet(e, index);
        if (slide) deck.slides.push(slide);
        else deck.skipped.push({ name: e.name, why: 'it could not be read' });
      } catch (error) {
        deck.skipped.push({ name: e.name, why: `it could not be read (${(error as Error).message})` });
      }
    });
    return deck;
  }

  // ------------------------------------------------------------------ styles and strings

  private readStrings(root: XNode | undefined): void {
    for (const si of children(root, 'si')) {
      const t = child(si, 't');
      if (t) {
        this.strings.push(t.text);
        continue;
      }
      // rich text: the runs joined; phonetic runs (rPh) are left out
      this.strings.push(children(si, 'r').map((r) => child(r, 't')?.text ?? '').join(''));
    }
  }

  private readStyles(root: XNode | undefined): void {
    for (const f of children(child(root, 'numFmts'), 'numFmt')) this.numFmts.set(Number(attr(f, 'numFmtId')), attr(f, 'formatCode') ?? 'General');
    const fonts = children(child(root, 'fonts'), 'font').map((f) => this.font(f));
    const fills = children(child(root, 'fills'), 'fill').map((f) => this.fill(f));
    const borders = children(child(root, 'borders'), 'border').map((b) => {
      const edge = (name: string): { style: string; color: string } | undefined => {
        const e = child(b, name);
        const style = attr(e, 'style');
        if (!e || !style || style === 'none') return undefined;
        return { style, color: cellColor(child(e, 'color'), this.theme) ?? '#000000' };
      };
      return { top: edge('top'), right: edge('right'), bottom: edge('bottom'), left: edge('left') };
    });
    const fallbackFont: Font = fonts[0] ?? { name: 'Calibri', size: 11, bold: false, italic: false, underline: false, strike: false, color: '#000000' };
    this.styles = children(child(root, 'cellXfs'), 'xf').map((xf) => {
      const al = child(xf, 'alignment');
      const id = Number(attr(xf, 'numFmtId') ?? 0);
      const rot = Number(attr(al, 'textRotation') ?? 0);
      return {
        font: fonts[Number(attr(xf, 'fontId') ?? 0)] ?? fallbackFont,
        fill: fills[Number(attr(xf, 'fillId') ?? 0)],
        border: borders[Number(attr(xf, 'borderId') ?? 0)] ?? {},
        h: (attr(al, 'horizontal') as CellStyle['h']) ?? 'general',
        v: (attr(al, 'vertical') as CellStyle['v']) ?? 'bottom',
        wrap: attr(al, 'wrapText') === '1' || attr(al, 'wrapText') === 'true',
        shrink: attr(al, 'shrinkToFit') === '1' || attr(al, 'shrinkToFit') === 'true',
        indent: Number(attr(al, 'indent') ?? 0),
        rotation: Number.isFinite(rot) ? rot : 0,
        numFmt: this.numFmts.get(id) ?? builtinFormat(id),
      };
    });
    if (this.styles.length === 0) {
      this.styles.push({ font: fallbackFont, border: {}, h: 'general', v: 'bottom', wrap: false, shrink: false, indent: 0, rotation: 0, numFmt: 'General' });
    }
  }

  private font(f: XNode): Font {
    const on = (name: string): boolean => {
      const n = child(f, name);
      if (!n) return false;
      const v = attr(n, 'val');
      return v === undefined || (v !== '0' && v !== 'false' && v !== 'none');
    };
    return {
      name: attr(child(f, 'name'), 'val') ?? attr(child(f, 'rFont'), 'val') ?? 'Calibri',
      size: Number(attr(child(f, 'sz'), 'val') ?? 11) || 11,
      bold: on('b'),
      italic: on('i'),
      underline: on('u'),
      strike: on('strike'),
      color: cellColor(child(f, 'color'), this.theme) ?? '#000000',
    };
  }

  private fill(f: XNode): string | undefined {
    const p = child(f, 'patternFill');
    if (p) {
      const type = attr(p, 'patternType') ?? (child(p, 'fgColor') ? 'solid' : 'none');
      if (type === 'none') return undefined;
      const fg = cellColor(child(p, 'fgColor'), this.theme) ?? '#000000';
      if (type === 'solid') return fg;
      const bg = cellColor(child(p, 'bgColor'), this.theme) ?? '#FFFFFF';
      const share: Record<string, number> = { gray125: 0.125, gray0625: 0.0625, lightGray: 0.25, mediumGray: 0.5, darkGray: 0.75 };
      return mix(bg, fg, share[type] ?? 0.5);
    }
    const g = child(f, 'gradientFill');
    if (g) {
      const stops = children(g, 'stop').map((s) => cellColor(child(s, 'color'), this.theme)).filter((c): c is string => !!c);
      if (stops.length) return stops.length === 1 ? stops[0] : mix(stops[0], stops[stops.length - 1], 0.5);
    }
    return undefined;
  }

  // ------------------------------------------------------------------ worksheets

  private readCells(xml: XNode): Map<number, RawCell> {
    const out = new Map<number, RawCell>();
    let rowIndex = -1;
    for (const row of children(child(xml, 'sheetData'), 'row')) {
      rowIndex = attr(row, 'r') ? Number(attr(row, 'r')) - 1 : rowIndex + 1;
      let colIndex = -1;
      for (const c of children(row, 'c')) {
        const ref = attr(c, 'r');
        const rc = ref ? parseRef(ref) : null;
        const r = rc ? rc[0] : rowIndex;
        colIndex = rc ? rc[1] : colIndex + 1;
        const t = attr(c, 't') ?? 'n';
        const v = child(c, 'v')?.text;
        let value: RawCell['value'] = null;
        let kind: Cell['kind'] = 'empty';
        if (t === 's' && v !== undefined) {
          value = this.strings[Number(v)] ?? '';
          kind = 'string';
        } else if (t === 'inlineStr') {
          const is = child(c, 'is');
          value = child(is, 't')?.text ?? children(is, 'r').map((x) => child(x, 't')?.text ?? '').join('');
          kind = 'string';
        } else if (t === 'str' && v !== undefined) {
          value = v;
          kind = 'string';
        } else if (t === 'b' && v !== undefined) {
          value = v === '1' || v === 'true';
          kind = 'boolean';
        } else if (t === 'e' && v !== undefined) {
          value = v;
          kind = 'error';
        } else if (t === 'd' && v !== undefined) {
          value = v; // an ISO date written as text; rare in files Excel writes
          kind = 'string';
        } else if (v !== undefined && v !== '') {
          const n = Number(v);
          value = Number.isFinite(n) ? n : v;
          kind = Number.isFinite(n) ? 'number' : 'string';
        }
        if (kind === 'string' && value === '') kind = 'empty';
        out.set(key(r, colIndex), { row: r, col: colIndex, value, kind, xf: Number(attr(c, 's') ?? 0) });
      }
    }
    return out;
  }

  private style(xf: number): CellStyle {
    return this.styles[xf] ?? this.styles[0];
  }

  private textOf(raw: RawCell): { text: string; color?: string } {
    if (raw.value === null || raw.kind === 'empty') return { text: '' };
    if (raw.kind === 'error') return { text: String(raw.value) };
    const st = this.style(raw.xf);
    const text = formatValue(st.numFmt, raw.value as number | string | boolean, this.date1904);
    const color = typeof raw.value === 'number' || typeof raw.value === 'string' ? formatColorFor(st.numFmt, raw.value) : undefined;
    return { text, color };
  }

  /** Values for the chart reader: a cell's number (or text) and its formatted text, from any sheet. */
  private lookup: CellLookup = (sheet, r, c) => {
    const s = this.raw.get(sheet);
    const raw = s?.cells.get(key(r, c));
    if (!raw || raw.value === null) return undefined;
    return { value: raw.value, text: this.textOf(raw).text };
  };

  private worksheet(e: SheetEntry, index: number): Slide | null {
    const sheet = this.raw.get(e.name);
    if (!sheet) return null;
    const xml = sheet.xml;
    const defaultFont = this.style(0).font;
    const digit = digitWidthOf(defaultFont);
    const missing = new Set<string>();

    const view = child(child(xml, 'sheetViews'), 'sheetView');
    const gridLines = attr(view, 'showGridLines') !== '0' && attr(view, 'showGridLines') !== 'false';

    // column widths and styles
    const fmt = child(xml, 'sheetFormatPr');
    const defaultColPx = attr(fmt, 'defaultColWidth') !== undefined
      ? columnPixels(Number(attr(fmt, 'defaultColWidth')), digit)
      : // Excel's default: baseColWidth digits plus 5 pixels of padding, rounded up to a multiple of 8 (8 digits of 7 px -> 64 px)
        Math.ceil((Number(attr(fmt, 'baseColWidth') ?? 8) * digit + 5) / 8) * 8;
    const defaultRowPt = Number(attr(fmt, 'defaultRowHeight') ?? 15) || 15;
    const rowsHiddenByDefault = attr(fmt, 'zeroHeight') === '1';
    const colWidth = new Map<number, number>();
    const colStyle = new Map<number, number>();
    for (const col of children(child(xml, 'cols'), 'col')) {
      const lo = Number(attr(col, 'min') ?? 1) - 1;
      const hi = Math.min(Number(attr(col, 'max') ?? lo + 1) - 1, LIMITS.cols + 200);
      const hidden = attr(col, 'hidden') === '1' || attr(col, 'hidden') === 'true';
      const w = attr(col, 'width') !== undefined ? columnPixels(Number(attr(col, 'width')), digit) : defaultColPx;
      for (let c = lo; c <= hi; c++) {
        colWidth.set(c, hidden ? 0 : w);
        if (attr(col, 'style') !== undefined) colStyle.set(c, Number(attr(col, 'style')));
      }
    }

    // row heights and styles
    const rowHeight = new Map<number, number>();
    const rowStyle = new Map<number, number>();
    let rowIndex = -1;
    for (const row of children(child(xml, 'sheetData'), 'row')) {
      rowIndex = attr(row, 'r') ? Number(attr(row, 'r')) - 1 : rowIndex + 1;
      const hidden = attr(row, 'hidden') === '1' || attr(row, 'hidden') === 'true';
      if (hidden) rowHeight.set(rowIndex, 0);
      else if (attr(row, 'ht') !== undefined) rowHeight.set(rowIndex, Number(attr(row, 'ht')) * PT_TO_PX);
      if (attr(row, 's') !== undefined && (attr(row, 'customFormat') === '1' || attr(row, 'customFormat') === 'true')) rowStyle.set(rowIndex, Number(attr(row, 's')));
    }
    // rows Excel would make taller to fit a big font, when the file does not say how tall they are
    for (const raw of sheet.cells.values()) {
      if (rowHeight.has(raw.row) || raw.kind === 'empty') continue;
      const pt = this.style(raw.xf).font.size;
      const need = Math.ceil(pt * 1.32 * 4) / 4;
      if (need > defaultRowPt) rowHeight.set(raw.row, Math.max(rowHeight.get(raw.row) ?? 0, need * PT_TO_PX));
    }
    const colPx = (c: number): number => colWidth.get(c) ?? defaultColPx;
    const rowPx = (r: number): number => rowHeight.get(r) ?? (rowsHiddenByDefault ? 0 : defaultRowPt * PT_TO_PX);

    const merges: Merge[] = [];
    for (const m of children(child(xml, 'mergeCells'), 'mergeCell')) {
      const r = parseRange(attr(m, 'ref') ?? '');
      if (r) merges.push(r);
    }

    // drawings (needs a way to turn cell anchors into pixels before the extent is known)
    const xCache: number[] = [0];
    const yCache: number[] = [0];
    const xAt = (c: number): number => {
      for (let i = xCache.length; i <= c; i++) xCache[i] = xCache[i - 1] + colPx(i - 1);
      return xCache[c];
    };
    const yAt = (r: number): number => {
      for (let i = yCache.length; i <= r; i++) yCache[i] = yCache[i - 1] + rowPx(i - 1);
      return yCache[r];
    };
    const sheetRels = this.rels(e.path);
    const drawings: Drawing[] = [];
    let maxDrawX = 0;
    let maxDrawY = 0;
    const drawingRef = child(xml, 'drawing');
    if (drawingRef) {
      const target = sheetRels.get(relId(drawingRef) ?? '')?.target;
      if (target) {
        for (const d of this.readDrawing(target, e.name, { xAt, yAt, colOf: (x) => colAtX(x, xAt), rowOf: (y) => rowAtY(y, yAt) }, missing)) {
          drawings.push(d);
          maxDrawX = Math.max(maxDrawX, d.rect.x + d.rect.w);
          maxDrawY = Math.max(maxDrawY, d.rect.y + d.rect.h);
        }
      }
    }
    if (child(xml, 'conditionalFormatting')) missing.add('conditional formatting (colour scales, data bars, icons, highlight rules)');
    if (descendants(child(xml, 'extLst'), 'sparklineGroup').length) missing.add('sparklines');
    if (descendants(child(xml, 'extLst'), 'slicerList').length) missing.add('slicers');
    if (child(xml, 'legacyDrawing')) missing.add('comments and form controls');

    // how much of the sheet is the slide: the print area if there is one, else everything with something in it, plus a margin
    let lastRow = -1;
    let lastCol = -1;
    const area = this.printAreas.get(index);
    const printRange = area ? parseRange(splitSheetRef(area.split(',')[0]).range) : null;
    if (printRange) {
      lastRow = printRange.r1;
      lastCol = printRange.c1;
    } else {
      for (const raw of sheet.cells.values()) {
        const st = this.style(raw.xf);
        const visible = raw.kind !== 'empty' || st.fill !== undefined || st.border.top || st.border.bottom || st.border.left || st.border.right;
        if (!visible) continue;
        lastRow = Math.max(lastRow, raw.row);
        lastCol = Math.max(lastCol, raw.col);
      }
      for (const m of merges) {
        lastRow = Math.max(lastRow, m.r1);
        lastCol = Math.max(lastCol, m.c1);
      }
      if (maxDrawX > 0) lastCol = Math.max(lastCol, colAtX(maxDrawX - 1, xAt));
      if (maxDrawY > 0) lastRow = Math.max(lastRow, rowAtY(maxDrawY - 1, yAt));
      if (lastRow < 0 || lastCol < 0) {
        lastRow = Math.max(lastRow, 9);
        lastCol = Math.max(lastCol, 5);
      }
      lastRow += 1; // a margin, as Excel shows a little beyond the last thing
      lastCol += 1;
    }
    let truncated = false;
    if (lastRow >= LIMITS.rows) {
      lastRow = LIMITS.rows - 1;
      truncated = true;
    }
    if (lastCol >= LIMITS.cols) {
      lastCol = LIMITS.cols - 1;
      truncated = true;
    }
    while (lastCol > 0 && xAt(lastCol + 1) > LIMITS.width) {
      lastCol--;
      truncated = true;
    }
    while (lastRow > 0 && yAt(lastRow + 1) > LIMITS.height) {
      lastRow--;
      truncated = true;
    }
    const colX = Array.from({ length: lastCol + 2 }, (_, i) => xAt(i));
    const rowY = Array.from({ length: lastRow + 2 }, (_, i) => yAt(i));

    // the cells to paint, and the fill of every position (a cell's own, else its row's, else its column's)
    const backgrounds: (string | undefined)[][] = [];
    for (let r = 0; r <= lastRow; r++) {
      const line: (string | undefined)[] = [];
      const rs = rowStyle.get(r);
      for (let c = 0; c <= lastCol; c++) {
        const raw = sheet.cells.get(key(r, c));
        const xf = raw ? raw.xf : rs !== undefined ? rs : colStyle.get(c);
        line.push(xf !== undefined ? this.style(xf).fill : undefined);
      }
      backgrounds.push(line);
    }
    const cells: Cell[] = [];
    for (const raw of sheet.cells.values()) {
      if (raw.row > lastRow || raw.col > lastCol) continue;
      const style = this.style(raw.xf);
      const { text, color } = this.textOf(raw);
      if (!text && !style.border.top && !style.border.bottom && !style.border.left && !style.border.right) continue;
      cells.push({ row: raw.row, col: raw.col, text, kind: raw.kind, color, style });
    }
    // a merged range shows the fill of its top-left cell all over
    for (const m of merges) {
      const fill = backgrounds[m.r0]?.[m.c0];
      for (let r = m.r0; r <= Math.min(m.r1, lastRow); r++) for (let c = m.c0; c <= Math.min(m.c1, lastCol); c++) backgrounds[r][c] = fill;
    }
    // tables (Insert > Table) take their look from a table style, not from the cells
    this.applyTables(e, sheetRels, xml, backgrounds, cells, missing);

    const width = colX[colX.length - 1];
    const height = rowY[rowY.length - 1];
    const kept = drawings.filter((d) => d.rect.x < width && d.rect.y < height);
    if (kept.length < drawings.length) truncated = true;
    return { name: e.name, kind: 'worksheet', width, height, gridLines, colX, rowY, backgrounds, cells, merges, drawings: kept, missing: [...missing], truncated, defaultFont, digitWidth: digit };
  }

  private applyTables(e: SheetEntry, rels: Map<string, { target: string; type: string }>, xml: XNode, backgrounds: (string | undefined)[][], cells: Cell[], missing: Set<string>): void {
    const parts = children(child(xml, 'tableParts'), 'tablePart');
    if (!parts.length) return;
    const byPos = new Map<number, Cell>();
    for (const c of cells) byPos.set(key(c.row, c.col), c);
    for (const part of parts) {
      const t = this.xml(rels.get(relId(part) ?? '')?.target ?? '');
      if (!t) continue;
      const range = parseRange(attr(t, 'ref') ?? '');
      if (!range) continue;
      const info = child(t, 'tableStyleInfo');
      const styleName = attr(info, 'name') ?? 'TableStyleMedium2';
      const stripes = attr(info, 'showRowStripes') !== '0';
      const headerRows = Number(attr(t, 'headerRowCount') ?? 1);
      const totalRows = Number(attr(t, 'totalsRowCount') ?? 0);
      const m = /^TableStyle(Light|Medium|Dark)(\d+)$/.exec(styleName);
      if (!m) {
        missing.add(`the "${styleName}" table style`);
        continue;
      }
      const n = Number(m[2]);
      // Excel's built-in styles go round the theme: the first of every seven is dark grey, then accent 1 to 6.
      const accent = (n - 1) % 7 === 0 ? this.theme[0] === '#000000' ? '#404040' : this.theme[0] : this.theme[4 + ((n - 1) % 7) - 1];
      const light = mix('#FFFFFF', accent, 0.2);
      const header = m[1] === 'Light' ? undefined : m[1] === 'Dark' ? mix('#000000', accent, 0.75) : accent;
      for (let r = range.r0; r <= range.r1 && r < backgrounds.length; r++) {
        const isHeader = r < range.r0 + headerRows;
        const isTotal = r > range.r1 - totalRows;
        const bodyIndex = r - range.r0 - headerRows;
        for (let c = range.c0; c <= range.c1 && c < backgrounds[r].length; c++) {
          if (backgrounds[r][c] !== undefined) continue; // a fill set on the cell wins
          if (isHeader) backgrounds[r][c] = header;
          else if (!isTotal && stripes && bodyIndex % 2 === 0) backgrounds[r][c] = light;
          const cell = byPos.get(key(r, c));
          if (cell && isHeader) {
            cell.style = { ...cell.style, font: { ...cell.style.font, bold: true, color: header ? '#FFFFFF' : cell.style.font.color } };
            if (!header) cell.style = { ...cell.style, border: { ...cell.style.border, bottom: { style: 'thin', color: accent } } };
          }
          if (cell && isTotal) cell.style = { ...cell.style, font: { ...cell.style.font, bold: true }, border: { ...cell.style.border, top: { style: 'double', color: accent } } };
        }
      }
    }
  }

  private chartsheet(e: SheetEntry): Slide | null {
    const xml = this.xml(e.path);
    const drawingRef = child(xml, 'drawing');
    if (!xml || !drawingRef) return null;
    const target = this.rels(e.path).get(relId(drawingRef) ?? '')?.target;
    if (!target) return null;
    const missing = new Set<string>();
    const W = 960;
    const H = 640;
    const found = this.readDrawing(target, e.name, { xAt: () => 0, yAt: () => 0, colOf: () => 0, rowOf: () => 0 }, missing).filter((d) => d.kind === 'chart');
    if (!found.length) return null;
    const chart = { ...found[0], rect: { x: 0, y: 0, w: W, h: H }, focus: { x: 0, y: 0, w: W, h: H } };
    const defaultFont = this.style(0).font;
    return { name: e.name, kind: 'chartsheet', width: W, height: H, gridLines: false, colX: [0, W], rowY: [0, H], backgrounds: [[undefined]], cells: [], merges: [], drawings: [chart], missing: [...missing], truncated: false, defaultFont, digitWidth: digitWidthOf(defaultFont) };
  }

  // ------------------------------------------------------------------ drawings: charts, pictures, shapes

  private readDrawing(target: string, sheetName: string, grid: { xAt(c: number): number; yAt(r: number): number; colOf(x: number): number; rowOf(y: number): number }, missing: Set<string>): Drawing[] {
    const root = this.xml(target);
    if (!root) return [];
    const rels = this.rels(target);
    const out: Drawing[] = [];
    let charts = 0;
    const counts = new Map<string, number>();
    const miss = (what: string): void => {
      counts.set(what, (counts.get(what) ?? 0) + 1);
    };
    const drawable = (n: XNode): boolean => n.local === 'twoCellAnchor' || n.local === 'oneCellAnchor' || n.local === 'absoluteAnchor' || n.local === 'graphicFrame' || n.local === 'pic' || n.local === 'sp';

    const anchorRect = (a: XNode): Rect | null => {
      const pos = (n: XNode | undefined): [number, number] | null => {
        if (!n) return null;
        const col = Number(child(n, 'col')?.text ?? 0);
        const row = Number(child(n, 'row')?.text ?? 0);
        return [grid.xAt(col) + Number(child(n, 'colOff')?.text ?? 0) / EMU_PER_PX, grid.yAt(row) + Number(child(n, 'rowOff')?.text ?? 0) / EMU_PER_PX];
      };
      if (a.local === 'twoCellAnchor') {
        const p = pos(child(a, 'from'));
        const q = pos(child(a, 'to'));
        if (!p || !q) return null;
        return { x: p[0], y: p[1], w: Math.max(1, q[0] - p[0]), h: Math.max(1, q[1] - p[1]) };
      }
      const ext = child(a, 'ext');
      const w = Number(attr(ext, 'cx') ?? 0) / EMU_PER_PX;
      const h = Number(attr(ext, 'cy') ?? 0) / EMU_PER_PX;
      if (a.local === 'oneCellAnchor') {
        const p = pos(child(a, 'from'));
        return p ? { x: p[0], y: p[1], w, h } : null;
      }
      const at = child(a, 'pos');
      return { x: Number(attr(at, 'x') ?? 0) / EMU_PER_PX, y: Number(attr(at, 'y') ?? 0) / EMU_PER_PX, w: w || 960, h: h || 640 };
    };

    /** The chart's name for the panel, and the area to zoom to: the chart, with the heading just above it when there is one. */
    const labelFor = (rect: Rect, title: string | undefined, n: number): { label: string; focus: Rect } => {
      // the words just above the chart, as dashboards usually put a heading there
      const sheet = this.raw.get(sheetName);
      if (sheet) {
        const c0 = grid.colOf(rect.x + 1);
        const c1 = grid.colOf(rect.x + rect.w - 1);
        const r0 = grid.rowOf(rect.y + 1);
        for (let r = r0; r >= Math.max(0, r0 - 2); r--) {
          for (let c = c0; c <= c1; c++) {
            const raw = sheet.cells.get(key(r, c));
            if (raw && raw.kind === 'string' && String(raw.value).trim()) {
              const top = Math.min(rect.y, grid.yAt(r));
              return { label: title || String(raw.value).trim(), focus: { x: rect.x, y: top, w: rect.w, h: rect.y + rect.h - top } };
            }
          }
        }
      }
      return { label: title || `Chart ${n}`, focus: rect };
    };

    const visit = (node: XNode, rect: Rect): void => {
      if (node.local === 'AlternateContent') {
        for (const n of unwrapAlternate(node, drawable)) visit(n, rect);
        return;
      }
      if (node.local === 'graphicFrame') {
        const data = path(node, 'graphic', 'graphicData');
        const uri = attr(data, 'uri') ?? '';
        const ref = data?.children[0];
        if (uri.endsWith('/chart') && ref) {
          const chartPath = rels.get(relId(ref) ?? '')?.target;
          const xml = chartPath ? this.xml(chartPath) : undefined;
          if (!xml) return miss('chart that could not be read');
          const chart = readChart(xml, this.theme, this.lookup, this.date1904);
          charts++;
          const name = attr(path(node, 'nvGraphicFramePr', 'cNvPr'), 'name') ?? `Chart ${charts}`;
          out.push({ kind: 'chart', rect, chart, name, ...labelFor(rect, chart.title?.text, charts) });
          for (const u of chart.unsupported) missing.add(`${u} charts`);
        } else if (uri.includes('chartex')) {
          miss('chart of a newer type (waterfall, funnel, treemap, map...)');
        } else if (uri.includes('slicer') || uri.includes('timeslicer')) {
          miss('slicer');
        } else {
          miss('embedded object');
        }
        return;
      }
      if (node.local === 'pic') {
        const blip = descendants(node, 'blip')[0];
        const media = rels.get(relId(blip, 'embed') ?? '')?.target;
        const bytes = media ? this.files[media] : undefined;
        const type = media ? imageType(media) : null;
        if (!bytes || !type) return miss('picture in a format a browser cannot show (EMF or WMF)');
        out.push({ kind: 'picture', rect, image: { bytes, type }, name: attr(path(node, 'nvPicPr', 'cNvPr'), 'name') ?? 'Picture', turn: { rotation: 0, flipH: false, flipV: false } });
        return;
      }
      if (node.local === 'sp') {
        const shape = this.shape(node, rect, sheetName);
        if (shape) out.push(shape);
        return;
      }
      if (node.local === 'grpSp') {
        // a group: its children are placed in the group's own coordinates, scaled into the group's rectangle
        const x = path(node, 'grpSpPr', 'xfrm');
        const off = child(x, 'chOff');
        const ext = child(x, 'chExt');
        const cx = Number(attr(off, 'x') ?? 0);
        const cy = Number(attr(off, 'y') ?? 0);
        const cw = Number(attr(ext, 'cx') ?? 0) || 1;
        const ch = Number(attr(ext, 'cy') ?? 0) || 1;
        for (const k of node.children) {
          if (k.local === 'grpSpPr' || k.local === 'nvGrpSpPr') continue;
          const kx = descendants(k, 'xfrm')[0];
          const ko = child(kx, 'off');
          const ke = child(kx, 'ext');
          const sub = ko && ke
            ? { x: rect.x + ((Number(attr(ko, 'x')) - cx) / cw) * rect.w, y: rect.y + ((Number(attr(ko, 'y')) - cy) / ch) * rect.h, w: (Number(attr(ke, 'cx')) / cw) * rect.w, h: (Number(attr(ke, 'cy')) / ch) * rect.h }
            : rect;
          visit(k, sub);
        }
        return;
      }
      if (node.local === 'cxnSp') return miss('line or arrow');
      if (node.local === 'contentPart') return miss('ink drawing');
    };

    for (const top of root.children) {
      for (const a of unwrapAlternate(top, drawable)) {
        if (a.local !== 'twoCellAnchor' && a.local !== 'oneCellAnchor' && a.local !== 'absoluteAnchor') continue;
        const rect = anchorRect(a);
        if (!rect) continue;
        for (const k of a.children) {
          if (k.local === 'from' || k.local === 'to' || k.local === 'ext' || k.local === 'pos' || k.local === 'clientData') continue;
          visit(k, rect);
        }
      }
    }
    for (const [what, n] of counts) missing.add(n === 1 ? `1 ${what}` : `${n} ${plural(what)}`);
    return out;
  }

  private shape(node: XNode, rect: Rect, sheetName: string): Drawing | null {
    const spPr = child(node, 'spPr');
    const style = child(node, 'style');
    const geometry = attr(child(spPr, 'prstGeom'), 'prst') ?? 'rect';
    const p = paintOf(spPr, this.theme);
    const paint = p.set ? { color: p.color, gradient: p.gradient } : { color: styleColor(style, 'fillRef', this.theme) };
    let line = lineOf(child(spPr, 'ln'), this.theme, styleColor(style, 'lnRef', this.theme));
    if (line === undefined) {
      const c = styleColor(style, 'lnRef', this.theme);
      line = c ? { color: c, width: 1, dash: null } : null;
    }
    const body = child(node, 'txBody');
    const fonts = { major: 'Calibri Light', minor: 'Calibri' };
    const text = textBodyOf(body, [], () => [], this.theme, fonts, { size: 11, color: styleColor(style, 'fontRef', this.theme) ?? '#000000', font: 'Calibri' });
    const link = attr(node, 'textlink');
    if (text && link) {
      // the shape shows a cell's value ("=$B$6" in Excel's formula bar), in the look of its first run
      const { sheet, range } = splitSheetRef(link);
      const rc = parseRef(range.split(':')[0]);
      const v = rc ? this.lookup(sheet ?? sheetName, rc[0], rc[1]) : undefined;
      const first = text.paragraphs[0];
      const look = first?.runs[0] ?? { text: '', size: first?.emptySize ?? 11, bold: false, italic: false, underline: false, strike: false, color: '#000000', font: 'Calibri' };
      text.paragraphs = [{ ...(first ?? { align: 'l', marL: 0, indent: 0, spaceBefore: 0, spaceAfter: 0, lineSpacing: 1, emptySize: 11 }), runs: [{ ...look, text: v?.text ?? '' }] }];
    }
    // Excel's "centre the text block": paragraphs not set to an alignment are centred
    if (text && attr(child(body, 'bodyPr'), 'anchorCtr') === '1') {
      const ps = children(body, 'p');
      text.paragraphs.forEach((para, i) => {
        if (attr(child(ps[i], 'pPr'), 'algn') === undefined) para.align = 'ctr';
      });
    }
    const name = attr(path(node, 'nvSpPr', 'cNvPr'), 'name') ?? 'Shape';
    return { kind: 'shape', rect, name, geometry, adj: [], paint, line: line ?? undefined, text, turn: { rotation: 0, flipH: false, flipV: false } };
  }
}

function colAtX(x: number, xAt: (c: number) => number): number {
  let c = 0;
  while (c < 16383 && xAt(c + 1) <= x) c++;
  return c;
}

function rowAtY(y: number, yAt: (r: number) => number): number {
  let r = 0;
  while (r < 1048575 && yAt(r + 1) <= y) r++;
  return r;
}

function resolvePath(dir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = dir.split('/').filter(Boolean);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg) parts.push(seg);
  }
  return parts.join('/');
}

function imageType(path: string): string | null {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' } as Record<string, string>)[ext] ?? null;
}

function plural(what: string): string {
  if (what.startsWith('picture in')) return what.replace('picture in', 'pictures in');
  if (what.startsWith('chart of')) return what.replace('chart of', 'charts of');
  if (what.startsWith('chart that')) return what.replace('chart that', 'charts that');
  if (what.startsWith('line or arrow')) return 'lines or arrows';
  return what + 's';
}

/** A blend of two hex colours: `share` of b over a. */
export function mix(a: string, b: string, share: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return '#' + pa.map((x, i) => Math.round(x + (pb[i] - x) * share).toString(16).padStart(2, '0')).join('').toUpperCase();
}
