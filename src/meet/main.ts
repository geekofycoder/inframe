// A presentation in your Google Meet video. The bookmark downloads this file as text and runs it inside Meet's own page (see
// bookmarklet.ts). It wraps the camera (camera.ts) so that every frame goes through here; while a slide is showing, the slide
// is drawn on a card beside the person (deck.ts) before the frame goes on to Meet. Everyone in the call sees it, because it is
// part of the video. Files are read in this browser; nothing is uploaded.
//
// The hands do one thing: two fingers up on one hand move the card (deck-gestures.ts). Everything else (opening a file,
// showing and hiding, changing slide, zooming, the card's size and place, snapshots of part of a slide) is the mouse and the
// keyboard, on the panel (panel.ts, deck-panel.ts).
//
// The picture the person sees in Meet is a mirror of the video that is sent. The hands are read in what the person sees, so the
// card follows the hand there; in the sent video it is on the other side, and its writing reads the right way for everyone else.

import { BRAND } from '../brand.ts';
import type { RawHandLike } from '../common/hand-input.ts';
import { HandRig } from '../hands/rig.ts';
import { installCamera } from './camera.ts';
import type { Camera, Pipeline } from './camera.ts';
import { Deck } from './deck.ts';
import { DeckGestures } from './deck-gestures.ts';
import type { DeckHands } from './deck-gestures.ts';
import { HandModel } from './hand-model.ts';
import { createPanel } from './panel.ts';
import type { PanelInfo } from './panel.ts';

