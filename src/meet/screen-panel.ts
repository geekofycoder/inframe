// The Screen tab of the Meet panel: share a window (or a browser tab) and its live picture goes on the card beside you. Pick it in
// Chrome's own picker, see a small live copy here with a box round the part that is in the video (drag it, scroll to zoom), then
// "Show in my video". Nothing is shown to the call until you press Show, as a window can hold something private. Built with the
// DOM's own calls (Meet requires Trusted Types). The sharing itself is screen.ts.

import type { DeckInfo, Place } from './deck.ts';
import { button, createZoomThumb, el, focusedIn, placeRow } from './paste-panel.ts';
import type { TabSection } from './paste-panel.ts';

export interface ScreenActions {
  screenStart(): void;
  screenStop(): void;
  toggleScreen(): void;
  screenZoomTo(z: number): void;
  screenZoomBy(factor: number, at?: { x: number; y: number }): void;
  screenCentreOn(x: number, y: number): void;
  screenHome(): void;
  size(s: number): void;
  place(p: Place): void;
}

export function createScreenSection(actions: ScreenActions): TabSection {
  const section = el('div', 'deck');
  const message = el('p', 'hint');
  message.hidden = true;

  const start = el('div', 'drop');
  start.append(
    el('p', 'drop-title', 'Share a window into your video'),
    el('p', 'drop-text', 'Pick a window or a browser tab. Its live picture appears on a card beside you, for everyone in the call, once you press Show in my video. Nothing is recorded or uploaded.'),
    el('p', 'drop-text', 'Do not pick the browser window that holds this call: it would show your video back inside itself.'),
  );
  const startRow = el('div', 'row');
  const share = button('Share a window', 'main', () => actions.screenStart());
  startRow.append(share);
  start.append(startRow);

  const zt = createZoomThumb({ centreOn: (x, y) => actions.screenCentreOn(x, y), zoomBy: (f, at) => actions.screenZoomBy(f, at) }, 'Drag the box to move round the window. Scroll to zoom.');
  const zoom = el('input');
  zoom.type = 'range';
  zoom.min = '1';
  zoom.max = '8';
  zoom.step = '0.05';
  zoom.setAttribute('aria-label', 'Zoom into the window');
  zoom.addEventListener('input', () => actions.screenZoomTo(Number(zoom.value)));
  const zoomRow = el('label', 'field');
  zoomRow.append(el('span', undefined, 'Zoom'), zoom);
  const size = el('input');
  size.type = 'range';
  size.min = '0.3';
  size.max = '0.96';
  size.step = '0.01';
  size.setAttribute('aria-label', 'Size of the card in the video');
  size.addEventListener('input', () => actions.size(Number(size.value)));
  const sizeRow = el('label', 'field');
  sizeRow.append(el('span', undefined, 'Size'), size);
  const place = placeRow<Place>((p) => actions.place(p));
  const main = button('Show in my video', 'main', () => actions.toggleScreen());
  const name = el('span', 'file-name');
  const stop = button('Stop sharing', 'link', () => actions.screenStop());
  const fileRow = el('div', 'file-row');
  fileRow.append(name, stop);
  const note = el('p', 'note', 'Small text looks soft in the video: zoom into the part that matters.');
  const live = el('div', 'ready');
  live.hidden = true;
  live.append(zt.box, zoomRow, sizeRow, place.row, main, fileRow, note);
  section.append(message, start, live);

  let state: DeckInfo['screen']['state'] = 'idle';
  return {
    section,
    update(info) {
      const s = info.screen;
      state = s.state;
      const sharing = s.state === 'live';
      start.hidden = sharing;
      live.hidden = !sharing;
      share.disabled = s.state === 'asking';
      share.textContent = s.state === 'asking' ? 'Choose a window in the Chrome box…' : 'Share a window';
      message.hidden = !s.error;
      message.textContent = s.error;
      if (!sharing) return;
      if (!section.hidden) zt.draw({ width: s.width, height: s.height, crop: s.crop, source: s.video, live: true });
      zt.thumb.setAttribute('aria-label', `${s.name || 'The shared window'}. The box shows the part in your video.`);
      const focused = focusedIn(section);
      if (focused !== zoom) zoom.value = String(s.zoom);
      if (focused !== size) size.value = String(info.size);
      place.update(info.place);
      const on = info.visible && info.shown === 'screen';
      main.textContent = on ? 'Hide from my video' : 'Show in my video';
      main.setAttribute('aria-pressed', String(on));
      name.textContent = s.name || 'Shared window';
      name.title = s.name;
    },
    onKey(e) {
      if (state !== 'live' || e.metaKey || e.ctrlKey || e.altKey) return false;
      const keys: Record<string, () => void> = {
        ArrowUp: () => actions.size(Number(size.value) * 1.08),
        ArrowDown: () => actions.size(Number(size.value) / 1.08),
        p: () => actions.toggleScreen(),
        P: () => actions.toggleScreen(),
        '+': () => actions.screenZoomBy(1.25),
        '=': () => actions.screenZoomBy(1.25),
        '-': () => actions.screenZoomBy(0.8),
        '0': () => actions.screenHome(),
      };
      const k = keys[e.key];
      if (!k) return false;
      k();
      return true;
    },
    destroy() {},
  };
}
