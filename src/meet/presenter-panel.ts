// Presentation mode in the panel: the Normal / Presentation switch at the top, and the "You" tab that appears with it. In
// presentation mode what you show fills the video and you move into a small circle or rounded square in a corner. On the tab: a
// live copy of your camera with a box round the part of you that shows (drag it, drag a corner or scroll to zoom, as for a slide),
// the bubble's shape, size and corner, and "Follow my face". The bubble itself is drawn in presenter.ts. Built with the DOM's own
// calls (Meet requires Trusted Types).

import { icon } from './icons.ts';
import type { IconName } from './icons.ts';
import { button, createFold, createZoomThumb, el, focusedIn } from './paste-panel.ts';
import { BUBBLE_MAX, BUBBLE_MIN } from './presenter.ts';
import type { RemoteInfo } from './remote.ts';
import type { BubbleShape, Corner, PresenterInfo } from './presenter.ts';
import type { ModelState } from './vision.ts';

export interface PresenterActions {
  /** Presentation mode on or off (the switch at the top of the panel). */
  setOn(on: boolean): void;
  shape(s: BubbleShape): void;
  size(s: number): void;
  corner(c: Corner): void;
  /** Moves the bubble by this share of the video's width and height (dragged on the preview): anywhere in the video. */
  moveBy(dx: number, dy: number): void;
  centreOn(x: number, y: number): void;
  zoomBy(factor: number, at: { x: number; y: number }): void;
  zoomTo(z: number, at: { x: number; y: number }): void;
  follow(on: boolean): void;
  /** The phone remote on or off: the phone shows the slide and its fingers change it, zoom it and point. Must be called straight from a click. */
  remote(on: boolean): void;
}

/** What the face model is doing (main.ts), for the line under "Follow my face". */
export interface FaceStatus {
  state: ModelState;
  error: string;
}

export interface ModeSwitch {
  row: HTMLElement;
  update(on: boolean): void;
}

/** Normal | Presentation, at the top of the panel. */
export function createModeSwitch(choose: (presentation: boolean) => void): ModeSwitch {
  const normal = button('Normal', 'seg', () => choose(false));
  const presentation = button('Presentation', 'seg', () => choose(true));
  normal.title = 'A card beside you, as it has been.';
  presentation.title = 'What you show fills the video and you move into a small bubble in a corner.';
  const row = el('div', 'segs modes');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Mode');
  row.append(normal, presentation);
  return {
    row,
    update(on) {
      for (const [b, pressed] of [[normal, !on], [presentation, on]] as const) {
        b.setAttribute('aria-pressed', String(pressed));
      }
    },
  };
}

export interface RemoteRow {
  row: HTMLElement;
  /** `slides`: a slide file is open (the button is for slides, so it only shows then). */
  update(remote: RemoteInfo, slides: boolean): void;
}

/** What the line under the button says about the phone remote (empty: nothing to say). */
export function remoteSay(r: RemoteInfo): string {
  if (r.state === 'connecting') return r.say || 'Connecting the phone…';
  if (r.state === 'error') return r.say;
  const phone = r.name || 'the phone';
  if (r.state === 'on') return r.page ? `Connected to ${phone}. Swipe: next slide. Pinch: zoom. Press and hold: point.` : `Opening the remote on ${phone}… Unlock it if it is locked.`;
  return '';
}

/**
 * "Phone remote", on the Slides tab while presenting and a slide file is open: the phone, on a USB cable, shows the slide and its fingers
 * change it, zoom it and point. One button; once connected it says Disconnect (a long phone name would not fit a button, so the line under
 * it names the phone). What is going on, and what went wrong, is one quiet line, only while there is something to say.
 */
export function createRemoteRow(actions: Pick<PresenterActions, 'remote'>): RemoteRow {
  let remoteOn = false;
  const remote = button('Phone remote', 'small wide remote', () => actions.remote(!remoteOn));
  const idle = 'Use your phone, on a USB cable, as a remote: it shows the slide, a flick changes it, a pinch zooms, and a finger held down is a red dot in the video.';
  remote.title = idle;
  const note = el('p', 'note remote-note');
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  note.hidden = true;
  const row = el('div', 'deck-remote presenting-only');
  row.hidden = true;
  row.append(remote, note);
  return {
    row,
    update(r, slides) {
      row.hidden = !slides && r.state !== 'on'; // a connected remote can always be disconnected, even if the file was closed
      remoteOn = r.state === 'on' || r.state === 'connecting';
      remote.setAttribute('aria-pressed', String(r.state === 'on'));
      remote.classList.toggle('on', r.state === 'on');
      remote.textContent = r.state === 'on' ? 'Disconnect' : r.state === 'connecting' ? 'Connecting…' : 'Phone remote';
      remote.title = r.state === 'on' ? 'Disconnect the phone remote.' : r.state === 'connecting' ? 'Press again to cancel.' : idle;
      const say = remoteSay(r);
      note.hidden = !say;
      note.textContent = say;
      note.classList.toggle('bad', r.state === 'error');
    },
  };
}

const CORNERS: readonly (readonly [string, Corner, IconName])[] = [
  ['Top left', 'tl', 'corner-tl'],
  ['Top right', 'tr', 'corner-tr'],
  ['Bottom left', 'bl', 'corner-bl'],
  ['Bottom right', 'br', 'corner-br'],
];

