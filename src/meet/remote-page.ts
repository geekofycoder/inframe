// The page the phone opens for the phone remote: one HTML document with its style and script inline, served by remote-server.ts over
// the USB cable. It loads nothing from anywhere else and builds its screen with the DOM's own calls (no innerHTML, no eval). It shows
// the part of the slide that is in the video, and turns the fingers into messages for the tab (remote-gestures.ts has the finger
// maths; its source text is put into the page below, which is why that class may not use anything outside itself).
//
// Look: the dark of presentation mode's bars (#0e0f11), Meet's own greys, the panel's blue accent, one small number at the bottom.

import { Gestures } from './remote-gestures.ts';

const STYLE = `
html, body { margin: 0; height: 100%; overflow: hidden; background: #0e0f11; color: #e8eaed; font: 15px/1.4 "Google Sans", Roboto, system-ui, sans-serif; overscroll-behavior: none; }
html, body, #stage { touch-action: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
#stage { position: fixed; inset: 0; }
#view { position: absolute; overflow: hidden; }
#img { position: absolute; left: 0; top: 0; transform-origin: 0 0; max-width: none; transition: transform 140ms cubic-bezier(.23, 1, .32, 1); }
#dot { position: absolute; width: 30px; height: 30px; margin: -15px 0 0 -15px; border-radius: 50%; background: rgba(255, 38, 38, .55); border: 2px solid rgba(255, 255, 255, .9); pointer-events: none; }
#count { position: fixed; left: 50%; bottom: calc(14px + env(safe-area-inset-bottom)); transform: translateX(-50%); padding: 5px 12px; border-radius: 999px; background: rgba(43, 44, 48, .9); font-variant-numeric: tabular-nums; opacity: 0; transition: opacity 220ms ease-out; pointer-events: none; }
#count.on { opacity: 1; }
#msg { position: fixed; left: 24px; right: 24px; top: 50%; transform: translateY(-50%); text-align: center; color: #bdc1c6; pointer-events: none; }
#msg.low { top: auto; bottom: calc(60px + env(safe-area-inset-bottom)); transform: none; padding: 8px 14px; border-radius: 12px; background: rgba(43, 44, 48, .92); color: #e8eaed; }
[hidden] { display: none !important; }
@media (prefers-reduced-motion: reduce) { #img { transition: none; } #count { transition: none; } }
`;

