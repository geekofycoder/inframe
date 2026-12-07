// Reads one Excel chart (xl/charts/chartN.xml) into a ChartModel. Excel saves the numbers a chart shows inside the chart itself
// (numCache and strCache), so a chart can be drawn without calculating anything. When a file has no saved numbers (some tools
// do not write them), they are taken from the cells the chart points at.

import { drawingColor, css, shadeHex } from './color.ts';
import type { ThemeColors } from './color.ts';
import { formatValue } from './numfmt.ts';
import type { Axis, ChartModel, Plot, Series } from './types.ts';
import { attr, child, children, descendants, flag, val } from './xml.ts';
import type { XNode } from './xml.ts';

/** A cell's value and its text as shown, from any sheet; undefined when empty. Rows and columns are zero-based. */
export type CellLookup = (sheet: string, row: number, col: number) => { value: number | string | boolean; text: string } | undefined;

const PLOTS: Record<string, Plot['type']> = {
  barChart: 'bar', bar3DChart: 'bar', lineChart: 'line', line3DChart: 'line', areaChart: 'area', area3DChart: 'area',
  pieChart: 'pie', pie3DChart: 'pie', ofPieChart: 'pie', doughnutChart: 'doughnut',
};
const UNSUPPORTED: Record<string, string> = { scatterChart: 'scatter', bubbleChart: 'bubble', radarChart: 'radar', stockChart: 'stock', surfaceChart: 'surface', surface3DChart: 'surface' };

/** Text settings from a txPr or rich block: size in points, colour, bold. */
function textProps(node: XNode | undefined, theme: ThemeColors): { size?: number; color?: string; bold?: boolean } {
  const rPr = descendants(node, 'defRPr')[0] ?? descendants(node, 'rPr')[0];
  if (!rPr) return {};
  const sz = attr(rPr, 'sz');
  const fill = child(rPr, 'solidFill');
  return {
    size: sz ? Number(sz) / 100 : undefined,
    color: fill ? css(drawingColor(fill.children[0], theme)) : undefined,
    bold: attr(rPr, 'b') === undefined ? undefined : attr(rPr, 'b') === '1',
  };
}

/** Fill, line and "none" settings from an spPr block. */
function shapeProps(spPr: XNode | undefined, theme: ThemeColors): { fill?: string; noFill: boolean; line?: string; lineNone: boolean; lineWidth?: number; dash: boolean } {
  const solid = child(spPr, 'solidFill');
  const grad = child(spPr, 'gradFill');
  const ln = child(spPr, 'ln');
  const lnSolid = child(ln, 'solidFill');
  const gradFirst = grad ? descendants(grad, 'gs')[0]?.children[0] : undefined;
  const dash = val(ln, 'prstDash');
  return {
    fill: solid ? css(drawingColor(solid.children[0], theme)) : gradFirst ? css(drawingColor(gradFirst, theme)) : undefined,
    noFill: !!child(spPr, 'noFill'),
    line: lnSolid ? css(drawingColor(lnSolid.children[0], theme)) : undefined,
    lineNone: !!child(ln, 'noFill'),
    lineWidth: attr(ln, 'w') ? Number(attr(ln, 'w')) / 12700 : undefined,
    dash: !!dash && dash !== 'solid',
  };
}

function richText(rich: XNode | undefined): string {
  if (!rich) return '';
  return children(rich, 'p')
    .map((p) => p.children.filter((r) => r.local === 'r' || r.local === 'fld').map((r) => child(r, 't')?.text ?? '').join(''))
    .join('\n')
    .trim();
}

/** Points from a numCache/strCache/numLit/strLit: an array indexed by point, with gaps as null. */
function cachePoints(cache: XNode | undefined): (string | null)[] {
  if (!cache) return [];
  const count = Number(val(cache, 'ptCount') ?? 0);
  const out: (string | null)[] = Array.from({ length: count }, () => null);
  for (const pt of children(cache, 'pt')) {
    const i = Number(attr(pt, 'idx') ?? 0);
    if (i >= 0 && i < 100000) out[i] = child(pt, 'v')?.text ?? null;
  }
  return out;
}

