// A presentation in your Google Meet video. The bookmark downloads this file as text and runs it inside Meet's own page (see
// bookmarklet.ts). It wraps the camera (camera.ts) so that every frame goes through here; while a slide is showing, the slide
// is drawn on a card beside the person (deck.ts) before the frame goes on to Meet. Everyone in the call sees it, because it is
// part of the video. Files are read in this browser; nothing is uploaded.
//
// The main card shows slides, a pasted picture (clip.ts, paste-panel.ts) or a shared window (screen.ts): one at a time, the one last shown. Pasted or typed
// text is its own card (text-card.ts), with its own words and place, alone or beside the main card.
// The hands move the card nearest them (two fingers up) and resize it (both hands pinched) (deck-gestures.ts). Everything else (opening a file,
// showing and hiding, changing slide, zooming, the card's size and place, snapshots of part of a slide) is the mouse and the
// keyboard, on the panel (panel.ts, deck-panel.ts).
//
// The × on the panel closes the tool: the slide leaves the video, and the file, its pictures, the hand model and the panel are
// let go. Only the camera link stays (Meet's video runs through it), passing frames on untouched. The bookmark starts afresh.
//
// The picture the person sees in Meet is a mirror of the video that is sent. The hands are read in what the person sees, so the
// card follows the hand there; in the sent video it is on the other side, and its writing reads the right way for everyone else.

