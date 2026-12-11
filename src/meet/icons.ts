// The panel's few icons, drawn as SVG with the DOM's own calls (Meet requires Trusted Types, so no HTML strings). One stroke
// weight and one corner style throughout; they take the colour of the text they sit in (currentColor).

const NS = 'http://www.w3.org/2000/svg';

const PATHS = {
  close: 'M4 4l8 8M12 4l-8 8',
  minimize: 'M4 11.25h8',
  prev: 'M10 3.5L5.5 8l4.5 4.5',
  next: 'M6 3.5L10.5 8 6 12.5',
  chevron: 'M4 6.25L8 10l4-3.75',
  lock: 'M5 7V5.5a3 3 0 016 0V7M4 7h8v6H4z',
  unlock: 'M5 7V5.5a3 3 0 015.6-1.5M4 7h8v6H4z',
  'align-left': 'M3 4h10M3 8h6.5M3 12h8.5',
  'align-centre': 'M3 4h10M4.75 8h6.5M3.75 12h8.5',
  'align-right': 'M3 4h10M6.5 8H13M4.5 12H13',
  // card shapes: the picture's own (four corners), landscape, portrait, square
  'shape-original': 'M3 6V4.5A1.5 1.5 0 014.5 3H6M10 3h1.5A1.5 1.5 0 0113 4.5V6M13 10v1.5a1.5 1.5 0 01-1.5 1.5H10M6 13H4.5A1.5 1.5 0 013 11.5V10',
  'shape-landscape': 'M2.75 4.75h10.5v6.5H2.75z',
  'shape-portrait': 'M4.75 2.75h6.5v10.5h-6.5z',
  'shape-square': 'M3.75 3.75h8.5v8.5h-8.5z',
  // the presenter bubble's corner: the video with a small box in one corner
  'corner-tl': 'M2.75 3.5h10.5v9H2.75zM4.25 5h3.5v3h-3.5z',
  'corner-tr': 'M2.75 3.5h10.5v9H2.75zM8.25 5h3.5v3h-3.5z',
  'corner-bl': 'M2.75 3.5h10.5v9H2.75zM4.25 8h3.5v3h-3.5z',
  'corner-br': 'M2.75 3.5h10.5v9H2.75zM8.25 8h3.5v3h-3.5z',
  // the mark: a frame with a card in its corner
  mark: 'M2.5 4.5a2 2 0 012-2h7a2 2 0 012 2v7a2 2 0 01-2 2h-7a2 2 0 01-2-2zM8 8.25h3.25',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, size = 16): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}