(() => {
  const script = document.currentScript as HTMLScriptElement | null;
  const base = script?.dataset.base ?? '';
  /** Scripted hands can be fed in by the browser checks, but only when the script tag says so. The bookmark never does. */
  const test = script?.dataset.test === '1';
  const w = window as unknown as Record<string, unknown>;
  const GLOBAL = `__${BRAND.id}`;
  if (w[GLOBAL]) {
    (w[GLOBAL] as { show(): void }).show();
    return;
  }

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let aspect = 16 / 9;
  let rig = new HandRig(aspect, aspect);
  const hands = new DeckGestures();
  let handMode: DeckHands['mode'] = 'off';
  const deck = new Deck(() => refresh(), reduce);
  const model = new HandModel();
  let processMs = 0;
  let lastPreview = 0;
  let frames = 0;
  let detecting = false;
  let lastDetect = 0;
  let handsAt = 0;

  // ---------------------------------------------------------------- every frame of the camera

  const camera: Camera = installCamera({
    changed: () => refresh(),
    frame: (p, frame) => process(p, frame),
  });

  function applyHands(h: DeckHands): void {
    if (h.mode !== handMode) {
      handMode = h.mode;
      refresh(); // the panel says when the hands are moving it, so a gesture that was not recognised can be told apart
    }
    if (h.center) deck.moveTo(h.center, false);
  }

  function tick(now: number): void {
    rig.tick(now);
    applyHands(hands.update(rig.frame(now), deck.card()));
  }

  function feed(found: RawHandLike[]): void {
    const now = performance.now();
    rig.push(now, found);
    applyHands(hands.update(rig.frame(now), deck.card()));
    if (found.length) handsAt = now;
  }

  /** A small copy of the frame goes to the hand model, a few times a second (more while hands are in view), one at a time. */
  function maybeDetect(p: Pipeline, frame: VideoFrame, now: number): void {
    if (!deck.visible || !model.ready || detecting || p !== camera.newest()) return; // the hands only matter while a slide is showing
    if (now - lastDetect < (now - handsAt < 1500 ? 66 : 200)) return;
    detecting = true;
    lastDetect = now;
    const copy = frame.clone();
    const scale = Math.min(1, 512 / frame.displayWidth);
    createImageBitmap(copy, { resizeWidth: Math.round(frame.displayWidth * scale), resizeHeight: Math.round(frame.displayHeight * scale), resizeQuality: 'low' })
      .then((bitmap) => {
        try {
          const found = model.detect(bitmap, performance.now());
          if (!test) feed(found); // with scripted hands in a test, the camera's own (empty) results would wipe them out
        } catch (error) {
          console.warn(`[${BRAND.name}] Hand detection failed on a frame.`, error);
        } finally {
          bitmap.close();
        }
      })
      .catch(() => {})
      .finally(() => {
        copy.close();
        detecting = false;
      });
  }

  /** A small copy of what is sent, for the panel, a few times a second while the panel shows it. */
  function preview(source: CanvasImageSource, now: number): void {
    if (now - lastPreview < 250 || !panel.previewShown()) return;
    lastPreview = now;
    const c = panel.preview;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    try {
      ctx.drawImage(source, 0, 0, c.width, c.height);
    } catch {
      // a frame that is already closed: the next one will do
    }
  }

  function process(p: Pipeline, frame: VideoFrame): VideoFrame {
    const started = performance.now();
    const out = compose(p, frame);
    processMs += (performance.now() - started - processMs) * 0.05;
    return out;
  }

  function compose(p: Pipeline, frame: VideoFrame): VideoFrame {
    frames++;
    const width = frame.displayWidth;
    const height = frame.displayHeight;
    if (width / height !== aspect) {
      aspect = width / height;
      rig = new HandRig(aspect, aspect);
    }
    const now = performance.now();
    tick(now);
    maybeDetect(p, frame, now);
    if (!deck.drawing()) {
      preview(frame, now);
      return frame; // nothing to draw: the frame goes through untouched
    }
    if (!p.canvas || p.canvas.width !== width || p.canvas.height !== height) {
      p.canvas = new OffscreenCanvas(width, height);
      p.ctx = p.canvas.getContext('2d', { alpha: false });
    }
    const ctx = p.ctx!;
    ctx.drawImage(frame, 0, 0, width, height);
    deck.draw(ctx, width, height, now);
    const out = new VideoFrame(p.canvas, { timestamp: frame.timestamp, alpha: 'discard' });
    frame.close();
    preview(p.canvas, now);
    return out;
  }

  // ---------------------------------------------------------------- the panel

  const sample = (file: string, name: string): void => {
    fetch(base + file)
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      })
      .then((b) => deck.open(new Uint8Array(b), name))
      .catch((e) => console.warn(`[${BRAND.name}] The sample could not be downloaded.`, e));
  };

  const panel = createPanel({
    openFile: (file) => {
      file.arrayBuffer().then(
        (b) => deck.open(new Uint8Array(b), file.name),
        () => deck.open(new Uint8Array(0), file.name),
      );
    },
    openSample: (kind) => (kind === 'deck' ? sample('sample-deck.pptx', 'Sample deck.pptx') : sample('sample-dashboard.xlsx', 'Sample dashboard.xlsx')),
    toggle: () => {
      if (deck.visible) deck.hide();
      else deck.show();
      refresh();
    },
    prev: () => deck.prev(),
    next: () => deck.next(),
    goTo: (i) => deck.goTo(i),
    home: () => deck.home(),
    chart: (i) => deck.zoomToChart(i),
    zoomTo: (z) => deck.zoomTo(z),
    zoomBy: (f, at) => deck.zoomBy(f, at),
    centreOn: (x, y) => deck.centreOn(x, y),
    size: (s) => deck.setSize(s),
    place: (where) => deck.setPlace(where),
    dragBy: (dx, dy) => deck.dragBy(dx, dy),
    resizeBy: (f) => deck.resizeBy(f),
    setMode: (m) => deck.setMode(m),
    addSnapshot: (slide, rect, present) => deck.addSnapshot(slide, rect, present),
    showSnapshot: (i) => deck.showSnapshot(i),
    removeSnapshot: (i) => deck.removeSnapshot(i),
    stepSnapshot: (d) => deck.stepSnapshot(d),
    fullPicture: (i) => deck.fullPicture(i),
    smallPicture: (i) => deck.smallPicture(i),
  });

  function info(): PanelInfo {
    let status = 'Ready';
    let stateName: PanelInfo['state'] = 'live';
    let hint = '';
    if (!camera.supported) {
      stateName = 'error';
      status = 'Not supported here';
      hint = "This browser cannot draw into Meet's video. Use a current version of Chrome or Edge.";
    } else if (!camera.newest()) {
      stateName = 'warn';
      status = 'Waiting for your camera';
      hint = "Turn your camera off and on once with Meet's camera button. The bookmark can only see a camera that Meet starts after it ran.";
    } else if (deck.visible) {
      status = handMode === 'move' ? 'Moving it' : 'Presenting';
      if (model.state === 'error') hint = `The hand model did not load (${model.error}), so the hands cannot move it. The mouse and keys still work.`;
      else if (model.state !== 'ready') status = 'Presenting (hands loading…)';
    }
    return { state: stateName, status, hint, deck: deck.info() };
  }
  function refresh(): void {
    panel.update(info());
  }
  window.setInterval(refresh, 700);
  refresh();

  // ---------------------------------------------------------------- start

  void model.load(base + 'vendor/', base + 'models/hand_landmarker.task').then(refresh);

  window.addEventListener('message', (e: MessageEvent) => {
    const data = e.data as { source?: string; hands?: RawHandLike[] } | null;
    if (test && e.source === window && data?.source === `${BRAND.id}-test` && Array.isArray(data.hands)) feed(data.hands);
  });
  if (test) {
    w[`${GLOBAL}Debug`] = () => {
      const d = deck.info();
      return {
        frames,
        model: model.state,
        delegate: model.delegate,
        camera: !!camera.newest(),
        processMs,
        hands: handMode,
        keys: panel.keysActive(),
        deck: {
          state: d.state, error: d.error, file: d.file, kind: d.kind, slides: d.slides.map((s) => s.name), charts: d.slides[d.index]?.charts.map((c) => c.label) ?? [], index: d.index, visible: d.visible, mode: d.mode,
          crop: d.crop, zoom: d.zoom, size: d.size, place: d.place, rendered: !!d.picture, thumbWidth: d.picture?.width ?? 0, card: deck.lastCard, skipped: d.skipped.map((k) => k.name),
          snapshots: d.snapshots, snapshot: d.snapshot,
        },
      };
    };
  }

  Object.defineProperty(window, GLOBAL, { value: Object.freeze({ show: () => panel.setOpen(true) }) });
})();
