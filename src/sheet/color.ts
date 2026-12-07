// Colours as Excel stores them: plain RGB, an index into the old 64-colour palette, a theme colour with a tint (cells), or a
// scheme colour with modifiers such as lumMod and lumOff (charts and shapes). Everything comes out as a CSS colour string.

import type { XNode } from './xml.ts';
import { attr } from './xml.ts';

/**
 * The theme's twelve colours, in the order they appear in the file: dk1, lt1, dk2, lt2, accent1..6, hlink, folHlink. A
 * PowerPoint slide also carries its master's colour map (bg1 -> lt1, tx1 -> dk1 and so on; a dark design swaps them).
 */
export type ThemeColors = string[] & { clrMap?: Record<string, string> };

/** Office's default theme, used when a file has none. */
export const DEFAULT_THEME: ThemeColors = ['#000000', '#FFFFFF', '#44546A', '#E7E6E6', '#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47', '#0563C1', '#954F72'];

/** Excel's legacy indexed palette (indices 0 to 63; 64 is the system text colour and 65 the system background). */
export const INDEXED: string[] = [
  '#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF', '#00FFFF',
  '#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF', '#00FFFF',
  '#800000', '#008000', '#000080', '#808000', '#800080', '#008080', '#C0C0C0', '#808080',
  '#9999FF', '#993366', '#FFFFCC', '#CCFFFF', '#660066', '#FF8080', '#0066CC', '#CCCCFF',
  '#000080', '#FF00FF', '#FFFF00', '#00FFFF', '#800080', '#800000', '#008080', '#0000FF',
  '#00CCFF', '#CCFFFF', '#CCFFCC', '#FFFF99', '#99CCFF', '#FF99CC', '#CC99FF', '#FFCC99',
  '#3366FF', '#33CCCC', '#99CC00', '#FFCC00', '#FF9900', '#FF6600', '#666699', '#969696',
  '#003366', '#339966', '#003300', '#333300', '#993300', '#993366', '#333399', '#333333',
];

/** Reads the colour scheme from xl/theme/theme1.xml. */
export function readTheme(themeRoot: XNode | undefined): ThemeColors {
  const scheme = themeRoot ? findDeep(themeRoot, 'clrScheme') : undefined;
  if (!scheme) return DEFAULT_THEME.slice();
  const order = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
  return order.map((name, i) => {
    const el = scheme.children.find((c) => c.local === name);
    const inner = el?.children[0];
    const hex = inner?.local === 'srgbClr' ? attr(inner, 'val') : inner?.local === 'sysClr' ? attr(inner, 'lastClr') : undefined;
    return hex && /^[0-9a-fA-F]{6}$/.test(hex) ? '#' + hex.toUpperCase() : DEFAULT_THEME[i];
  });
}