/** The cells of a reference like "Sheet1!$B$2:$B$10", in order, through the lookup. */
function refCells(formula: string | undefined, lookup: CellLookup): ({ value: number | string | boolean; text: string } | undefined)[] | null {
  if (!formula) return null;
  const f = formula.trim().replace(/^\(|\)$/g, '');
  const bang = f.lastIndexOf('!');
  if (bang < 0) return null;
  let sheet = f.slice(0, bang);
  if (sheet.startsWith("'") && sheet.endsWith("'")) sheet = sheet.slice(1, -1).replace(/''/g, "'");
  const range = f.slice(bang + 1).split(',')[0];
  const [a, b] = range.split(':');
  const p = cellRef(a);
  const q = b ? cellRef(b) : p;
  if (!p || !q) return null;
  const out: ({ value: number | string | boolean; text: string } | undefined)[] = [];
  for (let r = Math.min(p[0], q[0]); r <= Math.max(p[0], q[0]); r++) for (let c = Math.min(p[1], q[1]); c <= Math.max(p[1], q[1]); c++) out.push(lookup(sheet, r, c));
  return out.length > 5000 ? out.slice(0, 5000) : out;
}

function cellRef(ref: string | undefined): [number, number] | null {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec((ref ?? '').trim());
  if (!m) return null;
  let col = 0;
  for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]) - 1, col - 1];
}

/**
 * `options.textSize` is the size of text the file does not size itself: 10 pt in Excel, 18 pt in PowerPoint (a PowerPoint
 * chart with no text settings takes the presentation's default size).
 */
