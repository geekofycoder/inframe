// Checks of the Google Meet part, in Chrome with its test camera, against a stand-in for Meet that sends the same two security
// policies Meet sends (a script-src with a nonce and 'strict-dynamic', and require-trusted-types-for 'script', as fetched from
// https://meet.google.com/ on 3 December 2026). The real bookmark code runs on it. What it shows: the Meet script loads under
// those rules, the camera Meet asks for is replaced, MediaPipe loads on the page's own thread, and the globe, the picked country,
// its card and the hands all reach the video that is sent.
//
// It cannot show that it works on Meet itself, which needs a signed-in call. Run: npm run test:meet (npm run build first).
// SITE_URL runs it against a published copy. SHOTS saves screenshots. CHROME is the path to Chrome.
import { chromium } from 'playwright-core';
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
if (!process.env.SITE_URL && !existsSync(join(DIST, 'meet.js'))) {
  console.error('There is no build yet. Run `npm run build` first.');
  process.exit(1);
}
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const { bookmarkletCode } = await import(new URL('../src/bookmarklet.ts', import.meta.url).href);
const { poseHand } = await import(new URL('../src/globe/synthetic.ts', import.meta.url).href);
const { DECK_TUNING } = await import(new URL('../src/meet/deck-gestures.ts', import.meta.url).href);
const { buildAtlas } = await import(new URL('../src/globe/geo.ts', import.meta.url).href);
const atlas = buildAtlas(JSON.parse(readFileSync(new URL('../node_modules/world-atlas/countries-50m.json', import.meta.url), 'utf8')));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.task': 'application/octet-stream' };
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

// The site the bookmark loads from. Another address from the "Meet" page, so these are cross-origin downloads, as on Meet.
const site = http.createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  try {
    const body = readFileSync(join(DIST, path.slice(1)));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'access-control-allow-origin': '*' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'access-control-allow-origin': '*' });
    res.end('not found');
  }
});
// The stand-in for Meet: Meet's two policies with a fresh nonce, a video element, and a script that asks for the camera when told.
const meet = http.createServer((req, res) => {
  const nonce = 'N' + Math.random().toString(36).slice(2);
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('content-security-policy', [`script-src 'nonce-${nonce}' 'unsafe-inline' 'unsafe-eval' 'strict-dynamic' https: http:;object-src 'none';base-uri 'self'`, `require-trusted-types-for 'script'`]);
  res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Meet stand-in</title></head><body style="margin:0;background:#202124"><video id="v" autoplay muted playsinline style="width:640px;height:480px"></video><script nonce="${nonce}">
    window.cam = async () => { const s = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } }); window.stream = s; v.srcObject = s; await v.play(); return s.getVideoTracks()[0].constructor.name; };
    window.camOff = () => { window.stream.getTracks().forEach((t) => t.stop()); v.srcObject = null; };
    window.sample = () => { const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; const x = c.getContext('2d'); x.drawImage(v, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data; let blue = 0, sx = 0, dark = 0;
      for (let i = 0; i < d.length; i += 4) { const r = d[i], g = d[i + 1], b = d[i + 2]; if (b > r + 25 && b > g + 10 && b > 60) { blue++; sx += (i / 4) % c.width; } if (r < 32 && g < 36 && b < 42) dark++; }
      return { w: c.width, h: c.height, blue, cx: blue ? sx / blue : null, dark }; };
  </script></body></html>`);
});
const sitePort = await listen(site);
const meetPort = await listen(meet);
const SITE = (process.env.SITE_URL ?? `http://localhost:${sitePort}`).replace(/\/$/, '');
const MEET = `http://meetlike.localhost:${meetPort}/`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
};
const waitFor = (p, fn, arg, timeout = 30000) => p.waitForFunction(fn, arg, { timeout, polling: 100 }).then(() => true, () => false);