function findDeep(node: XNode, local: string): XNode | undefined {
  for (const c of node.children) {
    if (c.local === local) return c;
    const d = findDeep(c, local);
    if (d) return d;
  }
  return undefined;
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (x: number): string => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0').toUpperCase();
  return `#${c(r)}${c(g)}${c(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h /= 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const hue = (p: number, q: number, t: number): number => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue(p, q, h + 1 / 3) * 255, hue(p, q, h) * 255, hue(p, q, h - 1 / 3) * 255];
}

/** Excel's tint for cell colours: below zero darkens, above zero lightens, by moving the HSL lightness. */
export function applyTint(hex: string, tint: number): string {
  if (!tint) return hex;
  const [h, s, l] = rgbToHsl(...hexToRgb(hex));
  const l2 = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  return rgbToHex(...hslToRgb(h, s, Math.max(0, Math.min(1, l2))));
}

/** Theme index to colour for cells. Excel swaps the first two pairs: 0 is lt1 (background), 1 dk1 (text), 2 lt2, 3 dk2. */
export function themeColor(theme: ThemeColors, index: number): string {
  const swap = [1, 0, 3, 2];
  const i = index < 4 ? swap[index] : index;
  return theme[i] ?? '#000000';
}

/**
 * A cell-style colour element (<color>, <fgColor>, <bgColor>) to CSS, or undefined for "automatic" (the caller picks: black
 * for text and borders, nothing for fills).
 */
export function cellColor(node: XNode | undefined, theme: ThemeColors): string | undefined {
  if (!node) return undefined;
  if (attr(node, 'auto') === '1' || attr(node, 'auto') === 'true') return undefined;
  const rgb = attr(node, 'rgb');
  let hex: string | undefined;
  if (rgb && /^[0-9a-fA-F]{6,8}$/.test(rgb)) {
    hex = '#' + rgb.slice(-6).toUpperCase();
    // ARGB with alpha 00 is written by some tools to mean opaque; Excel ignores the alpha byte for cells
  } else if (attr(node, 'theme') !== undefined) {
    hex = themeColor(theme, Number(attr(node, 'theme')));
  } else if (attr(node, 'indexed') !== undefined) {
    const i = Number(attr(node, 'indexed'));
    if (i === 64) return undefined; // system foreground: automatic
    if (i === 65) return '#FFFFFF';
    hex = INDEXED[i];
  }
  if (!hex) return undefined;
  const tint = Number(attr(node, 'tint') ?? 0);
  return applyTint(hex, Number.isFinite(tint) ? tint : 0);
}

/** A colour named in a number format: [Red], [Blue], [Color10] and so on. */
export function formatColor(name: string): string | undefined {
  const named: Record<string, string> = { black: '#000000', white: '#FFFFFF', red: '#FF0000', green: '#00FF00', blue: '#0000FF', yellow: '#FFFF00', magenta: '#FF00FF', cyan: '#00FFFF' };
  const k = name.toLowerCase();
  if (named[k]) return named[k];
  const m = /^color\s*(\d+)$/i.exec(name);
  if (m) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 56) return INDEXED[n + 7];
  }
  return undefined;
}

/** Scheme names used by DrawingML (charts, shapes) mapped to the theme's twelve colours. */
const SCHEME: Record<string, number> = { dk1: 0, lt1: 1, dk2: 2, lt2: 3, tx1: 0, bg1: 1, tx2: 2, bg2: 3, accent1: 4, accent2: 5, accent3: 6, accent4: 7, accent5: 8, accent6: 9, hlink: 10, folHlink: 11, phClr: 4 };

/** A colour with its opacity, from a DrawingML colour element (srgbClr, schemeClr, sysClr, prstClr) and its modifiers. */
export interface DrawColor {
  hex: string;
  alpha: number;
}

export function drawingColor(node: XNode | undefined, theme: ThemeColors): DrawColor | undefined {
  if (!node) return undefined;
  let hex: string | undefined;
  switch (node.local) {
    case 'srgbClr':
      hex = '#' + (attr(node, 'val') ?? '000000').toUpperCase();
      break;
    case 'schemeClr': {
      const name = attr(node, 'val') ?? '';
      const i = SCHEME[theme.clrMap?.[name] ?? name];
      hex = i === undefined ? undefined : theme[i];
      break;
    }
    case 'sysClr':
      hex = '#' + (attr(node, 'lastClr') ?? (attr(node, 'val') === 'window' ? 'FFFFFF' : '000000'));
      break;
    case 'prstClr': {
      const v = (attr(node, 'val') ?? 'black').toLowerCase();
      hex = formatColor(v) ?? (v === 'gray' || v === 'grey' ? '#808080' : '#000000');
      break;
    }
    case 'scrgbClr': {
      const pc = (k: string): number => (Number(attr(node, k) ?? 0) / 100000) * 255;
      hex = rgbToHex(pc('r'), pc('g'), pc('b'));
      break;
    }
    case 'hslClr':
      hex = rgbToHex(...hslToRgb(Number(attr(node, 'hue') ?? 0) / 21600000, Number(attr(node, 'sat') ?? 0) / 100000, Number(attr(node, 'lum') ?? 0) / 100000));
      break;
    default:
      return undefined;
  }
  if (!hex || !/^#[0-9A-F]{6}$/i.test(hex)) return undefined;
  let alpha = 1;
  let [h, s, l] = rgbToHsl(...hexToRgb(hex));
  let rgb = hexToRgb(hex);
  let hslDirty = false;
  for (const m of node.children) {
    const v = Number(attr(m, 'val') ?? 0) / 100000;
    switch (m.local) {
      case 'alpha':
        alpha = v;
        break;
      case 'lumMod':
        if (hslDirty === false) [h, s, l] = rgbToHsl(...rgb);
        l *= v;
        hslDirty = true;
        break;
      case 'lumOff':
        if (hslDirty === false) [h, s, l] = rgbToHsl(...rgb);
        l += v;
        hslDirty = true;
        break;
      case 'tint': {
        // move toward white: tint 0 is white, 1 the colour itself
        if (hslDirty) rgb = hslToRgb(h, s, Math.max(0, Math.min(1, l)));
        hslDirty = false;
        rgb = rgb.map((c) => c * v + 255 * (1 - v)) as [number, number, number];
        break;
      }
      case 'shade':
        if (hslDirty) rgb = hslToRgb(h, s, Math.max(0, Math.min(1, l)));
        hslDirty = false;
        rgb = rgb.map((c) => c * v) as [number, number, number];
        break;
      default:
        break;
    }
  }
  if (hslDirty) rgb = hslToRgb(h, s, Math.max(0, Math.min(1, l)));
  return { hex: rgbToHex(...rgb), alpha: Math.max(0, Math.min(1, alpha)) };
}

export function css(c: DrawColor | undefined): string | undefined {
  if (!c) return undefined;
  if (c.alpha >= 1) return c.hex;
  const [r, g, b] = hexToRgb(c.hex);
  return `rgba(${r},${g},${b},${c.alpha.toFixed(3)})`;
}

/** Makes a colour lighter (amount above 0) or darker (below 0), for the series colours Excel derives after the sixth. */
export function shadeHex(hex: string, amount: number): string {
  const [h, s, l] = rgbToHsl(...hexToRgb(hex));
  const l2 = amount < 0 ? l * (1 + amount) : l + (1 - l) * amount;
  return rgbToHex(...hslToRgb(h, s, l2));
}