/** The page's script. It uses `Gestures`, defined just before it from the class's own source. */
const SCRIPT = `
'use strict';
var $ = function (id) { return document.getElementById(id); };
var stage = $('stage'), view = $('view'), img = $('img'), dot = $('dot'), count = $('count'), msg = $('msg');
var info = null, shown = '', pending = '', ws = null, tries = 0, over = false, hinted = false, wake = null, countTimer = 0, msgTimer = 0, full = false;
var urls = new Map();
var g = new Gestures(emit);

function say(text, ms, low) {
  msg.textContent = text;
  msg.className = low ? 'low' : '';
  msg.hidden = !text;
  clearTimeout(msgTimer);
  if (text && ms) msgTimer = setTimeout(function () { msg.hidden = true; }, ms);
}

function layout() {
  var ready = info && shown === info.key && img.naturalWidth > 0;
  view.hidden = !ready;
  if (!ready) return;
  var c = info.crop, vw = innerWidth, vh = innerHeight;
  var s = Math.min(vw / c.w, vh / c.h);
  var fw = c.w * s, fh = c.h * s, fx = (vw - fw) / 2, fy = (vh - fh) / 2;
  view.style.left = fx + 'px'; view.style.top = fy + 'px'; view.style.width = fw + 'px'; view.style.height = fh + 'px';
  var k = s * info.w / img.naturalWidth;
  img.style.transform = 'translate(' + (-c.x * s) + 'px,' + (-c.y * s) + 'px) scale(' + k + ')';
  g.setView({ x: fx, y: fy, w: fw, h: fh });
}
img.addEventListener('load', layout);
addEventListener('resize', layout);

function showCount() {
  if (!info) return;
  count.textContent = info.n > 1 ? (info.i + 1) + ' / ' + info.n : info.name;
  count.className = 'on';
  clearTimeout(countTimer);
  countTimer = setTimeout(function () { count.className = ''; }, 1600);
}

function setPicture(key, bytes) {
  var url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
  urls.set(key, url);
  while (urls.size > 3) { var old = urls.keys().next().value; URL.revokeObjectURL(urls.get(old)); urls.delete(old); }
  if (info && info.key === key) { shown = key; img.src = url; }
}

function onMessage(e) {
  if (typeof e.data !== 'string') { if (pending) { setPicture(pending, e.data); pending = ''; } return; }
  var m;
  try { m = JSON.parse(e.data); } catch (x) { return; }
  if (m.t === 'view') {
    var changed = !info || info.i !== m.i || info.key !== m.key;
    info = { key: m.key, i: m.i, n: m.n, name: m.name, w: m.w, h: m.h, crop: m.crop, zoom: m.zoom };
    say('');
    if (urls.has(m.key) && shown !== m.key) { shown = m.key; img.src = urls.get(m.key); }
    layout();
    if (changed) showCount();
  } else if (m.t === 'pic') {
    pending = m.key;
  } else if (m.t === 'none') {
    info = null; shown = ''; layout(); say(m.say);
  }
}

function send(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }

// zooms and drags are merged and sent once a frame; one-off actions go at once (after what is waiting, so the order holds)
var qz = null, qp = null, ql = null, raf = 0;
function flush() {
  raf = 0;
  if (qz) { send({ t: 'zoom', f: qz.f, u: qz.u, v: qz.v }); qz = null; }
  if (qp) { send({ t: 'pan', du: qp.du, dv: qp.dv }); qp = null; }
  if (ql) { send(ql); ql = null; }
}
function later() { if (!raf) raf = requestAnimationFrame(flush); }
function emit(a) {
  if ((a.t === 'zoom' || a.t === 'pan') && info && !info.zoom) { say('Zoom works on whole slides, not on a saved part.', 1800, true); return; }
  if (a.t === 'zoom') { qz = { f: (qz ? qz.f : 1) * a.f, u: a.u, v: a.v }; later(); }
  else if (a.t === 'pan') { qp = { du: (qp ? qp.du : 0) + a.du, dv: (qp ? qp.dv : 0) + a.dv }; later(); }
  else if (a.t === 'laser') {
    ql = { t: 'laser', u: a.u, v: a.v, down: a.down }; later();
    var wasUp = !dot.hidden;
    dot.hidden = !a.down;
    if (a.down) {
      var r = view.getBoundingClientRect();
      dot.style.left = (r.left + a.u * r.width) + 'px'; dot.style.top = (r.top + a.v * r.height) + 'px';
      if (!wasUp && navigator.vibrate) { try { navigator.vibrate(12); } catch (x) {} }
    }
  } else { flush(); send(a); }
}

stage.addEventListener('pointerdown', function (e) {
  if (!full && document.documentElement.requestFullscreen) { full = true; try { document.documentElement.requestFullscreen().catch(function () {}); } catch (x) {} }
  try { stage.setPointerCapture(e.pointerId); } catch (x) {}
  g.down(e.pointerId, e.clientX, e.clientY, performance.now());
  e.preventDefault();
});
stage.addEventListener('pointermove', function (e) { g.move(e.pointerId, e.clientX, e.clientY, performance.now()); e.preventDefault(); });
stage.addEventListener('pointerup', function (e) { g.up(e.pointerId, performance.now()); e.preventDefault(); });
stage.addEventListener('pointercancel', function () { g.cancel(); dot.hidden = true; });
stage.addEventListener('contextmenu', function (e) { e.preventDefault(); });
setInterval(function () { g.due(performance.now()); }, 40);

function keepAwake() {
  if (!navigator.wakeLock || document.visibilityState !== 'visible') return;
  navigator.wakeLock.request('screen').then(function (l) { wake = l; }, function () {});
}
document.addEventListener('visibilitychange', keepAwake);

function connect() {
  if (over) return;
  var base = location.pathname.endsWith('/') ? location.pathname.slice(0, -1) : location.pathname;
  ws = new WebSocket('ws://' + location.host + base + '/ws');
  ws.binaryType = 'arraybuffer';
  ws.onopen = function () {
    tries = 0;
    say('');
    send({ t: 'hello' });
    keepAwake();
    if (!hinted) { hinted = true; say('Swipe: next slide. Pinch: zoom. Press and hold: point.', 4000, true); }
  };
  ws.onmessage = onMessage;
  ws.onclose = function (e) {
    ws = null; info = null; shown = ''; layout(); dot.hidden = true;
    if (e.code === 1001) { over = true; say('The remote was turned off in Meet. You can close this page.'); return; }
    if (++tries > 12) { over = true; say('Cannot reach the computer. Check the cable, then press Phone remote in Meet again.'); return; }
    say('Connecting…');
    setTimeout(connect, 1000);
  };
}
say('Connecting…');
connect();
`;

/** The whole page, as the text the phone is given. */
export function remotePage(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover"><meta name="theme-color" content="#0e0f11"><title>InFrame remote</title><style>${STYLE}</style></head>
<body><div id="stage"><div id="view" hidden><img id="img" alt=""></div><div id="dot" hidden></div></div><div id="count"></div><div id="msg" hidden></div>
<script>var Gestures = ${String(Gestures)};
${SCRIPT}</script></body></html>
`;
}
