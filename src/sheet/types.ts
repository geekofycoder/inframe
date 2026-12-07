// What the reader makes of an Excel file: one slide per visible sheet, already laid out in pixels (Excel's own measure at 100%
// zoom), with every cell's text as Excel would show it. The drawing code (draw-sheet.ts, draw-chart.ts) only paints this.

export interface Font {
  name: string;
  /** Points. */
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string;
}

export interface BorderEdge {
  style: string;
  color: string;
}

export interface CellStyle {
  font: Font;
  fill?: string;
  border: { top?: BorderEdge; right?: BorderEdge; bottom?: BorderEdge; left?: BorderEdge };
  h: 'general' | 'left' | 'center' | 'right' | 'fill' | 'justify' | 'centerContinuous' | 'distributed';
  v: 'top' | 'center' | 'bottom' | 'justify' | 'distributed';
  wrap: boolean;
  shrink: boolean;
  indent: number;
  /** Degrees, 0 when flat. 255 means stacked letters (drawn flat). */
  rotation: number;
  numFmt: string;
}

export interface Cell {
  row: number;
  col: number;
  /** What the cell shows, formatted. Empty when the cell only has a style. */
  text: string;
  kind: 'number' | 'string' | 'boolean' | 'error' | 'empty';
  /** The colour a number format gives ([Red] and so on), which wins over the font colour. */
  color?: string;
  style: CellStyle;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A merged range, inclusive, zero-based. */
export interface Merge {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

export type Drawing =
  | { kind: 'chart'; rect: Rect; chart: ChartModel; name: string; label: string; /** The chart and the heading above it, for zooming to. */ focus: Rect }
  | { kind: 'picture'; rect: Rect; image: { bytes: Uint8Array; type: string }; name: string; /** Cropped off each side, as shares of the picture: left, top, right, bottom. */ crop?: [number, number, number, number]; turn: Turn }
  | { kind: 'shape'; rect: Rect; name: string; geometry: string; /** The geometry's adjust values (rounding, arrow head size), as Office stores them (0 to 100000). */ adj: number[]; paint: Paint; line?: LineStyle; text?: TextBody; turn: Turn }
  | { kind: 'table'; rect: Rect; name: string; cols: number[]; rows: TableRow[] };

/** Rotation in degrees (clockwise) and mirroring. */
export interface Turn {
  rotation: number;
  flipH: boolean;
  flipV: boolean;
}

/** A fill: a solid colour, a gradient (angle in degrees, stops from 0 to 1), or nothing. */
export interface Paint {
  color?: string;
  gradient?: { angle: number; stops: { pos: number; color: string }[] };
}

export interface LineStyle {
  color: string;
  /** Pixels. */
  width: number;
  /** Dash pattern as multiples of the width, or null for a solid line. */
  dash: number[] | null;
  /** Arrow ends ('triangle', 'arrow', 'stealth', 'oval', 'diamond'), at the start and the end of the line. */
  head?: string;
  tail?: string;
}

/** Text in a shape or a table cell. Sizes in points, distances in pixels. */
export interface TextBody {
  paragraphs: Paragraph[];
  anchor: 't' | 'ctr' | 'b';
  /** Space inside the box: left, top, right, bottom. */
  inset: [number, number, number, number];
  wrap: boolean;
  /** PowerPoint's "shrink text on overflow": sizes are multiplied by fontScale and line spacing reduced by this share. */
  fontScale: number;
  spacingReduction: number;
}

export interface Paragraph {
  runs: TextRun[];
  align: 'l' | 'ctr' | 'r' | 'just';
  /** Left margin of the paragraph, and the first line's indent from it (negative for a hanging bullet). */
  marL: number;
  indent: number;
  bullet?: { char: string; color?: string; font?: string; sizePct: number };
  /** Space before and after, in points. */
  spaceBefore: number;
  spaceAfter: number;
  /** Line spacing as a share of the normal line (1 = single), or in points when `lineSpacingPt` is set. */
  lineSpacing: number;
  lineSpacingPt?: number;
  /** The size of an empty paragraph's line (from its end-of-paragraph properties). */
  emptySize: number;
}

export interface TextRun {
  /** "\n" for a line break inside the paragraph. */
  text: string;
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color: string;
  font: string;
  /** Letter case: 'all' for capitals. */
  caps?: 'all' | 'small';
}

export interface TableRow {
  height: number;
  cells: TableCell[];
}

export interface TableCell {
  text: TextBody;
  fill?: string;
  borders: { l?: LineStyle; r?: LineStyle; t?: LineStyle; b?: LineStyle };
  /** Columns and rows this cell covers; a cell covered by another one is `hidden`. */
  span: number;
  rowSpan: number;
  hidden: boolean;
}

export interface Slide {
  name: string;
  kind: 'worksheet' | 'chartsheet' | 'slide';
  /** A presentation slide's background (worksheets have none: white, with their cells' fills). */
  background?: Paint & { image?: { bytes: Uint8Array; type: string } };
  /** Pixels at 100% zoom. */
  width: number;
  height: number;
  gridLines: boolean;
  /** Left edge of every column up to the slide's right edge (length = columns + 1). */
  colX: number[];
  /** Top edge of every row (length = rows + 1). */
  rowY: number[];
  /** Fill for each cell position without one of its own, from the row and column styles: [row][col], or null. */
  backgrounds: (string | undefined)[][];
  cells: Cell[];
  merges: Merge[];
  drawings: Drawing[];
  /** Things on the sheet that v0 does not draw, said plainly for the panel ("1 text box", "data bars"). */
  missing: string[];
  /** True when the sheet was larger than a slide can hold and only its top-left part is shown. */
  truncated: boolean;
  /** Default font of the workbook, for gridline-only cells. */
  defaultFont: Font;
  /** Pixel width of the widest digit in the default font, which Excel's column widths are measured in. */
  digitWidth: number;
}

export interface Deck {
  slides: Slide[];
  /** Sheets or slides that are not shown, and why ("hidden"). */
  skipped: { name: string; why: string }[];
}

// ------------------------------------------------------------------ charts

export interface ChartModel {
  title?: { text: string; size: number; bold: boolean; color: string };
  plots: Plot[];
  axes: Axis[];
  legend?: { pos: 'r' | 'l' | 't' | 'b' | 'tr'; size: number; color: string };
  /** Chart area fill and border. */
  fill?: string;
  border?: string;
  /** Base text size in points. */
  textSize: number;
  textColor: string;
  /** Plot kinds this reader does not draw ("scatter", "radar"). */
  unsupported: string[];
}

export interface Plot {
  type: 'bar' | 'line' | 'area' | 'pie' | 'doughnut';
  /** Bars: 'col' stands up, 'bar' lies down. */
  dir: 'col' | 'bar';
  grouping: 'clustered' | 'stacked' | 'percentStacked' | 'standard';
  /** The category axis id and the value axis id (pie and doughnut have none). */
  catAx?: string;
  valAx?: string;
  gapWidth: number;
  overlap: number;
  holeSize: number;
  firstSliceAngle: number;
  varyColors: boolean;
  series: Series[];
}

export interface Series {
  name: string;
  categories: string[];
  values: (number | null)[];
  valueFormat: string;
  color: string;
  /** Line plots: width in points, dashed or not; undefined means Excel's default. */
  line?: { color: string; width: number; dash: boolean; none: boolean };
  /** Fill for bars, areas and slices; undefined means none. */
  fill?: string;
  marker?: { symbol: string; size: number; fill: string; line: string };
  /** Colours of single points (pie slices, a highlighted bar), by index. */
  points: Record<number, string>;
  labels?: { value: boolean; percent: boolean; category: boolean; format?: string; color?: string; bold: boolean; pos?: string };
  smooth: boolean;
}

export interface Axis {
  id: string;
  kind: 'cat' | 'val' | 'date';
  pos: 'b' | 'l' | 'r' | 't';
  deleted: boolean;
  reversed: boolean;
  min?: number;
  max?: number;
  majorUnit?: number;
  format?: string;
  gridLines: boolean;
  gridColor: string;
  lineColor?: string;
  labelColor: string;
  labelSize: number;
  crossAx?: string;
  /** Value axes: whether category points sit between tick marks (columns, lines) or on them (areas). */
  crossBetween?: 'between' | 'midCat';
}
