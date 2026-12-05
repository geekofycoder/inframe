// The globe in your Google Meet video. The bookmark downloads this file as text and runs it inside Meet's own page (see
// bookmarklet.ts). It wraps the camera (camera.ts) so that every frame goes through here, finds the hands in a small copy
// of the frame (hand-model.ts), and while the globe is open draws it, the picked country and its card onto the frame
// before it goes on to Meet. Everyone in the call then sees it, because it is part of the video. Nothing is uploaded.
//
// The hands, the gestures, the globe and the facts are the same code as the page bookmark's, so it behaves the same:
// pinch with both hands together and pull apart to open it, and so on. The panel (panel.ts) does what the mouse does there.
//
// The Dashboard tab does the same for an Excel file: each sheet becomes a slide, drawn on a card beside the person (deck.ts).
// The globe and the dashboard are shown one at a time, and the hands go to one of them only: to the dashboard while it is
// showing or while the Dashboard tab is open (deck-gestures.ts: open, move with two fingers, resize with both hands pinched),
// otherwise to the globe. Each has its own HandRig; the other one is given no hands, so it cannot open, move or pick.
//
// The picture the person sees in Meet is a mirror of the video that is sent. The gestures work in what the person sees. So the
// globe is drawn in the video at the mirrored place, and turned the opposite way: it is a normal globe, and in the video it
// turns the way the hand moves (and in the person's own mirror too). Turning it the opposite way also reverses which longitude
// is in front for a given turn, which is why picking and facing a country go through `framePose` and `mirrorLon` below.

import { prepareCardCanvas } from './draw-card.ts';
import { Deck } from './deck.ts';
import { DeckGestures } from './deck-gestures.ts';
import type { DeckHands } from './deck-gestures.ts';
import { installCamera } from './camera.ts';
import type { Camera, Pipeline } from './camera.ts';
import { HandModel } from './hand-model.ts';
import { createPanel } from './panel.ts';
import type { PanelInfo } from './panel.ts';
import { factCard, allTitles, findCountry } from '../globe/facts.ts';
import type { FactCard } from '../globe/facts.ts';
import type { Country } from '../globe/geo.ts';
import { GestureMachine } from '../globe/gestures.ts';
import type { GlobeState } from '../globe/gestures.ts';
import { HandRig } from '../globe/hand-rig.ts';
import { drawHighlight } from '../globe/highlight.ts';
import { GlobeScene, textureWidthFor } from '../globe/scene.ts';
import { TapDetector } from '../globe/tap.ts';
import { lonLatAt } from '../globe/view.ts';
import type { Pose } from '../globe/view.ts';
import { getAtlas } from '../globe/world.ts';
import type { RawHandLike } from '../common/hand-input.ts';

const IDLE_SPIN = 0.1;
const OPEN_DIAMETER = 0.5;