try {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 }, permissions: ['camera'] });
  const p = await ctx.newPage();
  const problems = [];
  p.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  p.on('console', (m) => {
    const t = m.text();
    if (/TrustedScript|TrustedHTML|requires 'Trusted|Refused to|Content Security Policy|\[Hand globe\]/.test(t)) problems.push(`${m.type()}: ${t}`);
  });
  await p.goto(MEET);

  const panelText = () => p.evaluate(() => document.getElementById('hand-globe-panel')?.shadowRoot?.querySelector('.panel')?.textContent ?? '');
  const panelState = () => p.evaluate(() => document.getElementById('hand-globe-panel')?.shadowRoot?.querySelector('.panel')?.dataset.state ?? '');
  const debug = () => p.evaluate(() => window.__handGlobeDebug?.() ?? null);
  const inPanel = (fn, arg) => p.evaluate(fn, arg);
  const shot = async (name) => {
    if (SHOTS) await p.screenshot({ path: join(SHOTS, `${name}.png`) });
  };

  // ---- the bookmark on Meet
  const code = bookmarkletCode(`${SITE}/overlay.html`, { meetHosts: ['meetlike.localhost'], test: true });
  await p.evaluate(code);
  check('meet: the bookmark adds a panel, and no frame over the page', await waitFor(p, () => !!document.getElementById('hand-globe-panel')) && !(await p.evaluate(() => document.getElementById('hand-globe-frame'))));
  check('meet: the script loaded under the two policies Meet sends (a nonce with strict-dynamic, and Trusted Types)', !!(await debug()), JSON.stringify(await debug()));
  check('meet: before the camera, the panel says it is waiting for it and says what to do', (await panelState()) === 'warn' && /off and on once/.test(await panelText()), await panelText());
  await p.evaluate(code);
  check('meet: clicking the bookmark again does not add a second panel', (await p.locator('#hand-globe-panel').count()) === 1);

  // ---- moving the panel, as in Gesture Reactions for Meet: drag the title bar, click it to fold the panel, arrow keys nudge it
  const box = () => p.evaluate(() => { const c = document.getElementById('hand-globe-panel').shadowRoot.querySelector('.panel'); const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, closed: c.classList.contains('closed') }; });
  const headAt = () => p.evaluate(() => { const r = document.getElementById('hand-globe-panel').shadowRoot.querySelector('.head').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; });
  const dragBy = async (dx, dy) => {
    const h = await headAt();
    await p.mouse.move(h.x, h.y);
    await p.mouse.down();
    for (let i = 1; i <= 8; i++) await p.mouse.move(h.x + (dx * i) / 8, h.y + (dy * i) / 8);
    await p.mouse.up();
    await p.waitForTimeout(100);
  };
  const first = await box();
  await dragBy(300, 200);
  const dragged = await box();
  check('panel: dragging the title bar moves the panel by the distance dragged, and does not fold it', Math.abs(dragged.x - first.x - 300) <= 1 && Math.abs(dragged.y - first.y - 200) <= 1 && !dragged.closed, `from ${Math.round(first.x)},${Math.round(first.y)} to ${Math.round(dragged.x)},${Math.round(dragged.y)}`);
  check('panel: and the spot is remembered', (await p.evaluate(() => localStorage.getItem('hand-globe:panel-position'))) === JSON.stringify({ x: Math.round(dragged.x), y: Math.round(dragged.y) }));
  const hd = await headAt();
  await p.mouse.click(hd.x, hd.y);
  check('panel: a click on the title bar (no drag) folds the panel up, and another opens it', (await box()).closed === true && (await (async () => { const h2 = await headAt(); await p.mouse.click(h2.x, h2.y); return (await box()).closed === false; })()));
  await dragBy(3000, 3000);
  const far = await box();
  check('panel: dragged far past the edge, it stays inside the window', far.x + far.w <= 1000 - 8 + 1 && far.y + far.h <= 760 - 8 + 1 && far.x >= 7 && far.y >= 7, `at ${Math.round(far.x)},${Math.round(far.y)}, ${Math.round(far.w)}x${Math.round(far.h)}`);
  await p.evaluate(() => document.getElementById('hand-globe-panel').shadowRoot.querySelector('.head').focus());
  const k0 = await box();
  await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('Shift+ArrowUp');
  const k1 = await box();
  check('panel: with the title bar focused, the arrow keys move it by 16 pixels (60 with Shift)', Math.abs(k1.x - (k0.x - 32)) <= 1 && Math.abs(k1.y - (k0.y - 60)) <= 1, `${Math.round(k1.x - k0.x)}, ${Math.round(k1.y - k0.y)}`);
  await dragBy(-3000, -3000);
  const topLeft = await box();
  check('panel: and it can be put back at the top left', topLeft.x <= 9 && topLeft.y <= 9);
  await dragBy(220, 120); // somewhere recognisable, which the reload at the end looks for
  const placed = await box();

  // ---- the camera
  const trackClass = await p.evaluate(() => window.cam());
  check('meet: the camera Meet gets is a stand-in track, which the page cannot tell from a camera by what it does', trackClass === 'MediaStreamTrackGenerator');
  const playing = await waitFor(p, () => document.getElementById('v').videoWidth > 0 && document.getElementById('v').readyState >= 2);
  check('meet: the video plays, through the stand-in', playing);
  check('meet: the panel sees the camera', await waitFor(p, () => (document.getElementById('hand-globe-panel')?.shadowRoot?.querySelector('.panel')?.textContent ?? '').includes('Loading the hand model') || (document.getElementById('hand-globe-panel')?.shadowRoot?.querySelector('.panel')?.textContent ?? '').includes('Watching for hands')));
  check('meet: MediaPipe loads on the page\'s own thread under those rules (no worker, no script tag), and the hand model starts', await waitFor(p, () => window.__handGlobeDebug?.().model === 'ready', null, 90000), JSON.stringify(await debug()));
  check('meet: the panel then says it is watching for hands', await waitFor(p, () => (document.getElementById('hand-globe-panel')?.shadowRoot?.querySelector('.panel')?.textContent ?? '').includes('Watching for hands')) && (await panelState()) === 'live');
  check('meet: frames are going through it', await waitFor(p, () => window.__handGlobeDebug?.().frames > 10));
  await waitFor(p, () => window.__handGlobeDebug?.().scene === true);

  // ---- the globe in the video
  const before = await p.evaluate(() => window.sample());
  check('meet: with the globe closed, the video is just the camera: nothing blue in it', before.blue < 50, `${before.w}x${before.h}, ${before.blue} blue pixels`);
  await shot('meet-closed');
  await p.evaluate(() => document.getElementById('hand-globe-panel').shadowRoot.querySelector('.main').click());
  check('meet: the panel button opens the globe', await waitFor(p, () => window.__handGlobeDebug?.().visible === true));
  await p.waitForTimeout(1500);
  const open = await p.evaluate(() => window.sample());
  check('meet: and the globe is in the video that is sent', open.blue > 20000, `${open.blue} blue pixels of ${open.w}x${open.h}`);
  await shot('meet-open');

  // The video that is sent is not mirrored, and the person sees a mirror of it. A globe placed on the left of the person's own
  // picture is therefore on the right of the video.
  const place = async (where) => {
    await p.evaluate((w) => [...document.getElementById('hand-globe-panel').shadowRoot.querySelectorAll('.row .small')].find((b) => b.textContent === w).click(), where);
    await p.waitForTimeout(600);
    return p.evaluate(() => window.sample());
  };
  const left = await place('Left');
  const right = await place('Right');
  check('meet: "Left" (as the person sees themselves) puts the globe on the right of the video that is sent, and "Right" on the left', left.cx > left.w / 2 + 100 && right.cx < right.w / 2 - 100, `left -> x ${Math.round(left.cx)}, right -> x ${Math.round(right.cx)} of ${left.w}`);
  await place('Centre');

  // ---- a country, from the panel
  await p.evaluate(() => {
    const root = document.getElementById('hand-globe-panel').shadowRoot;
    const i = root.querySelector('input:not([type])');
    i.value = 'Brazil';
    i.dispatchEvent(new Event('change'));
  });
  check('meet: typing a country in the panel picks it, and the panel shows its facts in readable form', await waitFor(p, () => window.__handGlobeDebug?.().selected === 'Brazil') && /Brasília/.test(await panelText()) && /One of the 5 largest countries/.test(await panelText()), (await panelText()).slice(0, 120));
  const want = atlas.byName.get('Brazil').centre;
  check("meet: the globe turns to face the country, in the video: the longitude and latitude at the middle of the globe, as the video shows it, are Brazil's own", await waitFor(p, (w) => { const f = window.__handGlobeDebug?.().facing; return !!f && Math.abs(f[0] - w[0]) < 0.5 && Math.abs(f[1] - w[1]) < 0.5; }, want, 8000), `${(await debug()).facing.map((x) => x.toFixed(1))} against ${want.map((x) => x.toFixed(1))}`);
  await p.waitForTimeout(800);
  const picked = await p.evaluate(() => window.sample());
  check("meet: and its card is drawn in the video, beside the globe (a dark panel that Earth's colours do not make)", picked.dark > open.dark + 15000, `${open.dark} -> ${picked.dark} dark pixels`);
  await shot('meet-selected');
  await p.evaluate(() => [...document.getElementById('hand-globe-panel').shadowRoot.querySelectorAll('button')].find((b) => b.textContent === 'Clear').click());
  check('meet: Clear puts the country away', await waitFor(p, () => window.__handGlobeDebug?.().selected === null));

  // ---- hands: the same gestures as on the page bookmark
  await p.evaluate(() => document.getElementById('hand-globe-panel').shadowRoot.querySelector('.main').click()); // hide it
  await waitFor(p, () => window.__handGlobeDebug?.().visible === false);
  const aspect = await p.evaluate(() => document.getElementById('v').videoWidth / document.getElementById('v').videoHeight);
  const M = aspect / 2;
  const K = (t, pose, x, y) => ({ t, pose, x, y });
  const L = [K(0, 'open', -0.6, 0.8), K(0.4, 'open', -0.6, 0.8), K(0.9, 'open', -0.06, 0.5), K(1.0, 'pinch', -0.05, 0.5), K(2.0, 'pinch', -0.05, 0.5), K(2.9, 'pinch', -0.3, 0.5)];
  const R = [K(0, 'open', 0.6, 0.8), K(0.4, 'open', 0.6, 0.8), K(0.9, 'open', 0.06, 0.5), K(1.0, 'pinch', 0.05, 0.5), K(2.0, 'pinch', 0.05, 0.5), K(2.9, 'pinch', 0.3, 0.5)];
  const at = (keys, t) => {
    let i = -1;
    keys.forEach((k, n) => k.t <= t && (i = n));
    if (i < 0) return null;
    const a = keys[i];
    const b = keys[i + 1];
    if (!b || b.pose !== a.pose) return a;
    const u = (t - a.t) / (b.t - a.t);
    return { ...a, x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, gap: a.gap !== undefined && b.gap !== undefined ? a.gap + (b.gap - a.gap) * u : a.gap };
  };
  for (let t = 0; t <= 3.4; t += 0.066) {
    const hands = [];
    for (const [label, keys] of [['Left', L], ['Right', R]]) {
      const k = at(keys, t);
      if (k) hands.push(poseHand(k.pose, { x: M + k.x, y: k.y }, label, aspect));
    }
    await p.evaluate((h) => window.postMessage({ source: 'hand-globe-test', hands: h }, '*'), hands);
    await p.waitForTimeout(55);
  }
  check('meet: pinching with both hands together and pulling them apart opens the globe, as on the page bookmark', await waitFor(p, () => window.__handGlobeDebug?.().visible === true), JSON.stringify(await debug()));
  await p.waitForTimeout(800);
  const byHands = await p.evaluate(() => window.sample());
  check('meet: and it is in the video', byHands.blue > 15000, `${byHands.blue} blue pixels`);
  await shot('meet-hands');

  // ---- the dashboard: an Excel file as slides in the video
  const dbg = async () => (await debug()).deck;
  const tab = (name) => p.evaluate((n) => [...document.getElementById('hand-globe-panel').shadowRoot.querySelectorAll('.tab')].find((b) => b.textContent === n).click(), name);
  const inPane = (fn, arg) => p.evaluate(fn, arg);
  const clickIn = (pane, text) => p.evaluate(([pn, t]) => [...document.getElementById('hand-globe-panel').shadowRoot.querySelectorAll(`#pane-${pn} button`)].find((b) => b.textContent === t)?.click(), [pane, text]);
  // pixels of the sent video inside a rectangle: how many are light (paper), navy (the sample's title band), and where its blue logo is
  const region = (r) => p.evaluate((r) => {
    const v = document.getElementById('v');
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const x = c.getContext('2d');
    x.drawImage(v, 0, 0);
    const X = Math.max(0, Math.round(r.x)), Y = Math.max(0, Math.round(r.y)), W = Math.min(c.width - X, Math.round(r.w)), H = Math.min(c.height - Y, Math.round(r.h));
    const d = x.getImageData(X, Y, W, H).data;
    let light = 0, navy = 0, logo = 0, logoX = 0, green = 0, orange = 0;
    for (let i = 0; i < d.length; i += 4) {
      const R = d[i], G = d[i + 1], B = d[i + 2];
      if (R > 225 && G > 225 && B > 225) light++;
      if (Math.abs(R - 31) < 16 && Math.abs(G - 42) < 16 && Math.abs(B - 68) < 18) navy++;
      if (Math.abs(R - 47) < 30 && Math.abs(G - 111) < 30 && Math.abs(B - 222) < 30) { logo++; logoX += ((i / 4) % W) / W; }
      if (Math.abs(R - 30) < 26 && Math.abs(G - 142) < 26 && Math.abs(B - 90) < 26) green++;
      if (Math.abs(R - 242) < 26 && Math.abs(G - 169) < 30 && Math.abs(B - 59) < 30) orange++;
    }
    const n = d.length / 4;
    return { n, light: light / n, navy, logo, logoX: logo ? logoX / logo : null, green, orange, w: c.width, h: c.height };
  }, r);

  await tab('Dashboard');
  check('dashboard: the Dashboard tab shows a place to drop an Excel file, with a sample to try', await inPane(() => { const r = document.getElementById('hand-globe-panel').shadowRoot; return !r.querySelector('#pane-dashboard').hidden && r.querySelector('#pane-globe').hidden && !r.querySelector('.drop').hidden && /Drop an Excel file here/.test(r.querySelector('.drop').textContent); }));
  await clickIn('dashboard', 'Try the sample');
  check('dashboard: "Try the sample" downloads the sample workbook and makes one slide per visible sheet; the hidden sheet is left out', await waitFor(p, () => window.__handGlobeDebug?.().deck.state === 'ready' && window.__handGlobeDebug().deck.rendered), JSON.stringify(await dbg()));
  const d0 = await dbg();
  check('dashboard: the slides are the sheets in Excel\'s order (Dashboard, Regions, Monthly, and the chart sheet), and the hidden sheet is named as left out', JSON.stringify(d0.slides) === JSON.stringify(['Dashboard', 'Regions', 'Monthly', 'Revenue trend']) && JSON.stringify(d0.skipped) === JSON.stringify(['Lists']), `${d0.slides} / ${d0.skipped}`);
  check('dashboard: each chart can be zoomed to, named by the heading above it on the sheet', JSON.stringify(d0.charts) === JSON.stringify(['Revenue and margin by month', 'Revenue by region, Q3', 'Top products by revenue, Q3', 'New and returning customers']), JSON.stringify(d0.charts));
  check('dashboard: the panel shows the sheet as a thumbnail (it is not blank)', await inPane(() => { const c = document.getElementById('hand-globe-panel').shadowRoot.querySelector('.thumb'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let navy = 0; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 31) < 16 && Math.abs(d[i + 1] - 42) < 16 && Math.abs(d[i + 2] - 68) < 18) navy++; return c.width > 100 && navy > 200; }));

  check('dashboard: the thumbnail is drawn from the small copy of the sheet (at most 800 pixels wide), not the full-size picture, which cost about 12 ms on the thread that reads the hands', d0.rendered && (await dbg()).thumbWidth > 100 && (await dbg()).thumbWidth <= 800, `${(await dbg()).thumbWidth} px wide`);
  const globeWasOpen = (await debug()).visible;
  await clickIn('dashboard', 'Show dashboard in my video');
  check('dashboard: "Show" puts it in the video, and puts the globe away (one at a time)', globeWasOpen && (await waitFor(p, () => window.__handGlobeDebug?.().deck.visible && window.__handGlobeDebug().visible === false && !!window.__handGlobeDebug().deck.card)));
  await p.waitForTimeout(900);
  let d1 = await dbg();
  let card = d1.card;
  const inCard = await region({ x: card.x + 4, y: card.y + 4, w: card.w - 8, h: card.h - 8 });
  check('dashboard: the card is in the sent video: mostly paper-light, with the sample\'s navy title band', inCard.light > 0.45 && inCard.navy > 1500, `light ${(inCard.light * 100).toFixed(0)}%, navy ${inCard.navy} px, card ${Math.round(card.x)},${Math.round(card.y)} ${Math.round(card.w)}x${Math.round(card.h)} of ${inCard.w}x${inCard.h}`);
  check('dashboard: and its shape is the sheet\'s (1118 x 956 pixels in Excel)', Math.abs(card.w / card.h - 1118 / 956) < 0.02, (card.w / card.h).toFixed(3));
  // The sent video is not mirrored, so the sheet must read the right way in it: the logo sits at the right end of the title band, as in Excel.
  const band = await region({ x: card.x, y: card.y, w: card.w, h: card.h * 0.12 });
  check('dashboard: the sheet is the right way round in the sent video (the logo is at the right of the title band, as in Excel)', band.logo > 100 && band.logoX > 0.8, `logo ${band.logo} px at ${band.logoX?.toFixed(2)} of the width`);
  check('dashboard: "Right" (the default, as the person sees themselves) puts it on the left of the sent video', card.x < inCard.w * 0.1 && card.x + card.w < inCard.w * 0.75, `x ${Math.round(card.x)}..${Math.round(card.x + card.w)}`);
  await shot('meet-dashboard');

  // the "What others see" preview in the panel shows the same thing
  await p.waitForTimeout(400);
  check('dashboard: the panel\'s "What others see" shows the sent video, card included, the right way round', await inPane(() => { const c = document.getElementById('hand-globe-panel').shadowRoot.querySelector('.preview'); const d = c.getContext('2d').getImageData(0, 0, c.width / 2, c.height).data; let navy = 0; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 31) < 16 && Math.abs(d[i + 1] - 42) < 16 && Math.abs(d[i + 2] - 68) < 18) navy++; return navy > 40; }));

  // next and previous sheet
  await clickIn('dashboard', '›');
  await p.waitForTimeout(700);
  d1 = await dbg();
  check('dashboard: › goes to the next sheet, and the card takes that sheet\'s shape (Regions, 777 x 600)', d1.index === 1 && Math.abs(d1.card.w / d1.card.h - 777 / 600) < 0.02, `index ${d1.index}, ${(d1.card.w / d1.card.h).toFixed(3)}`);
  await clickIn('dashboard', '‹');
  await clickIn('dashboard', '‹');
  check('dashboard: ‹ goes back, and from the first sheet it goes round to the last', (await dbg()).index === 3);
  await p.evaluate(() => document.getElementById('hand-globe-panel').shadowRoot.querySelector('.thumb').focus());
  await p.keyboard.press('ArrowRight');
  check('dashboard: with the thumbnail focused, the arrow keys change sheet too (and Meet does not get them)', (await dbg()).index === 0);
  await shot('meet-dashboard-first');

  // zoom to a chart
  await clickIn('dashboard', 'Revenue by region, Q3');
  await p.waitForTimeout(900);
  d1 = await dbg();
  card = d1.card;
  const dough = await region({ x: card.x, y: card.y, w: card.w, h: card.h });
  // the doughnut is at 595,260 and 470 x 288 on the sheet, under its heading in row 9 (which starts at y 240)
  check('dashboard: a chart\'s button zooms the card to that chart and its heading: the doughnut\'s green and orange fill the card', d1.crop.x <= 595 && d1.crop.y <= 240 && d1.crop.x + d1.crop.w >= 595 + 470 && d1.crop.y + d1.crop.h >= 260 + 288 && d1.crop.w < 560 && Math.abs(card.w / card.h - d1.crop.w / d1.crop.h) < 0.02 && dough.green > 3000 && dough.orange > 1500 && dough.navy < 2000, `crop ${JSON.stringify(d1.crop)}, green ${dough.green}, orange ${dough.orange}, navy ${dough.navy}, zoom ${d1.zoom.toFixed(2)}`);
  await shot('meet-dashboard-chart');
  await clickIn('dashboard', 'Whole sheet');
  check('dashboard: "Whole sheet" goes back to all of it', Math.abs((await dbg()).zoom - 1) < 0.001);

  // the zoom slider, and dragging and scrolling on the thumbnail
  await p.evaluate(() => { const r = [...document.getElementById('hand-globe-panel').shadowRoot.querySelectorAll('#pane-dashboard input[type="range"]')][0]; r.value = '3'; r.dispatchEvent(new Event('input', { bubbles: true })); });
  d1 = await dbg();
  check('dashboard: the zoom slider zooms in about the middle (3x: a third of the width, centred)', Math.abs(d1.crop.w - 1118 / 3) < 1 && Math.abs(d1.crop.x + d1.crop.w / 2 - 559) < 1, JSON.stringify(d1.crop));
  const thumbBox = await p.evaluate(() => { const r = document.getElementById('hand-globe-panel').shadowRoot.querySelector('.thumb').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const tcx = thumbBox.x + thumbBox.w / 2;
  const tcy = thumbBox.y + thumbBox.h / 2;
  await p.mouse.move(tcx, tcy);
  await p.mouse.down();
  for (let i = 1; i <= 6; i++) await p.mouse.move(tcx - (thumbBox.w * 0.25 * i) / 6, tcy - (thumbBox.h * 0.2 * i) / 6);
  await p.mouse.up();
  const d2 = await dbg();
  check('dashboard: dragging the box on the thumbnail moves the part shown (up and left here)', d2.crop.x < d1.crop.x - 100 && d2.crop.y < d1.crop.y - 50 && Math.abs(d2.crop.w - d1.crop.w) < 1, `${Math.round(d1.crop.x)},${Math.round(d1.crop.y)} -> ${Math.round(d2.crop.x)},${Math.round(d2.crop.y)}`);
  await p.mouse.move(tcx, tcy);
  await p.mouse.wheel(0, 300);
  await p.waitForTimeout(100);
  check('dashboard: scrolling on the thumbnail zooms (scrolling down zooms out)', (await dbg()).zoom < d2.zoom - 0.3, `${d2.zoom.toFixed(2)} -> ${(await dbg()).zoom.toFixed(2)}`);
  await clickIn('dashboard', 'Whole sheet');

  // size and place
  await p.evaluate(() => { const r = [...document.getElementById('hand-globe-panel').shadowRoot.querySelectorAll('#pane-dashboard input[type="range"]')][1]; r.value = '0.5'; r.dispatchEvent(new Event('input', { bubbles: true })); });
  await clickIn('dashboard', 'Left');
  await p.waitForTimeout(500);
  card = (await dbg()).card;
  check('dashboard: Size sets the card\'s height (half the frame here), and "Left" puts it on the right of the sent video', Math.abs(card.h - inCard.h * 0.5) < 2 && card.x > inCard.w * 0.5, `h ${Math.round(card.h)} of ${inCard.h}, x ${Math.round(card.x)}`);
  await clickIn('dashboard', 'Right');

  // ---- the dashboard with the hands: open, move with two fingers, resize with both hands pinched; the globe stays out of it
  // Scripted hands in the gestures' own units (picture heights, x mirrored as the person sees themselves).
  const play = async (left, right, seconds) => {
    for (let t = 0; t <= seconds; t += 0.066) {
      const hands = [];
      for (const [label, keys] of [['Left', left], ['Right', right]]) {
        const k = at(keys, t);
        if (k) hands.push(poseHand(k.pose, { x: k.x, y: k.y }, label, aspect, { gap: k.gap }));
      }
      await p.evaluate((h) => window.postMessage({ source: 'hand-globe-test', hands: h }, '*'), hands);
      await p.waitForTimeout(55);
    }
  };
  const mid = (c) => ({ x: c.x + c.w / 2, y: c.y + c.h / 2 });
  let sawGlobe = false;
  const watchGlobe = setInterval(async () => { try { if ((await debug())?.visible) sawGlobe = true; } catch {} }, 150);

  const sizeBeforeHide = (await dbg()).size;
  await clickIn('dashboard', 'Hide dashboard');
  await waitFor(p, () => window.__handGlobeDebug?.().deck.visible === false && window.__handGlobeDebug().deck.card === null);
  check('dashboard hands: with the Dashboard tab open, the hands go to the dashboard, not to the globe', (await debug()).route === 'dashboard');
  // open it with the hands to the person's left of the middle (x mirrored): it must open between them
  const OX = M - 0.35;
  const OL = [K(0, 'open', OX - 0.5, 0.8), K(0.4, 'open', OX - 0.5, 0.8), K(0.9, 'open', OX - 0.05, 0.5), K(1.0, 'pinch', OX - 0.05, 0.5), K(2.0, 'pinch', OX - 0.05, 0.5), K(2.9, 'pinch', OX - 0.3, 0.5)];
  const OR = [K(0, 'open', OX + 0.5, 0.8), K(0.4, 'open', OX + 0.5, 0.8), K(0.9, 'open', OX + 0.05, 0.5), K(1.0, 'pinch', OX + 0.05, 0.5), K(2.0, 'pinch', OX + 0.05, 0.5), K(2.9, 'pinch', OX + 0.3, 0.5)];
  await play(OL, OR, 3.4);
  await p.waitForTimeout(700);
  let dh = await dbg();
  const frameH = inCard.h;
  const wantX = (aspect - OX) * frameH; // the sent video is not mirrored
  check('dashboard hands: pinching with both hands together and pulling apart opens the dashboard between the hands (on the other side in the sent video)', dh.visible && !!dh.card && Math.abs(mid(dh.card).x - wantX) < 40 && Math.abs(mid(dh.card).y - 0.5 * frameH) < 30, dh.card ? `middle ${Math.round(mid(dh.card).x)},${Math.round(mid(dh.card).y)}; hands' middle in the video ${Math.round(wantX)},${0.5 * frameH}` : 'not open');
  check('dashboard hands: and it opens at the size it had before (two hands only open it)', Math.abs(dh.size - sizeBeforeHide) < 0.001, `${sizeBeforeHide.toFixed(2)} -> ${dh.size.toFixed(2)}`);
  await shot('meet-dashboard-hands-open');

  // two fingers up on the left hand: the card follows the hand
  const before2 = mid((await dbg()).card);
  const TX = M - 0.2;
  // Real tracking flickers: three single readings in the middle of the move lose the two-finger pose for an instant. The card must
  // still arrive the full distance (it holds still through a flicker and carries on from the same grab).
  const along = (t) => ({ x: TX + 0.3 * Math.min(1, Math.max(0, (t - 0.6) / 1.0)), y: 0.55 - 0.1 * Math.min(1, Math.max(0, (t - 0.6) / 1.0)) });
  const moveKeys = [K(0, 'two', TX, 0.55), K(0.6, 'two', TX, 0.55)];
  for (const f of [0.92, 1.12, 1.32]) {
    const a = along(f - 0.04), b = along(f), c = along(f + 0.06);
    moveKeys.push(K(f - 0.04, 'two', a.x, a.y), K(f, 'open', b.x, b.y), K(f + 0.06, 'two', c.x, c.y));
  }
  moveKeys.push(K(1.6, 'two', TX + 0.3, 0.45), K(2.2, 'two', TX + 0.3, 0.45));
  await play(moveKeys, [], 2.4);
  check('dashboard hands: while two fingers hold it, the panel says "Moving the dashboard"', await waitFor(p, () => (document.getElementById('hand-globe-panel')?.shadowRoot?.querySelector('.status-text')?.textContent ?? '') === 'Moving the dashboard', null, 2000), (await debug()).deckHands);
  await play([K(0, 'open', TX + 0.3, 0.45), K(0.5, 'open', TX + 0.3, 0.45)], [], 0.6); // fingers down: let go
  await p.waitForTimeout(500);
  dh = await dbg();
  const after2 = mid(dh.card);
  check('dashboard hands: two fingers up and moving the hand moves the card as far as the hand moved, through three one-reading flickers of the pose (0.3 across is 216 px the other way in the sent video, 0.1 up is 72 px up)', Math.abs(after2.x - before2.x + 0.3 * frameH) < 10 && Math.abs(after2.y - before2.y + 0.1 * frameH) < 10, `moved ${Math.round(after2.x - before2.x)}, ${Math.round(after2.y - before2.y)}`);
  check('dashboard hands: once moved by hand, it is no longer pinned to Left, Centre or Right', dh.place === null);

  // both hands pinched and spread, with the card showing: nothing happens to it (two hands only open it)
  const size0 = dh.size;
  const before3 = mid(dh.card);
  const PX = M;
  await play(
    [K(0, 'open', PX - 0.15, 0.6), K(0.3, 'pinch', PX - 0.15, 0.6), K(0.9, 'pinch', PX - 0.15, 0.6), K(1.9, 'pinch', PX - 0.225, 0.6), K(2.4, 'pinch', PX - 0.225, 0.6)],
    [K(0, 'open', PX + 0.15, 0.6), K(0.3, 'pinch', PX + 0.15, 0.6), K(0.9, 'pinch', PX + 0.15, 0.6), K(1.9, 'pinch', PX + 0.225, 0.6), K(2.4, 'pinch', PX + 0.225, 0.6)],
    2.6,
  );
  await play([K(0, 'open', PX - 0.3, 0.8)], [K(0, 'open', PX + 0.3, 0.8)], 0.5); // let go
  await p.waitForTimeout(500);
  dh = await dbg();
  check('dashboard hands: with it showing, both hands pinched and spread do nothing to it', Math.abs(dh.size - size0) < 0.001 && Math.abs(mid(dh.card).x - before3.x) < 3, `size ${size0.toFixed(2)} -> ${dh.size.toFixed(2)}`);

  // one hand, middle, ring and little fingers curled: spreading the thumb and index finger makes it bigger, in the same place
  const KG = (t, x, y, gap) => ({ t, pose: 'size', x, y, gap });
  const SX = M + 0.5;
  await play([KG(0, SX, 0.55, 0.2), KG(0.6, SX, 0.55, 0.2), KG(1.6, SX, 0.55, 0.7), KG(2.2, SX, 0.55, 0.7)], [], 2.4);
  check('dashboard hands: while one hand resizes it, the panel says "Resizing the dashboard"', (await p.evaluate(() => document.getElementById('hand-globe-panel').shadowRoot.querySelector('.status-text').textContent)) === 'Resizing the dashboard', (await debug()).deckHands);
  await play([K(0, 'open', SX, 0.55), K(0.5, 'open', SX, 0.55)], [], 0.6); // fingers out: let go
  await p.waitForTimeout(600);
  dh = await dbg();
  const after3 = mid(dh.card);
  const wantSize = Math.min(DECK_TUNING.sizeMax, size0 + (0.5 - DECK_TUNING.gapBacklash) * DECK_TUNING.sizePerGap);
  check('dashboard hands: one hand with the other fingers curled, thumb and index spread from 0.2 to 0.7 palm lengths apart, makes it bigger by that much', Math.abs(dh.size - wantSize) < 0.03, `size ${size0.toFixed(2)} -> ${dh.size.toFixed(2)} (want ${wantSize.toFixed(2)})`);
  const atEdgeX = dh.card.x <= 0.05 * frameH || dh.card.x + dh.card.w >= inCard.w - 0.05 * frameH;
  const atEdgeY = dh.card.y <= 0.05 * frameH || dh.card.y + dh.card.h >= frameH - 0.05 * frameH;
  check('dashboard hands: resizing does not move it, except to pull the bigger card back inside the picture', (Math.abs(after3.x - before3.x) < 12 || atEdgeX) && (Math.abs(after3.y - before3.y) < 12 || atEdgeY), `${Math.round(before3.x)},${Math.round(before3.y)} -> ${Math.round(after3.x)},${Math.round(after3.y)}, card ${Math.round(dh.card.y)}..${Math.round(dh.card.y + dh.card.h)} of ${frameH}`);
  const size1 = dh.size;
  await play([KG(0, SX, 0.55, 0.8), KG(0.6, SX, 0.55, 0.8), KG(1.6, SX, 0.55, 0.3), KG(2.2, SX, 0.55, 0.3)], [], 2.4);
  await play([K(0, 'open', SX, 0.55), K(0.5, 'open', SX, 0.55)], [], 0.6);
  await p.waitForTimeout(600);
  dh = await dbg();
  check('dashboard hands: and bringing thumb and index together makes it smaller', Math.abs(dh.size - Math.max(DECK_TUNING.sizeMin, size1 - (0.5 - DECK_TUNING.gapBacklash) * DECK_TUNING.sizePerGap)) < 0.03, `size ${size1.toFixed(2)} -> ${dh.size.toFixed(2)}`);

  // swiping a flat open hand: to the person's left is the next sheet, to the right the previous one
  const i0 = (await dbg()).index;
  const names = (await dbg()).slides;
  const SW = M + 0.3;
  await play([K(0, 'open', SW, 0.5), K(0.4, 'open', SW, 0.5), K(0.65, 'open', SW - 0.5, 0.5), K(1.2, 'open', SW - 0.5, 0.5)], [], 1.3);
  const afterLeft = await dbg();
  const statusLeft = await p.evaluate(() => document.getElementById('hand-globe-panel').shadowRoot.querySelector('.status-text').textContent);
  check('dashboard swipe: a quick swipe of an open hand to the left (as the person sees themselves) goes to the next sheet, and the panel says so', afterLeft.index === (i0 + 1) % names.length && statusLeft === `Next sheet: ${names[(i0 + 1) % names.length]}`, `index ${i0} -> ${afterLeft.index}, status "${statusLeft}"`);
  await p.waitForTimeout(1700); // past the pause after a swipe
  await play([K(0, 'open', SW - 0.5, 0.5), K(0.4, 'open', SW - 0.5, 0.5), K(0.65, 'open', SW, 0.5), K(1.2, 'open', SW, 0.5)], [], 1.3);
  check('dashboard swipe: and a swipe to the right goes back to the previous sheet', (await dbg()).index === i0, `index ${(await dbg()).index}`);
  await p.waitForTimeout(400);
  await play([K(0, 'open', SW, 0.5), K(1.6, 'open', SW - 0.5, 0.5), K(2.0, 'open', SW - 0.5, 0.5)], [], 2.1);
  check('dashboard swipe: an open hand drifting slowly sideways does not change the sheet', (await dbg()).index === i0);
  // as a real camera gives them in Meet: 8 readings a second, and the blurred hand missing from two of them mid-swipe
  const playRate = async (keys, seconds, step) => {
    for (let t = 0; t <= seconds; t += step) {
      const k = at(keys, t);
      const hands = k && k.pose !== 'lost' ? [poseHand(k.pose, { x: k.x, y: k.y }, 'Left', aspect, { gap: k.gap })] : [];
      await p.evaluate((h) => window.postMessage({ source: 'hand-globe-test', hands: h }, '*'), hands);
      await p.waitForTimeout(step * 1000 - 12);
    }
  };
  // the hand out of view for a moment first (the last check left it at the far left; it must not jump back across in one reading)
  await playRate([K(0, 'lost', SW, 0.5)], 0.7, 0.125);
  await playRate([K(0, 'open', SW, 0.5), K(0.5, 'open', SW, 0.5), K(0.62, 'open', SW - 0.12, 0.5), K(0.63, 'lost', SW - 0.13, 0.5), K(0.88, 'open', SW - 0.42, 0.5), K(1.0, 'open', SW - 0.5, 0.5), K(1.6, 'open', SW - 0.5, 0.5)], 1.7, 0.125);
  check('dashboard swipe: with only 8 readings a second and the hand blurred out of two of them mid-swipe, the swipe still goes to the next sheet', (await dbg()).index === (i0 + 1) % names.length, `index ${i0} -> ${(await dbg()).index}`);
  // the globe's own opening gesture, made while the dashboard is showing: it must not open the globe over the dashboard
  await play(OL.map((k) => ({ ...k, x: k.x + 0.35 })), OR.map((k) => ({ ...k, x: k.x + 0.35 })), 3.4);
  await p.waitForTimeout(600);
  clearInterval(watchGlobe);
  check("dashboard hands: the globe's opening gesture made while the dashboard is showing does not open the globe; through all of the above the globe never appeared", !sawGlobe && (await debug()).visible === false && (await dbg()).visible === true, `globe seen: ${sawGlobe}`);
  await shot('meet-dashboard-hands-moved');

  // the mouse: drag the card on the preview, scroll on it to resize
  await clickIn('dashboard', 'Centre');
  await p.evaluate(() => { const r = [...document.getElementById('hand-globe-panel').shadowRoot.querySelectorAll('#pane-dashboard input[type="range"]')][1]; r.value = '0.5'; r.dispatchEvent(new Event('input', { bubbles: true })); });
  await p.waitForTimeout(900);
  const pv = await p.evaluate(() => { const c = document.getElementById('hand-globe-panel').shadowRoot.querySelector('.preview'); c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const m0 = mid((await dbg()).card);
  await p.mouse.move(pv.x + pv.w / 2, pv.y + pv.h / 2);
  await p.mouse.down();
  for (let i = 1; i <= 8; i++) await p.mouse.move(pv.x + pv.w / 2 + (pv.w * 0.2 * i) / 8, pv.y + pv.h / 2 + (pv.h * 0.1 * i) / 8);
  await p.mouse.up();
  await p.waitForTimeout(700);
  const m1 = mid((await dbg()).card);
  check('dashboard mouse: dragging the card on "What others see" moves it the same way in the sent video (a fifth of the width right, a tenth down)', Math.abs(m1.x - m0.x - 0.2 * inCard.w) < 25 && Math.abs(m1.y - m0.y - 0.1 * frameH) < 20, `moved ${Math.round(m1.x - m0.x)}, ${Math.round(m1.y - m0.y)} of ${Math.round(0.2 * inCard.w)}, ${Math.round(0.1 * frameH)}`);
  const s0 = (await dbg()).size;
  await p.mouse.move(pv.x + pv.w * 0.7, pv.y + pv.h * 0.6);
  await p.mouse.wheel(0, 200);
  await p.waitForTimeout(200);
  check('dashboard mouse: scrolling down on it makes it smaller', (await dbg()).size < s0 - 0.05, `${s0.toFixed(2)} -> ${(await dbg()).size.toFixed(2)}`);
  await clickIn('dashboard', 'Right');
  await p.waitForTimeout(800);
  const pinned = (await dbg()).card;
  check('dashboard: Right pins it to that side again (the left of the sent video)', (await dbg()).place === 'right' && pinned.x < 0.06 * frameH, `x ${Math.round(pinned.x)}`);
  await tab('Globe');
  check('dashboard hands: on the Globe tab, with the dashboard still showing, the hands still go to the dashboard', (await debug()).route === 'dashboard');
  await tab('Dashboard');
  await p.evaluate(() => { const r = [...document.getElementById('hand-globe-panel').shadowRoot.querySelectorAll('#pane-dashboard input[type="range"]')][1]; r.value = '0.8'; r.dispatchEvent(new Event('input', { bubbles: true })); });

  // a file chosen with the file box, a wrong file, and a file dropped on the panel
  const SAMPLE = fileURLToPath(new URL('../public/sample-dashboard.xlsx', import.meta.url));
  await p.locator('#hand-globe-panel input[type="file"]').setInputFiles({ name: 'notes.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('this is not a spreadsheet') });
  check('dashboard: a file that is not an .xlsx is refused with a plain reason, and the slides already open stay open', await waitFor(p, () => /notes\.xlsx: This is not an \.xlsx file/.test(window.__handGlobeDebug?.().deck.error ?? '')) && (await dbg()).visible && (await dbg()).state === 'ready' && /This is not an .xlsx file/.test(await panelText()), (await dbg()).error);
  await p.locator('#hand-globe-panel input[type="file"]').setInputFiles(SAMPLE);
  check('dashboard: an .xlsx chosen with the file box opens, by its own name', await waitFor(p, () => window.__handGlobeDebug?.().deck.file === 'sample-dashboard.xlsx' && window.__handGlobeDebug().deck.state === 'ready' && !window.__handGlobeDebug().deck.error));
  const b64 = readFileSync(SAMPLE).toString('base64');
  await p.evaluate((b) => {
    const bytes = Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'Dropped KPIs.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    document.getElementById('hand-globe-panel').shadowRoot.querySelector('.panel').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, b64);
  check('dashboard: an .xlsx dropped on the panel opens', await waitFor(p, () => window.__handGlobeDebug?.().deck.file === 'Dropped KPIs.xlsx' && window.__handGlobeDebug().deck.state === 'ready'));

  // what it costs, and putting it away
  await p.waitForTimeout(1500);
  const cost = (await debug()).processMs;
  check('dashboard: drawing it into each frame is cheap (under 8 ms a frame on average here)', cost < 8, `${cost.toFixed(2)} ms`);
  const withCard = await region({ x: 0, y: 0, w: 2000, h: 2000 });
  await clickIn('dashboard', 'Hide dashboard');
  await p.waitForTimeout(800);
  const without = await region({ x: 0, y: 0, w: 2000, h: 2000 });
  check('dashboard: "Hide" takes it out of the video again', (await dbg()).visible === false && (await dbg()).card === null && without.navy < withCard.navy / 20, `navy ${withCard.navy} -> ${without.navy}`);
  await tab('Globe');

  // ---- the camera is let go of when Meet stops it, so the light goes off
  await p.evaluate(() => window.camOff());
  check('meet: when Meet stops the camera, the real camera is let go of, and the panel says it is waiting again', await waitFor(p, () => window.__handGlobeDebug?.().camera === false) && (await waitFor(p, () => (document.getElementById('hand-globe-panel')?.shadowRoot?.querySelector('.panel')?.textContent ?? '').includes('Waiting for your camera'))));

  // ---- the panel comes back where it was put
  await p.goto(MEET);
  await p.evaluate(code);
  check('panel: after a reload, the bookmark brings the panel back where it was left', await waitFor(p, () => !!document.getElementById('hand-globe-panel')) && Math.abs((await box()).x - placed.x) <= 1 && Math.abs((await box()).y - placed.y) <= 1, `${Math.round((await box()).x)},${Math.round((await box()).y)} against ${Math.round(placed.x)},${Math.round(placed.y)}`);

  check('meet: no security-policy or Trusted Types complaints, and no errors, from start to finish', problems.length === 0, problems.slice(0, 4).join(' | '));
} finally {
  await browser.close();
  site.close();
  meet.close();
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