export function readChart(root: XNode, theme: ThemeColors, lookup: CellLookup, date1904: boolean, options: { textSize?: number } = {}): ChartModel {
  const chart = child(root, 'chart');
  const plotArea = child(chart, 'plotArea');
  const base = textProps(child(root, 'txPr'), theme);
  const textSize = base.size ?? options.textSize ?? 10;
  const smallSize = base.size ?? options.textSize ?? 9;
  const titleSize = options.textSize && !base.size ? options.textSize * 1.2 : 14;
  const textColor = base.color ?? '#595959';
  const area = shapeProps(child(root, 'spPr'), theme);

  // axes first: the series need to know their category axis's number format
  const axes: Axis[] = [];
  for (const ax of plotArea?.children ?? []) {
    if (ax.local !== 'catAx' && ax.local !== 'valAx' && ax.local !== 'dateAx' && ax.local !== 'serAx') continue;
    const scaling = child(ax, 'scaling');
    const numFmt = child(ax, 'numFmt');
    const grid = child(ax, 'majorGridlines');
    const gridProps = shapeProps(child(grid, 'spPr'), theme);
    const lineProps = shapeProps(child(ax, 'spPr'), theme);
    const tp = textProps(child(ax, 'txPr'), theme);
    const num = (v: string | undefined): number | undefined => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
    axes.push({
      id: val(ax, 'axId') ?? '',
      kind: ax.local === 'valAx' ? 'val' : ax.local === 'dateAx' ? 'date' : 'cat',
      pos: (val(ax, 'axPos') as Axis['pos']) ?? (ax.local === 'valAx' ? 'l' : 'b'),
      deleted: flag(ax, 'delete') || val(ax, 'tickLblPos') === 'none',
      reversed: val(scaling, 'orientation') === 'maxMin',
      min: num(val(scaling, 'min')),
      max: num(val(scaling, 'max')),
      majorUnit: num(val(ax, 'majorUnit')),
      format: numFmt && attr(numFmt, 'sourceLinked') !== '1' ? attr(numFmt, 'formatCode') : undefined,
      gridLines: !!grid && !gridProps.lineNone,
      gridColor: gridProps.line ?? '#D9D9D9',
      lineColor: lineProps.lineNone ? undefined : (lineProps.line ?? (ax.local === 'valAx' ? undefined : '#BFBFBF')),
      labelColor: tp.color ?? textColor,
      labelSize: tp.size ?? smallSize,
      crossAx: val(ax, 'crossAx'),
      crossBetween: val(ax, 'crossBetween') === 'midCat' ? 'midCat' : val(ax, 'crossBetween') === 'between' ? 'between' : undefined,
    });
  }
  const axisById = new Map(axes.map((a) => [a.id, a]));

  const plots: Plot[] = [];
  const unsupported: string[] = [];
  let seriesIndex = 0;
  for (const p of plotArea?.children ?? []) {
    if (UNSUPPORTED[p.local]) {
      unsupported.push(UNSUPPORTED[p.local]);
      continue;
    }
    const type = PLOTS[p.local];
    if (!type) continue;
    const axIds = children(p, 'axId').map((a) => attr(a, 'val') ?? '');
    const grouping = (val(p, 'grouping') as Plot['grouping']) ?? (type === 'bar' ? 'clustered' : 'standard');
    const varyColors = flag(p, 'varyColors', type === 'pie' || type === 'doughnut');
    const plotLabels = child(p, 'dLbls');
    const catAxis = axisById.get(axIds[0]);
    const plotMarkers = flag(p, 'marker', false);
    const plot: Plot = {
      type,
      dir: val(p, 'barDir') === 'bar' ? 'bar' : 'col',
      grouping,
      catAx: axIds[0],
      valAx: axIds[1],
      gapWidth: Number(val(p, 'gapWidth') ?? 150),
      overlap: Number(val(p, 'overlap') ?? (grouping === 'stacked' || grouping === 'percentStacked' ? 100 : 0)),
      holeSize: Number(val(p, 'holeSize') ?? 50),
      firstSliceAngle: Number(val(p, 'firstSliceAng') ?? 0),
      varyColors: varyColors && (type === 'pie' || type === 'doughnut' || children(p, 'ser').length === 1),
      series: [],
    };
    for (const s of children(p, 'ser')) {
      const idx = Number(val(s, 'idx') ?? seriesIndex);
      seriesIndex++;
      const sp = shapeProps(child(s, 'spPr'), theme);
      const auto = defaultSeriesColor(theme, idx);
      // name
      const tx = child(s, 'tx');
      const nameRef = child(tx, 'strRef');
      let name = child(tx, 'v')?.text ?? cachePoints(child(nameRef, 'strCache'))[0] ?? '';
      if (!name && nameRef) name = refCells(child(nameRef, 'f')?.text, lookup)?.[0]?.text ?? '';
      if (!name) name = `Series${idx + 1}`;
      // values
      const valNode = child(s, 'val') ?? child(s, 'yVal');
      const numRef = child(valNode, 'numRef');
      const numCache = child(numRef, 'numCache') ?? child(valNode, 'numLit');
      let valueFormat = child(numCache, 'formatCode')?.text ?? 'General';
      let values: (number | null)[] = cachePoints(numCache).map((v) => (v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v)));
      if (!numCache || values.length === 0) {
        const cells = refCells(child(numRef, 'f')?.text, lookup);
        if (cells) values = cells.map((c) => (c && typeof c.value === 'number' ? c.value : null));
      }
      // categories
      const catNode = child(s, 'cat') ?? child(s, 'xVal');
      const catNum = child(catNode, 'numRef');
      const catStr = child(catNode, 'strRef') ?? child(catNode, 'multiLvlStrRef');
      const catNumCache = child(catNum, 'numCache') ?? child(catNode, 'numLit');
      const catStrCache = child(catStr, 'strCache') ?? child(catNode, 'strLit') ?? descendants(child(catStr, 'multiLvlStrCache'), 'lvl')[0];
      let categories: string[] = [];
      if (catNumCache) {
        const fmt = catAxis?.format ?? child(catNumCache, 'formatCode')?.text ?? 'General';
        const pts = cachePoints(catNumCache);
        const cells = fmt === 'General' ? refCells(child(catNum, 'f')?.text, lookup) : null;
        categories = pts.map((v, i) => cells?.[i]?.text ?? (v === null ? '' : formatValue(fmt, Number(v), date1904)));
      } else if (catStrCache) {
        categories = cachePoints(catStrCache).map((v) => v ?? '');
      } else if (catNum || catStr) {
        const cells = refCells(child(catNum ?? catStr, 'f')?.text, lookup);
        const fmt = catAxis?.format;
        categories = cells ? cells.map((c) => (c ? (fmt && typeof c.value === 'number' ? formatValue(fmt, c.value, date1904) : c.text) : '')) : [];
      }
      if (categories.length === 0) categories = values.map((_, i) => String(i + 1));
      if (valueFormat === 'General' && numRef) {
        // the cells' own format, which Excel uses for labels and axes linked to the source
        const first = refCells(child(numRef, 'f')?.text, lookup)?.find((c) => c && typeof c.value === 'number');
        if (first && first.text !== String(first.value)) valueFormat = guessFormat(first.text) ?? valueFormat;
      }
      // points with their own colour
      const points: Record<number, string> = {};
      for (const d of children(s, 'dPt')) {
        const pp = shapeProps(child(d, 'spPr'), theme);
        const c = pp.fill ?? pp.line;
        if (c) points[Number(val(d, 'idx') ?? 0)] = c;
      }
      // labels
      const dl = child(s, 'dLbls') ?? plotLabels;
      let labels: Series['labels'];
      if (dl && !flag(dl, 'delete')) {
        const show = { value: flag(dl, 'showVal'), percent: flag(dl, 'showPercent'), category: flag(dl, 'showCatName') };
        if (show.value || show.percent || show.category) {
          const tp = textProps(child(dl, 'txPr'), theme);
          const nf = child(dl, 'numFmt');
          labels = { ...show, format: nf ? attr(nf, 'formatCode') : undefined, color: tp.color, bold: tp.bold ?? false, pos: val(dl, 'dLblPos') };
        }
      }
      // markers (line charts)
      const m = child(s, 'marker');
      let marker: Series['marker'];
      const symbol = val(m, 'symbol') ?? (m ? 'auto' : plotMarkers && type === 'line' ? 'auto' : 'none');
      if (type === 'line' && symbol !== 'none') {
        const mp = shapeProps(child(m, 'spPr'), theme);
        marker = { symbol: symbol === 'auto' ? 'circle' : symbol, size: Number(val(m, 'size') ?? 5), fill: mp.fill ?? sp.line ?? auto, line: mp.line ?? sp.line ?? auto };
      }
      const isLine = type === 'line';
      plot.series.push({
        name,
        categories,
        values,
        valueFormat,
        color: (isLine ? sp.line : sp.fill) ?? sp.fill ?? sp.line ?? auto,
        fill: sp.noFill ? undefined : (sp.fill ?? (isLine ? undefined : auto)),
        line: isLine || sp.line || sp.lineNone ? { color: sp.line ?? auto, width: sp.lineWidth ?? (isLine ? 2.25 : 0.75), dash: sp.dash, none: sp.lineNone || (!isLine && !sp.line) } : undefined,
        marker,
        points,
        labels,
        smooth: flag(s, 'smooth'),
      });
    }
    if (plot.varyColors) {
      // one colour per point, going round the theme's accents, unless the file gives a point its own
      for (const s of plot.series) s.values.forEach((_, i) => (s.points[i] ??= defaultSeriesColor(theme, i)));
    }
    if (plot.series.length) plots.push(plot);
  }

  // title
  let title: ChartModel['title'];
  const t = child(chart, 'title');
  const deleted = flag(chart, 'autoTitleDeleted');
  const allSeries = plots.flatMap((p) => p.series);
  if (t) {
    const tx = child(t, 'tx');
    let text = richText(child(tx, 'rich'));
    if (!text) text = cachePoints(descendants(tx, 'strCache')[0])[0] ?? '';
    if (!text) text = allSeries.length === 1 ? allSeries[0].name : 'Chart Title';
    const tp = textProps(child(tx, 'rich') ?? child(t, 'txPr'), theme);
    title = { text, size: tp.size ?? (base.size ? base.size * 1.4 : titleSize), bold: tp.bold ?? false, color: tp.color ?? textColor };
  } else if (!deleted && allSeries.length === 1 && plots[0] && (plots[0].type === 'pie' || plots[0].type === 'doughnut')) {
    title = { text: allSeries[0].name, size: base.size ? base.size * 1.4 : titleSize, bold: false, color: textColor };
  }

  // legend
  let legend: ChartModel['legend'];
  const lg = child(chart, 'legend');
  if (lg) {
    const tp = textProps(child(lg, 'txPr'), theme);
    legend = { pos: (val(lg, 'legendPos') as NonNullable<ChartModel['legend']>['pos']) ?? 'r', size: tp.size ?? smallSize, color: tp.color ?? textColor };
  }

  return {
    title,
    plots,
    axes,
    legend,
    fill: area.noFill ? undefined : (area.fill ?? '#FFFFFF'),
    border: area.lineNone ? undefined : (area.line ?? '#D9D9D9'),
    textSize,
    textColor,
    unsupported,
  };
}

/** Excel's default colour for the nth series: the six accents, then darker, then lighter versions of them. */
export function defaultSeriesColor(theme: ThemeColors, n: number): string {
  const accent = theme[4 + (n % 6)] ?? '#4472C4';
  const round = Math.floor(n / 6);
  if (round === 0) return accent;
  return shadeHex(accent, round % 2 === 1 ? -0.4 : 0.4);
}

/** A plausible number format from how a cell's number was shown ("41.3%" -> "0.0%"), for charts linked to their source. */
function guessFormat(text: string): string | undefined {
  const t = text.trim();
  const pct = /^-?[\d,]*\.?(\d*)%$/.exec(t);
  if (pct) return pct[1] ? `0.${'0'.repeat(pct[1].length)}%` : '0%';
  const money = /^([$€£¥₹])-?[\d,]+(\.(\d+))?$/.exec(t);
  if (money) return `${money[1]}#,##0${money[3] ? '.' + '0'.repeat(money[3].length) : ''}`;
  if (/^-?\d{1,3}(,\d{3})+$/.test(t)) return '#,##0';
  return undefined;
}