import { BRAND } from '../brand.ts';
import type { RawHandLike } from '../common/hand-input.ts';
import { HandRig } from '../hands/rig.ts';
import { installCamera } from './camera.ts';
import type { Camera, Pipeline } from './camera.ts';
import { Deck } from './deck.ts';
import { TextCard } from './text-card.ts';
import { DeckGestures } from './deck-gestures.ts';
import type { DeckHands } from './deck-gestures.ts';
import { HandModel } from './hand-model.ts';
import { createPanel } from './panel.ts';
import type { Panel, PanelInfo } from './panel.ts';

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
  let frames = 0;
  let processMs = 0;
  /** The open tool, or null once it was closed with ×. */
  let session: Session | null = null;

  // ---------------------------------------------------------------- every frame of the camera (for as long as the page lives)

  const camera: Camera = installCamera({
    changed: () => session?.refresh(),
    frame: (p, frame) => {
      frames++;
      if (!session) return frame; // closed: the frame goes through untouched
      const started = performance.now();
      const out = session.compose(p, frame);
      processMs += (performance.now() - started - processMs) * 0.05;
      return out;
    },
  });

  interface Session {
    compose(p: Pipeline, frame: VideoFrame): VideoFrame;
    refresh(): void;
    feed(found: RawHandLike[]): void;
    show(): void;
    close(): void;
    debug(): Record<string, unknown>;
  }

  /** Everything the tool holds while it is open. close() lets all of it go. */
  function openSession(): Session {
    let aspect = 16 / 9;
    let rig = new HandRig(aspect, aspect);
    const hands = new DeckGestures();
    let handMode: DeckHands['mode'] = 'off';
    const deck = new Deck(() => refresh(), reduce);
    const text = new TextCard(() => refresh(), reduce);
    /** The cards the hands can take hold of, in the order the gestures are told about them. */
    const cards = [deck, text] as const;
    const anyVisible = (): boolean => deck.visible || text.visible;
    const model = new HandModel();
    let lastPreview = 0;
    let detecting = false;
    let lastDetect = 0;
    let handsAt = 0;
    let closed = false;
    /** "Lock my gestures": the hands do nothing (and are not looked for) until unlocked. */
    let locked = false;

    function applyHands(h: DeckHands): void {
      if (locked) return;
      const target = cards[h.card ?? 0] ?? deck;
      if (h.events.includes('resize')) target.beginResize();
      if (h.scale !== undefined) target.resizeFromGrab(h.scale);
      if (h.mode !== handMode) {
        handMode = h.mode;
        refresh(); // the panel says when the hands are moving it, so a gesture that was not recognised can be told apart
      }
      if (h.center) target.moveTo(h.center, false);
    }

    function tick(now: number): void {
      rig.tick(now);
      applyHands(hands.update(rig.frame(now), [deck.card(), text.card()]));
    }

    function feed(found: RawHandLike[]): void {
      if (closed) return;
      const now = performance.now();
      rig.push(now, found);
      applyHands(hands.update(rig.frame(now), [deck.card(), text.card()]));
      if (found.length) handsAt = now;
    }

    /** A small copy of the frame goes to the hand model, a few times a second (more while hands are in view), one at a time. */
    function maybeDetect(p: Pipeline, frame: VideoFrame, now: number): void {
      if (locked || !anyVisible() || !model.ready || detecting || p !== camera.newest()) return; // the hands only matter while a slide is showing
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
    function preview(source: CanvasImageSource, now: number, frame?: { w: number; h: number }): void {
      if (now - lastPreview < 250 || !panel.previewShown()) return;
      lastPreview = now;
      panel.cardAt(frame ? deck.lastCard : null, frame ?? null); // the handles on the preview follow the card as it eases
      const c = panel.preview;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      try {
        ctx.drawImage(source, 0, 0, c.width, c.height);
      } catch {
        // a frame that is already closed: the next one will do
      }
    }

    function compose(p: Pipeline, frame: VideoFrame): VideoFrame {
      const width = frame.displayWidth;
      const height = frame.displayHeight;
      if (width / height !== aspect) {
        aspect = width / height;
        rig = new HandRig(aspect, aspect);
      }
      const now = performance.now();
      tick(now);
      maybeDetect(p, frame, now);
      if (!deck.drawing() && !text.drawing()) {
        preview(frame, now);
        return frame; // nothing to draw: the frame goes through untouched
      }
      if (!p.canvas || p.canvas.width !== width || p.canvas.height !== height) {
        p.canvas = new OffscreenCanvas(width, height);
        p.ctx = p.canvas.getContext('2d', { alpha: false });
      }
      const ctx = p.ctx!;
      ctx.drawImage(frame, 0, 0, width, height);
      if (deck.drawing()) deck.draw(ctx, width, height, now);
      if (text.drawing()) text.draw(ctx, width, height, now); // on top of the main card
      const out = new VideoFrame(p.canvas, { timestamp: frame.timestamp, alpha: 'discard' });
      frame.close();
      preview(p.canvas, now, { w: width, h: height });
      return out;
    }

    const sample = (file: string, name: string): void => {
      fetch(base + file)
        .then((r) => {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.arrayBuffer();
        })
        .then((b) => deck.open(new Uint8Array(b), name))
        .catch((e) => console.warn(`[${BRAND.name}] The sample could not be downloaded.`, e));
    };

    const panel: Panel = createPanel({
      openFile: (file) => {
        file.arrayBuffer().then(
          (b) => deck.open(new Uint8Array(b), file.name),
          () => deck.open(new Uint8Array(0), file.name),
        );
      },
      openSample: (kind) => (kind === 'deck' ? sample('sample-deck.pptx', 'Sample deck.pptx') : sample('sample-dashboard.xlsx', 'Sample dashboard.xlsx')),
      toggle: () => deck.toggle('slides'),
      prev: () => deck.prev(),
      next: () => deck.next(),
      goTo: (i) => deck.goTo(i),
      home: () => deck.home(),
      chart: (i) => deck.zoomToChart(i),
      zoomTo: (z, at) => deck.zoomTo(z, at),
      zoomBy: (f, at) => deck.zoomBy(f, at),
      centreOn: (x, y) => deck.centreOn(x, y),
      size: (s) => deck.setSize(s),
      shape: (v) => deck.setShape(v),
      unpin: () => deck.unpin(),
      place: (where) => deck.setPlace(where),
      dragBy: (dx, dy) => deck.dragBy(dx, dy),
      resizeBy: (f) => deck.resizeBy(f),
      hideIf: (source) => deck.hideIf(source),
      openPicture: (blob, name) => void deck.openPicture(blob, name),
      togglePicture: () => deck.toggle('picture'),
      screenStart: () => void deck.screen.start(),
      screenStop: () => {
        deck.screen.stop();
        deck.hideIf('screen');
      },
      toggleScreen: () => deck.toggle('screen'),
      screenZoomTo: (z, at) => deck.screenZoomTo(z, at),
      screenZoomBy: (f, at) => deck.screenZoomBy(f, at),
      screenCentreOn: (x, y) => deck.screenCentreOn(x, y),
      screenHome: () => deck.screenHome(),
      pictureZoomTo: (z, at) => deck.pictureZoomTo(z, at),
      pictureZoomBy: (f, at) => deck.pictureZoomBy(f, at),
      pictureCentreOn: (x, y) => deck.pictureCentreOn(x, y),
      pictureHome: () => deck.pictureHome(),
      setMode: (m) => deck.setMode(m),
      addSnapshot: (slide, rect, present) => deck.addSnapshot(slide, rect, present),
      showSnapshot: (i) => deck.showSnapshot(i),
      removeSnapshot: (i) => deck.removeSnapshot(i),
      stepSnapshot: (d) => deck.stepSnapshot(d),
      fullPicture: (i) => deck.fullPicture(i),
      smallPicture: (i) => deck.smallPicture(i),
      text: {
        setText: (patch) => text.setText(patch),
        toggle: () => text.toggle(),
        hideIf: () => {
          if (text.visible) text.hide();
        },
        place: (where) => text.setPlace(where),
        vplace: (where) => text.setVPlace(where),
        dragBy: (dx, dy) => text.dragBy(dx, dy),
        resizeShown: (f) => text.resizeShown(f),
      },
      close: () => close(),
      toggleLock: () => {
        locked = !locked;
        hands.reset();
        handMode = 'off';
        refresh();
      },
    });

    function info(): PanelInfo {
      let status = ''; // quiet unless there is something to say: a lock, a hand at work, a problem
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
      } else if (anyVisible()) {
        status = locked ? 'Gestures locked' : handMode === 'move' ? 'Moving it' : handMode === 'resize' ? 'Resizing it' : '';
        if (model.state === 'error') hint = `The hand model did not load (${model.error}), so the hands cannot move it. The mouse and keys still work.`;
        else if (model.state !== 'ready' && !status) status = 'Hands loading…';
      }
      return { state: stateName, status, hint, locked, deck: deck.info(), text: text.info() };
    }
    function refresh(): void {
      if (!closed) panel.update(info());
    }
    const timer = window.setInterval(refresh, 700);
    refresh();
    void model.load(base + 'vendor/', base + 'models/hand_landmarker.task').then(refresh);

    function close(): void {
      if (closed) return;
      closed = true;
      if (session === me) session = null; // from the next frame on, the camera's frames go through untouched
      window.clearInterval(timer);
      deck.dispose();
      text.dispose();
      model.close();
      panel.destroy();
    }

    const me: Session = {
      compose,
      refresh,
      feed,
      show: () => panel.setOpen(true),
      close,
      debug: () => {
        const d = deck.info();
        return {
          model: model.state,
          delegate: model.delegate,
          hands: handMode,
          locked,
          keys: panel.keysActive(),
          deck: {
            state: d.state, error: d.error, file: d.file, kind: d.kind, slides: d.slides.map((s) => s.name), charts: d.slides[d.index]?.charts.map((c) => c.label) ?? [], index: d.index, visible: d.visible, mode: d.mode,
            crop: d.crop, zoom: d.zoom, size: d.size, shape: d.shape, place: d.place, rendered: !!d.picture, thumbWidth: d.picture?.width ?? 0, card: deck.lastCard, frame: d.frame, skipped: d.skipped.map((k) => k.name),
            snapshots: d.snapshots, snapshot: d.snapshot, shown: d.shown,
          },
          text: (() => {
            const c = text.info();
            return { visible: c.visible, chars: c.text.text.length, font: c.text.font, align: c.text.align, size: c.text.size, sizeUsed: c.text.sizeUsed, fit: c.text.fit, ready: c.text.ready, place: c.place, vplace: c.vplace, card: c.card };
          })(),
          screen: { state: d.screen.state, asking: d.screen.asking, error: d.screen.error, name: d.screen.name, width: d.screen.width, height: d.screen.height, zoom: d.screen.zoom, crop: d.screen.crop },
          pic: { state: d.pic.state, error: d.pic.error, name: d.pic.name, width: d.pic.width, height: d.pic.height, zoom: d.pic.zoom, crop: d.pic.crop },
        };
      },
    };
    return me;
  }

  // ---------------------------------------------------------------- start, and the bookmark's later clicks

  session = openSession();

  window.addEventListener('message', (e: MessageEvent) => {
    const data = e.data as { source?: string; hands?: RawHandLike[] } | null;
    if (test && e.source === window && data?.source === `${BRAND.id}-test` && Array.isArray(data.hands)) session?.feed(data.hands);
  });
  if (test) {
    w[`${GLOBAL}Debug`] = () => ({ frames, processMs, camera: !!camera.newest(), open: !!session, ...(session ? session.debug() : {}) });
  }

  /** A click on the bookmark: brings the panel back, or, after ×, opens the tool afresh. */
  const show = (): void => {
    if (session) session.show();
    else session = openSession();
  };
  Object.defineProperty(window, GLOBAL, { value: Object.freeze({ show }) });
})();
