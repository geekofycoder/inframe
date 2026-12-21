// The Screen tab of the Meet panel: share a window (or a browser tab) and its live picture goes on the card beside you. Pick it in
// Chrome's own picker (or, for an Android phone on a USB cable, press Share an Android phone: see phone-usb.ts), see a small live copy here with a box round the part that is in the video (drag it, scroll to zoom), then
// "Show in my video". Nothing is shown to the call until you press Show, as a window can hold something private. Built with the
// DOM's own calls (Meet requires Trusted Types). The sharing itself is screen.ts.

import type { DeckInfo, Place } from './deck.ts';
import { button, createFold, createZoomThumb, el, focusedIn, placeRow, shapeRow } from './paste-panel.ts';
import type { TabSection } from './paste-panel.ts';

export interface ScreenActions {
  screenStart(): void;
  /** Shares an Android phone on a USB cable instead of a window. */
  screenPhone(): void;
  screenStop(): void;
  toggleScreen(): void;
  screenZoomTo(z: number, at?: { x: number; y: number }): void;
  screenZoomBy(factor: number, at?: { x: number; y: number }): void;
  screenCentreOn(x: number, y: number): void;
  screenHome(): void;
  size(s: number): void;
  shape(s: number | null): void;
  place(p: Place): void;
}

export function createScreenSection(actions: ScreenActions): TabSection {
  const section = el('div', 'deck');
  const message = el('p', 'hint');
  message.setAttribute('role', 'status');
  message.hidden = true;

  const start = el('div', 'drop');
  const share = button('Share a window', 'main', () => actions.screenStart());
  const sharePhone = button('Share an Android phone', 'small wide', () => actions.screenPhone());
  start.append(
    el('p', 'drop-title', 'Share a window or a phone into your video'),
    share,
    el('p', 'drop-text', 'Pick a window or tab other than the one that holds this call, or it would show itself. Nothing is shown until you press Show.'),
    sharePhone,
    el('p', 'drop-text', 'A phone: plug it in, and turn on USB debugging and Do Not Disturb on it first.'),
  );

  const zt = createZoomThumb({ centreOn: (x, y) => actions.screenCentreOn(x, y), zoomBy: (f, at) => actions.screenZoomBy(f, at), zoomTo: (z, at) => actions.screenZoomTo(z, at) }, 'Drag the box to move round the window. Drag a corner or scroll to zoom.');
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
  const shape = shapeRow((v) => actions.shape(v));
  const place = placeRow<Place>((p) => actions.place(p));
  const main = button('Show in my video', 'main', () => actions.toggleScreen());
  const name = el('span', 'file-name');
  const stop = button('Stop sharing', 'link', () => actions.screenStop());
  // while a window is shared, pick another without stopping first: the shared one stays in the video until the new one is chosen
  const another = button('Share something else', 'link', () => actions.screenStart());
  const anotherPhone = button('Share a phone', 'link', () => actions.screenPhone());
  const fileRow = el('div', 'file-row');
  fileRow.append(name);
  const linkRow = el('div', 'file-row between');
  linkRow.append(another, anotherPhone, stop);
  const live = el('div', 'ready');
  live.hidden = true;
  // the Show button stays in view; the zoom and the size, shape and place are in folds under "What others see"
  const folds = el('div', 'folds empty');
  const zoomFold = createFold('zoom', 'Zoom and move', [zt.box, zoomRow]);
  const cardFold = createFold('card', 'Size, shape and place', [sizeRow, shape.row, place.row]);
  cardFold.fold.classList.add('normal-only'); // in presentation mode the window fills the video: no size, shape or place
  folds.append(zoomFold.fold, cardFold.fold, fileRow, linkRow);
  live.append(main);
  section.append(message, start, live);

  let state: DeckInfo['screen']['state'] = 'idle';
  return {
    section,
    folds,
    update(info) {
      const s = info.screen;
      state = s.state;
      const sharing = s.state === 'live';
      start.hidden = sharing;
      live.hidden = !sharing;
      folds.classList.toggle('empty', !sharing);
      const askingWindow = s.asking && s.kind === 'window';
      const askingPhone = s.asking && s.kind === 'phone';
      share.disabled = s.asking;
      share.textContent = askingWindow ? 'Choose a window in the Chrome box…' : 'Share a window';
      sharePhone.disabled = s.asking;
      sharePhone.textContent = askingPhone ? 'Connecting the phone…' : 'Share an Android phone';
      another.disabled = s.asking;
      another.textContent = askingWindow ? 'Choose in the Chrome box…' : 'Share something else';
      anotherPhone.disabled = s.asking;
      anotherPhone.textContent = askingPhone ? 'Connecting the phone…' : 'Share a phone';
      const say = s.error || (s.asking ? s.note : '');
      message.hidden = !say;
      message.textContent = say;
      if (!sharing) return;
      if (!section.hidden) zt.draw({ width: s.width, height: s.height, crop: s.crop, source: s.video, live: true });
      zt.thumb.setAttribute('aria-label', `${s.name || (s.kind === 'phone' ? 'The phone' : 'The shared window')}. The box shows the part in your video.`);
      const focused = focusedIn(section);
      if (focused !== zoom) zoom.value = String(s.zoom);
      if (focused !== size) size.value = String(info.size);
      place.update(info.place);
      shape.update(info.shape);
      const on = info.visible && info.shown === 'screen';
      main.textContent = on ? 'Hide from my video' : 'Show in my video';
      main.setAttribute('aria-pressed', String(on));
      name.textContent = s.name || (s.kind === 'phone' ? 'Android phone' : 'Shared window');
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