(() => {
  const script = document.currentScript as HTMLScriptElement | null;
  const base = script?.dataset.base ?? '';
  /** Scripted hands can be fed in by the browser checks, but only when the script tag says so. The bookmark never does. */
  const test = script?.dataset.test === '1';
  const w = window as unknown as Record<string, unknown>;
  if (w.__handGlobe) {
    (w.__handGlobe as { show(): void }).show();
    return;
  }

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let aspect = 16 / 9;
  let rig = new HandRig(aspect, aspect);
  let deckRig = new HandRig(aspect, aspect);
  const deckHands = new DeckGestures();
  let deckHandMode: DeckHands['mode'] = 'off';
  /** What the last swipe did, said in the panel's status for a moment. */
  let turnText = '';
  let turnUntil = 0;
  const machine = new GestureMachine(aspect);
  machine.setIdleSpin(reduce ? 0 : IDLE_SPIN);
  const taps = new TapDetector();
  let state: GlobeState = machine.update(rig.frame(0));
  let selected: Country | null = null;
  let fact: FactCard | null = null;
  let slowTurn = !reduce;

  const deck = new Deck(() => refresh(), reduce);
  let processMs = 0;
  let lastPreview = 0;

  const model = new HandModel();
  let scene: GlobeScene | null = null;
  let sceneError = '';
  const sceneCanvas = document.createElement('canvas');
  let frames = 0;
  let detecting = false;
  let lastDetect = 0;
  let handsSeen = false;
  let handsAt = 0;

  /** Where the globe is in the video that is sent: at the mirrored place, turned the opposite way. */
  const framePose = (): Pose => ({ cx: aspect - state.center.x, cy: state.center.y, radius: state.diameter / 2, yaw: -state.yaw, tilt: state.tilt });
  /** The longitude to give the gestures so that, after the globe is turned the opposite way for the video, this longitude faces front. */
  const mirrorLon = (lon: number): number => -180 - lon;

  // ---------------------------------------------------------------- what is picked

  const atlas = getAtlas();
  function select(c: Country | null): void {
    selected = c;
    fact = c ? factCard(atlas, c) : null;
    if (c) {
      if (!state.visible) machine.show(undefined, OPEN_DIAMETER);
      machine.faceTo(mirrorLon(c.centre[0]), c.centre[1]);
    }
    machine.setPaused(c !== null);
    refresh();
  }

  // ---------------------------------------------------------------- every frame of the camera

  const camera: Camera = installCamera({
    changed: () => refresh(),
    frame: (p, frame) => process(p, frame),
  });

  /** Whether the hands go to the dashboard (it is showing, or its tab is open) rather than to the globe. */
  function handsToDeck(): boolean {
    return deck.visible || panel.tab() === 'dashboard';
  }

  function applyDeckHands(h: DeckHands): void {
    if (h.mode !== deckHandMode) {
      deckHandMode = h.mode;
      refresh(); // the panel says what the hands are doing, so a gesture that was not recognised can be told apart
    }
    if (h.open) {
      if (state.visible) {
        select(null);
        machine.hide(); // one at a time
      }
      deck.openAt(h.open.center, h.open.size);
      refresh();
    }
    if (h.center) deck.moveTo(h.center, false);
    if (h.size !== undefined) deck.setSize(h.size, false);
    if (h.turn) {
      if (h.turn > 0) deck.next();
      else deck.prev();
      const d = deck.info();
      turnText = `${h.turn > 0 ? 'Next' : 'Previous'} sheet: ${d.slides[d.index]?.name ?? ''}`;
      turnUntil = performance.now() + 1500;
      refresh();
      window.setTimeout(refresh, 1600);
    }
  }

  function tick(now: number): void {
    rig.tick(now);
    deckRig.tick(now);
    const fr = rig.frame(now);
    state = machine.update(fr);
    applyDeckHands(deckHands.update(deckRig.frame(now), deck.card()));
    const tap = taps.update(fr);
    if (tap && state.visible && !handsToDeck()) {
      const at = lonLatAt(framePose(), aspect - tap.x, tap.y);
      const hit = at ? atlas.at(at[0], at[1]) : null;
      if (hit || selected) select(hit && hit !== selected ? hit : null);
    }
  }

  function feed(hands: RawHandLike[]): void {
    const now = performance.now();
    // the hands go to one of the two only: the other is told there are none, so it cannot open, move or pick anything
    const toDeck = handsToDeck();
    rig.push(now, toDeck ? [] : hands);
    deckRig.push(now, toDeck ? hands : []);
    state = machine.update(rig.frame(now));
    applyDeckHands(deckHands.update(deckRig.frame(now), deck.card()));
    handsSeen = hands.length > 0;
    if (handsSeen) handsAt = now;
  }

  /** A small copy of the frame goes to the hand model, a few times a second (more while hands are in view), one at a time. */
  function maybeDetect(p: Pipeline, frame: VideoFrame, now: number): void {
    if (!model.ready || detecting || p !== camera.newest()) return;
    if (now - lastDetect < (now - handsAt < 1500 ? 66 : 200)) return;
    detecting = true;
    lastDetect = now;
    const copy = frame.clone();
    const scale = Math.min(1, 512 / frame.displayWidth);
    createImageBitmap(copy, { resizeWidth: Math.round(frame.displayWidth * scale), resizeHeight: Math.round(frame.displayHeight * scale), resizeQuality: 'low' })
      .then((bitmap) => {
        try {
          const hands = model.detect(bitmap, performance.now());
          if (!test) feed(hands); // with scripted hands in a test, the camera's own (empty) results would wipe them out
        } catch (error) {
          console.warn('[Hand globe] Hand detection failed on a frame.', error);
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

  /** A small copy of what is sent, for the panel, a few times a second while the panel is open. */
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
      deckRig = new HandRig(aspect, aspect);
      machine.setAspect(aspect);
      scene?.resize(width, height, 1);
    }
    const now = performance.now();
    tick(now);
    maybeDetect(p, frame, now);
    const globeDrawing = !!scene && (state.visible || scene.isFading(false));
    const deckDrawing = deck.drawing();
    if (!globeDrawing && !deckDrawing) {
      preview(frame, now);
      return frame; // nothing to draw: the frame goes through untouched
    }

    if (!p.canvas || p.canvas.width !== width || p.canvas.height !== height) {
      p.canvas = new OffscreenCanvas(width, height);
      p.ctx = p.canvas.getContext('2d', { alpha: false });
      scene?.resize(width, height, 1);
    }
    const ctx = p.ctx!;
    ctx.drawImage(frame, 0, 0, width, height);

    if (globeDrawing && scene) {
      // The globe is where the person's hands are in the mirror; the video is not mirrored, so it goes to the other side and turns the other way.
      const pose = framePose();
      const centre = { x: pose.cx, y: pose.cy };
      scene.render({ visible: state.visible, center: centre, diameter: state.diameter, yaw: pose.yaw, tilt: pose.tilt }, now);
      ctx.drawImage(sceneCanvas, 0, 0, width, height);
      if (state.visible && selected) {
        drawHighlight(ctx, pose, height, { selected, hover: null }, now, reduce);
        if (fact) prepareCardCanvas(ctx, fact, centre.x * height, centre.y * height, (state.diameter / 2) * height, width, height);
      }
    }
    if (deckDrawing) deck.draw(ctx, width, height, now);
    const out = new VideoFrame(p.canvas, { timestamp: frame.timestamp, alpha: 'discard' });
    frame.close();
    preview(p.canvas, now);
    return out;
  }

  // ---------------------------------------------------------------- the panel

  const panel = createPanel(
    {
      toggleGlobe: () => {
        if (state.visible) {
          select(null);
          machine.hide();
        } else {
          deck.hide(); // one at a time
          machine.show(undefined, OPEN_DIAMETER);
        }
        refresh();
      },
      pick: (text) => {
        const c = findCountry(atlas, text);
        if (c) select(c);
      },
      clear: () => select(null),
      size: (d) => machine.resizeTo(d),
      place: (where) => {
        machine.moveTo(aspect * (where === 'left' ? 0.22 : where === 'right' ? 0.78 : 0.5), 0.5);
      },
      slowTurn: (on) => {
        slowTurn = on;
        machine.setIdleSpin(on && !reduce ? IDLE_SPIN : 0);
      },
    },
    allTitles(atlas).map((x) => x.title),
    {
      openFile: (file) => {
        file.arrayBuffer().then(
          (b) => deck.open(new Uint8Array(b), file.name),
          () => deck.open(new Uint8Array(0), file.name),
        );
      },
      openSample: () => {
        fetch(base + 'sample-dashboard.xlsx')
          .then((r) => {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.arrayBuffer();
          })
          .then((b) => deck.open(new Uint8Array(b), 'Sample dashboard.xlsx'))
          .catch((e) => console.warn('[Hand globe] The sample dashboard could not be downloaded.', e));
      },
      toggle: () => {
        if (deck.visible) {
          deck.hide();
        } else {
          if (state.visible) {
            select(null);
            machine.hide(); // one at a time
          }
          deck.show();
        }
        refresh();
      },
      prev: () => deck.prev(),
      next: () => deck.next(),
      home: () => deck.home(),
      chart: (i) => deck.zoomToChart(i),
      zoomTo: (z) => deck.zoomTo(z),
      zoomBy: (f, at) => deck.zoomBy(f, at),
      centreOn: (x, y) => deck.centreOn(x, y),
      size: (s) => deck.setSize(s),
      place: (where) => deck.setPlace(where),
      dragBy: (dx, dy) => deck.dragBy(dx, dy),
      resizeBy: (f) => deck.resizeBy(f),
    },
  );

  function info(): PanelInfo {
    let status = 'Watching for hands';
    let stateName: PanelInfo['state'] = 'live';
    let hint = '';
    if (!camera.supported) {
      stateName = 'error';
      status = 'Not supported here';
      hint = "This browser cannot draw into Meet's video. Use a current version of Chrome or Edge.";
    } else if (sceneError) {
      stateName = 'error';
      status = "Can't draw the globe";
      hint = sceneError;
    } else if (!camera.newest()) {
      stateName = 'warn';
      status = 'Waiting for your camera';
      hint = "Turn your camera off and on once with Meet's camera button. The bookmark can only see a camera that Meet starts after it ran.";
    } else if (model.state === 'error') {
      stateName = 'error';
      status = "Hands are off";
      hint = `The hand model did not load (${model.error}). The buttons here still work.`;
    } else if (model.state !== 'ready') {
      stateName = 'busy';
      status = 'Loading the hand model…';
    } else if (deck.visible) {
      status = performance.now() < turnUntil ? turnText : deckHandMode === 'move' ? 'Moving the dashboard' : deckHandMode === 'resize' ? 'Resizing the dashboard' : 'Dashboard is on';
    } else if (deckHandMode === 'armed') {
      status = 'Pull your hands apart to open it';
    } else if (state.visible) {
      status = 'Globe is on';
    }
    return { state: stateName, status, hint, open: state.visible, size: state.diameter, slowTurn, fact, deck: deck.info() };
  }
  function refresh(): void {
    panel.update(info());
    panel.host.dataset.selected = selected?.name ?? '';
    panel.host.dataset.globe = state.visible ? 'open' : 'hidden';
  }
  window.setInterval(refresh, 700);
  refresh();

  // ---------------------------------------------------------------- start

  function buildScene(): void {
    try {
      scene = new GlobeScene(sceneCanvas, { textureWidth: textureWidthFor(0.95 * Math.min(1080, 720)) });
      scene.resize(Math.round(aspect * 720), 720, 1);
    } catch {
      sceneError = 'This browser could not start WebGL.';
    }
    refresh();
  }
  window.setTimeout(buildScene, 300);
  void model.load(base + 'vendor/', base + 'models/hand_landmarker.task').then(refresh);

  window.addEventListener('message', (e: MessageEvent) => {
    const data = e.data as { source?: string; hands?: RawHandLike[] } | null;
    if (test && e.source === window && data?.source === 'hand-globe-test' && Array.isArray(data.hands)) feed(data.hands);
  });
  if (test) {
    w.__handGlobeDebug = () => {
      const p = framePose();
      const d = deck.info();
      return {
        frames, visible: state.visible, mode: state.mode, yaw: state.yaw, aiming: state.aiming, selected: selected?.name ?? null, model: model.state, delegate: model.delegate, camera: !!camera.newest(), scene: !!scene, facing: lonLatAt(p, p.cx, p.cy),
        processMs, route: handsToDeck() ? 'dashboard' : 'globe', deckHands: deckHandMode, deck: { state: d.state, error: d.error, file: d.file, slides: d.slides.map((s) => s.name), charts: d.slides[d.index]?.charts.map((c) => c.label) ?? [], index: d.index, visible: d.visible, crop: d.crop, zoom: d.zoom, size: d.size, place: d.place, rendered: !!d.picture, thumbWidth: d.picture?.width ?? 0, card: deck.lastCard, skipped: d.skipped.map((k) => k.name) },
      };
    };
  }

  Object.defineProperty(window, '__handGlobe', { value: Object.freeze({ show: () => panel.setOpen(true) }) });
})();