export interface PresenterSection {
  section: HTMLElement;
  /** The folds under "What others see": which part of you shows, and the bubble's shape, size and corner. */
  folds: HTMLElement;
  /** The live copy of the camera that the box is drawn on; main.ts draws a frame on it a few times a second while it is shown. */
  cameraCanvas: HTMLCanvasElement;
  /** Draws the box on the camera copy. */
  drawCamera(info: PresenterInfo): void;
  update(info: PresenterInfo, face: FaceStatus): void;
  destroy(): void;
}

export function createPresenterSection(actions: PresenterActions): PresenterSection {
  const section = el('div', 'deck');
  const cameraCanvas = document.createElement('canvas');
  cameraCanvas.width = 320;
  cameraCanvas.height = 180;
  const zt = createZoomThumb(
    { centreOn: (x, y) => actions.centreOn(x, y), zoomBy: (f, at) => actions.zoomBy(f, at), zoomTo: (z, at) => actions.zoomTo(z, at) },
    'Drag the box to pick the part of you that shows. Drag a corner or scroll to zoom.',
  );
  zt.thumb.setAttribute('aria-label', 'Your camera. The box shows the part of you in the bubble.');

  const shapes: [BubbleShape, HTMLButtonElement][] = [];
  const shapeGroup = el('div', 'group');
  shapeGroup.setAttribute('role', 'group');
  shapeGroup.setAttribute('aria-label', 'Shape of the bubble');
  for (const [text, value] of [['Circle', 'circle'], ['Rounded', 'rounded']] as const) {
    const b = button(text, 'small', () => actions.shape(value));
    shapes.push([value, b]);
    shapeGroup.append(b);
  }
  const shapeRow = el('div', 'field');
  shapeRow.append(el('span', undefined, 'Shape'), shapeGroup);

  const size = el('input');
  size.type = 'range';
  size.min = String(BUBBLE_MIN);
  size.max = String(BUBBLE_MAX);
  size.step = '0.01';
  size.setAttribute('aria-label', 'Size of the bubble');
  size.addEventListener('input', () => actions.size(Number(size.value)));
  const sizeRow = el('label', 'field');
  sizeRow.append(el('span', undefined, 'Size'), size);

  const corners: [Corner, HTMLButtonElement][] = [];
  const cornerGroup = el('div', 'group');
  cornerGroup.setAttribute('role', 'group');
  cornerGroup.setAttribute('aria-label', 'Corner of the video');
  for (const [label, value, name] of CORNERS) {
    const b = button('', 'small', () => actions.corner(value), label);
    b.title = `${label} of the video others see`;
    b.append(icon(name, 14));
    corners.push([value, b]);
    cornerGroup.append(b);
  }
  const cornerRow = el('div', 'field');
  cornerRow.append(el('span', undefined, 'Corner'), cornerGroup);

  let following = false;
  const follow = button('Follow my face', 'small wide', () => actions.follow(!following));
  follow.title = 'Keeps your head in the bubble when you lean or move. The first time, it downloads a small model (230 KB).';
  const followNote = el('p', 'note');
  followNote.setAttribute('role', 'status');
  followNote.setAttribute('aria-live', 'polite');
  followNote.hidden = true;
  const note = el('p', 'note', 'The bubble shows when a slide, picture or window is in your video.');
  // Follow my face and the note stay in view; "What others see" comes next (panel.ts, where the bubble is dragged), then the folds
  const folds = el('div', 'folds');
  const cameraFold = createFold('zoom', 'Zoom and move', [zt.box]);
  const bubbleFold = createFold('bubble', 'Shape, size and corner', [shapeRow, sizeRow, cornerRow]);
  folds.append(cameraFold.fold, bubbleFold.fold);
  section.append(follow, followNote, note);

  return {
    section,
    folds,
    cameraCanvas,
    drawCamera(info) {
      zt.draw({ width: info.frame?.w ?? 0, height: info.frame?.h ?? 0, crop: info.crop, source: info.frame ? cameraCanvas : null, live: true, waiting: 'Waiting for your camera' });
    },
    update(info, face) {
      // what to know about the bubble: first that it waits for something to show, then that it can go anywhere
      note.textContent = info.layout > 0.01 ? 'Drag your bubble in “What others see” to put it anywhere in the video, or pick a corner.' : 'The bubble shows when a slide, picture or window is in your video.';
      cameraFold.fold.hidden = !info.frame; // no camera yet: nothing to show, and no empty box (the panel's hint says what to do)
      for (const [v, b] of shapes) {
        b.classList.toggle('on', info.shape === v);
        b.setAttribute('aria-pressed', String(info.shape === v));
      }
      for (const [v, b] of corners) {
        b.classList.toggle('on', info.corner === v);
        b.setAttribute('aria-pressed', String(info.corner === v));
      }
      if (focusedIn(section) !== size) size.value = String(info.size);
      following = info.follow;
      follow.setAttribute('aria-pressed', String(info.follow));
      follow.classList.toggle('on', info.follow);
      let say = '';
      if (info.follow) {
        if (face.state === 'error') say = `The face model did not load (${face.error}). The box stays where you put it.`;
        else if (face.state !== 'ready') say = 'Loading the face model…';
        else if (!info.seen) say = 'Looking for your face…';
      }
      followNote.hidden = !say;
      followNote.textContent = say;
    },
    destroy() {},
  };
}
