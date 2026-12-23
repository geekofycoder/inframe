// Browser checks, in Chrome with its test camera: the site's page and the bookmark, and the whole tool on a stand-in for Google
// Meet that sends the same two security policies Meet sends (a script-src with a nonce and 'strict-dynamic', and
// require-trusted-types-for 'script', as fetched from https://meet.google.com/ on 3 December 2026). The real bookmark code runs
// on it, so the checks prove the Meet script loads under those rules, the camera Meet asks for is replaced, and the slides,
// snapshots, keys, mouse and hands all reach the video that is sent.
//
// It cannot show that it works on Meet itself, which needs a signed-in call. Run: npm run test:browser (npm run build first).
// SITE_URL runs it against a published copy. SHOTS saves screenshots. CHROME is the path to Chrome.
import { chromium } from 'playwright-core';
import http from 'node:http';
import net from 'node:net';
import { Readable, Writable } from 'node:stream';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { helperFile } from '../src/meet/term-protocol.ts';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
if (!process.env.SITE_URL && !existsSync(join(DIST, 'meet.js'))) {
  console.error('There is no build yet. Run `npm run build` first.');
  process.exit(1);
}
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const { BRAND } = await import(new URL('../src/brand.ts', import.meta.url).href);
const { bookmarkletCode } = await import(new URL('../src/bookmarklet.ts', import.meta.url).href);
const { poseHand } = await import(new URL('../src/hands/synthetic.ts', import.meta.url).href);
const ID = BRAND.id;
const PANEL = `${ID}-panel`;
const DEBUG = `__${ID}Debug`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.task': 'application/octet-stream', '.svg': 'image/svg+xml' };
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

// The site the bookmark loads from. Another address from the "Meet" page, so these are cross-origin downloads, as on Meet.
const site = http.createServer((req, res) => {
  let path = new URL(req.url, 'http://x').pathname;
  if (path.endsWith('/')) path += 'index.html';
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
// The same server answers as an ordinary page for any other host name.
const meet = http.createServer((req, res) => {
  const nonce = 'N' + Math.random().toString(36).slice(2);
  res.setHeader('content-type', 'text/html; charset=utf-8');
  if (!/^meetlike\./.test(req.headers.host ?? '')) {
    res.end('<!doctype html><html><head><meta charset="utf-8"><title>Some page</title></head><body><p>An ordinary page.</p></body></html>');
    return;
  }
  res.setHeader('content-security-policy', [`script-src 'nonce-${nonce}' 'unsafe-inline' 'unsafe-eval' 'strict-dynamic' https: http:;object-src 'none';base-uri 'self'`, `require-trusted-types-for 'script'`]);
  res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Meet stand-in</title></head><body style="margin:0;background:#202124"><video id="v" autoplay muted playsinline style="width:640px;height:480px"></video><script nonce="${nonce}">
    window.cam = async () => { const s = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } }); window.stream = s; v.srcObject = s; await v.play(); return s.getVideoTracks()[0].constructor.name; };
    window.camOff = () => { window.stream.getTracks().forEach((t) => t.stop()); v.srcObject = null; };
  </script></body></html>`);
});
const sitePort = await listen(site);
const meetPort = await listen(meet);
const SITE = (process.env.SITE_URL ?? `http://localhost:${sitePort}`).replace(/\/$/, '');
const MEET = `http://meetlike.localhost:${meetPort}/`;
const PLAIN = `http://plain.localhost:${meetPort}/`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
};
const waitFor = (p, fn, arg, timeout = 30000) => p.waitForFunction(fn, arg, { timeout, polling: 100 }).then(() => true, () => false);

let helper = null; // the terminal helper the Terminal checks run against

try {
  // ======================================================== the site's page and the bookmark elsewhere
  const pageCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await pageCtx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(`${SITE}/`);
  const h1 = await page.textContent('h1').catch(() => '');
  const link = await page.getAttribute('#bookmarklet', 'href').catch(() => '');
  const onDev = /\/dev$/.test(SITE); // the published dev site is the same page in a dev/ folder, and names itself "InFrame dev"
  const pageName = onDev ? `${BRAND.name} dev` : BRAND.name;
  check(`page: the site's address opens the page (no 404 at the root), named ${pageName}, with the bookmark to drag`, h1 === pageName && /^javascript:/.test(link ?? '') && (await page.textContent('#bookmarklet')) === pageName, h1);
  {
    // the same page served from a dev/ folder (for the test, the same files under a dev/ address)
    const dev = onDev ? page : await pageCtx.newPage();
    if (!onDev) {
      await dev.route('**/dev/**', async (route) => route.fulfill({ response: await route.fetch({ url: route.request().url().replace('/dev/', '/') }) }));
      await dev.goto(`${SITE}/dev/`);
    }
    const devLink = decodeURIComponent((await dev.getAttribute('#bookmarklet', 'href')) ?? '');
    const note = await dev.evaluate(() => { const n = document.querySelector('.dev-note'); return n ? { text: n.textContent, stable: n.querySelector('a')?.href } : null; });
    check('page: a dev/ address is named InFrame dev (the heading and the bookmark), its bookmark loads meet.js from that folder, and a note says it is the dev version and links to the stable site', (await dev.textContent('h1')) === `${BRAND.name} dev` && (await dev.textContent('#bookmarklet')) === `${BRAND.name} dev` && devLink.includes(dev.url()) && !!note && /dev version/.test(note.text) && /reload the tab/.test(note.text) && note.stable === new URL('../', dev.url()).href, JSON.stringify({ url: dev.url(), note }));
    if (!onDev) check('page: the stable address has no dev note, and its heading and bookmark are just the name', (await page.locator('.dev-note').count()) === 0 && h1 === BRAND.name);
    if (!onDev) await dev.close();
  }
  check('page: it explains Meet, the two modes, the keys and the hands', /Present in a Google Meet call/.test(await page.textContent('main')) && /Specific part/.test(await page.textContent('main')) && /two fingers/.test(await page.textContent('main')));
  check('page: no errors', pageErrors.length === 0, pageErrors.join(' | '));
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'page.png'), fullPage: true });
  const files = process.env.SITE_URL ? [] : readdirSync(DIST, { recursive: true }).map(String);
  const privateHit = files.filter((f) => /readout|slides_design|innovation-teams|\/local\//i.test(f));
  const privateStatus = await page.evaluate((u) => fetch(u).then((r) => r.status), `${SITE}/innovation-teams-readout.pptx`);
  check('privacy: the private test deck is not in the built site, and the site does not serve it', privateHit.length === 0 && privateStatus === 404, `${privateHit.join(', ')} ${privateStatus}`);
  const meetJs = await page.evaluate((u) => fetch(u).then((r) => r.text()), `${SITE}/meet.js`);
  check("meet.js uses none of the things Meet's rules refuse (eval, new Function, innerHTML, DOMParser, a worker)", meetJs.length > 1000 && !/new Function|\beval\(|innerHTML|outerHTML|insertAdjacentHTML|DOMParser|new Worker|document\.write/.test(meetJs), `${Math.round(meetJs.length / 1024)} KB`);
  const plain = await pageCtx.newPage();
  await plain.goto(PLAIN);
  await plain.evaluate(bookmarkletCode(`${SITE}/`, { meetHosts: ['meetlike.localhost'] }));
  check('bookmark elsewhere: on an ordinary page it only says that it works in Google Meet, and adds nothing else', /works in Google Meet/.test(await plain.evaluate(() => document.documentElement.textContent)) && !(await plain.evaluate((id) => !!document.getElementById(id), PANEL)));
  await pageCtx.close();

  // ======================================================== Meet
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 }, permissions: ['camera', 'clipboard-read', 'clipboard-write'] });
  const p = await ctx.newPage();
  const problems = [];
  const glNotes = []; // WebGL warnings: closing and reopening must not pile up graphics contexts (past 16, Chrome drops the oldest, maybe Meet's)
  let glStarts = 0; // MediaPipe logs the GL version once per model it starts
  p.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  p.on('console', (m) => {
    const t = m.text();
    if (/Too many active WebGL|context lost|CONTEXT_LOST/i.test(t)) glNotes.push(t.slice(0, 160));
    if (/gl_context\.cc.*GL version/.test(t)) glStarts++;
    if (/TrustedScript|TrustedHTML|requires 'Trusted|Refused to|Content Security Policy/.test(t) || t.includes(`[${BRAND.name}]`)) problems.push(`${m.type()}: ${t}`);
  });
  await p.goto(MEET);
  const sr = (fn, arg) => p.evaluate(([id, src, a]) => new Function('root', 'arg', `return (${src})(root, arg)`)(document.getElementById(id)?.shadowRoot, a), [PANEL, fn.toString(), arg]);
  const panelText = () => sr((r) => r?.querySelector('.panel')?.textContent ?? '');
  const panelState = () => sr((r) => r?.querySelector('.panel')?.dataset.state ?? '');
  const status = () => sr((r) => r?.querySelector('.status-text')?.textContent ?? '');
  const debug = () => p.evaluate((k) => window[k]?.() ?? null, DEBUG);
  const dbg = async () => (await debug()).deck;
  const clickText = (text) => sr((r, t) => { const b = [...r.querySelectorAll('button')].find((x) => x.textContent === t && x.offsetParent !== null); b?.click(); return !!b; }, text);
  const shot = async (name) => {
    if (SHOTS) await p.screenshot({ path: join(SHOTS, `${name}.png`) });
  };
  const slider = (n, v) => sr((r, a) => { const s = [...r.querySelectorAll('input[type="range"]')].filter((x) => x.offsetParent !== null)[a.n]; s.value = String(a.v); s.dispatchEvent(new Event('input', { bubbles: true })); }, { n, v });
  /** Pixels of the sent video in a rectangle: light (paper), and where given colours are (count and middle). */
  const region = (r, colours = {}) => p.evaluate(([r, colours]) => {
    const v = document.getElementById('v');
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const x = c.getContext('2d');
    x.drawImage(v, 0, 0);
    const X = Math.max(0, Math.round(r.x)), Y = Math.max(0, Math.round(r.y)), W = Math.min(c.width - X, Math.round(r.w)), H = Math.min(c.height - Y, Math.round(r.h));
    const d = x.getImageData(X, Y, W, H).data;
    const out = { light: 0, w: c.width, h: c.height };
    const acc = {};
    for (const k in colours) acc[k] = { n: 0, sx: 0 };
    for (let i = 0; i < d.length; i += 4) {
      const R = d[i], G = d[i + 1], B = d[i + 2];
      if (R > 225 && G > 225 && B > 225) out.light++;
      for (const k in colours) {
        const [cr, cg, cb] = colours[k];
        if (Math.abs(R - cr) < 22 && Math.abs(G - cg) < 22 && Math.abs(B - cb) < 22) { acc[k].n++; acc[k].sx += (i / 4) % W; }
      }
    }
    out.light /= d.length / 4;
    for (const k in acc) out[k] = { n: acc[k].n, x: acc[k].n ? X + acc[k].sx / acc[k].n : null };
    return out;
  }, [r, colours]);
  const mid = (c) => ({ x: c.x + c.w / 2, y: c.y + c.h / 2 });

  // ---- the bookmark on Meet
  const code = bookmarkletCode(`${SITE}/`, { meetHosts: ['meetlike.localhost'], test: true });
  await p.evaluate(code);
  check('meet: the bookmark adds a panel', await waitFor(p, (id) => !!document.getElementById(id), PANEL));
  check('meet: the script loaded under the two policies Meet sends (a nonce with strict-dynamic, and Trusted Types)', !!(await debug()), JSON.stringify(await debug())?.slice(0, 160));
  check('meet: before the camera, the panel says it is waiting for it and says what to do', (await panelState()) === 'warn' && /off and on once/.test(await panelText()));
  // ---- the tool as it is first opened: no camera yet. Presentation mode must fit, and the panel must not scroll or run off its edge
  const pushedOut = () => sr((r) => { const panel = r.querySelector('.panel'); const edge = panel.getBoundingClientRect().right - 16 + 0.6; const wide = [...r.querySelectorAll('.panel *')].filter((e) => e.offsetParent !== null && !['bar', 'body', 'close'].includes(e.className) && e.getBoundingClientRect().width && e.getBoundingClientRect().right > edge).map((e) => e.className || e.tagName); return { over: panel.scrollWidth - panel.clientWidth, wide: wide.slice(0, 4) }; });
  const fitsEverywhere = async () => { for (const t of ['Text', 'Screen', 'Picture', 'Slides', 'Terminal', 'You']) { await clickText(t); await p.waitForTimeout(120); const o = await pushedOut(); if (o.over > 0 || o.wide.length) return `${t}: ${JSON.stringify(o)}`; } return ''; };
  const scrolled = () => sr((r) => { const c = r.querySelector('.panel'); return { x: c.scrollWidth - c.clientWidth, y: c.scrollHeight - c.clientHeight, left: c.scrollLeft }; });
  const panelOpacity = () => sr((r) => Number(getComputedStyle(r.querySelector('.panel')).opacity));
  // ---- folds: the controls are in folds that start shut, so the panel is short and "What others see" is the picture to go by
  const foldHeads = () => sr((r) => [...r.querySelectorAll('.fold-head')].map((h) => ({ text: h.textContent.trim(), open: h.getAttribute('aria-expanded'), shown: h.offsetParent !== null, bodyShown: h.nextElementSibling.offsetParent !== null })));
  const clickFold = (title) => sr((r, t) => { const h = [...r.querySelectorAll('.fold-head')].find((x) => x.textContent.trim() === t && x.offsetParent !== null); h?.click(); return !!h; }, title);
  const openFolds = () => sr((r) => { for (const h of r.querySelectorAll('.fold-head')) if (h.getAttribute('aria-expanded') === 'false') h.click(); });
  const textFolds = (await foldHeads()).filter((f) => f.shown);
  check('folds: on the Text tab "Font and size" and "Place" are there and shut at first (the panel is short)', ['Font and size', 'Place'].every((t) => textFolds.some((f) => f.text === t && f.open === 'false' && !f.bodyShown)), JSON.stringify(textFolds));
  await clickFold('Font and size');
  const fontOpen = (await foldHeads()).find((f) => f.text === 'Font and size' && f.shown);
  check('folds: pressing a title opens it (the font list and the size are in it now), and the chevron says so', fontOpen.open === 'true' && fontOpen.bodyShown && (await sr((r) => !!r.querySelector('.select')?.offsetParent)), JSON.stringify(fontOpen));
  check('folds: it is remembered in this browser', (await p.evaluate((k) => localStorage.getItem(k), `${BRAND.id}:fold:font`)) === '1');
  await clickFold('Font and size');
  check('folds: and pressing it again shuts it', (await foldHeads()).find((f) => f.text === 'Font and size' && f.shown).open === 'false' && (await p.evaluate((k) => localStorage.getItem(k), `${BRAND.id}:fold:font`)) === '0');
  const previewHead = (await foldHeads()).find((f) => f.text === 'What others see');
  check('folds: "What others see" is a fold that is open at first (it shows once something is in the video)', previewHead?.open === 'true', JSON.stringify(previewHead));
  await openFolds(); // the rest of the suite works the controls inside them
  await clickText('Presentation');
  await p.waitForTimeout(400);
  let off = '';
  for (const t of ['Text', 'Screen', 'Picture', 'Slides', 'Terminal', 'You']) {
    await clickText(t);
    await p.waitForTimeout(120);
    const sc = await scrolled();
    const po = await pushedOut();
    if (sc.x > 0 || sc.left !== 0 || sc.y > 0 || po.over > 0 || po.wide.length) off += `${t}: ${JSON.stringify({ sc, po })} `;
  }
  check('camera off: in presentation mode, on every tab, the panel does not scroll (neither way) and nothing runs past its edge', off === '', off);
  await clickText('You');
  check('camera off: the You tab shows no empty camera box (nothing to show yet): just the shape, size and corner', await sr((r) => { const t = r.querySelector('.panel [aria-label^="Your camera"]'); return !!t && t.offsetParent === null && ['Circle', 'Rounded'].every((x) => [...r.querySelectorAll('button')].some((b) => b.textContent === x && b.offsetParent !== null)); }));
  const camHint = () => sr((r) => { const h = r.querySelector('.body > .hint'); return !!h && !h.hidden; });
  await clickText('Terminal');
  const hintOnTerminal = await camHint();
  await clickText('Text');
  const hintOnText = await camHint();
  check('camera off: the camera warning is on the Terminal tab too (the terminal goes into the camera\'s video), as on the other tabs', hintOnTerminal === true && hintOnText === true, JSON.stringify({ hintOnTerminal, hintOnText }));
  await clickText('You');
  // see-through while presenting: it shows what is behind it until you reach for it
  await p.evaluate(() => document.activeElement?.blur?.());
  await sr((r) => r.activeElement?.blur());
  await p.mouse.move(990, 880);
  await p.waitForTimeout(1200);
  check('presenting: the panel is see-through while it is not being used, so the video behind it shows', (await panelOpacity()) < 0.5, String(await panelOpacity()));
  const hh = await sr((r) => { const b = r.querySelector('.head').getBoundingClientRect(); return { x: b.left + 40, y: b.top + b.height / 2 }; });
  await p.mouse.move(hh.x, hh.y);
  await p.waitForTimeout(400);
  check('presenting: and solid again as soon as the pointer is on it', (await panelOpacity()) > 0.95, String(await panelOpacity()));
  await p.mouse.move(990, 880);
  await p.waitForTimeout(1200);
  check('presenting: and see-through again when it leaves', (await panelOpacity()) < 0.5);
  await clickText('Normal');
  await p.waitForTimeout(1200);
  check('presenting: in Normal the panel stays solid', (await panelOpacity()) > 0.95, String(await panelOpacity()));
  await p.evaluate(code);
  check('meet: clicking the bookmark again does not add a second panel', (await p.locator(`#${PANEL}`).count()) === 1);

  // ---- moving the panel: drag the title bar, click it to fold the panel, arrow keys on it nudge it
  const box = () => sr((r) => { const c = r.querySelector('.panel'); const b = c.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, closed: c.classList.contains('closed') }; });
  const headAt = () => sr((r) => { const b = r.querySelector('.head').getBoundingClientRect(); return { x: b.left + 40, y: b.top + b.height / 2 }; });
  const dragBy = async (dx, dy) => {
    const h = await headAt();
    await p.mouse.move(h.x, h.y);
    await p.mouse.down();
    for (let i = 1; i <= 8; i++) await p.mouse.move(h.x + (dx * i) / 8, h.y + (dy * i) / 8);
    await p.mouse.up();
    await p.waitForTimeout(100);
  };
  const first = await box();
  const downBy = Math.max(20, Math.min(200, Math.floor(900 - 8 - (first.y + first.h)))); // as far as the window has room for (the panel is tall with every fold open)
  await dragBy(300, downBy);
  const dragged = await box();
  check('panel: dragging the title bar moves the panel by the distance dragged, and does not fold it', Math.abs(dragged.x - first.x - 300) <= 1 && Math.abs(dragged.y - first.y - downBy) <= 1 && !dragged.closed, JSON.stringify({ first, dragged, downBy }));
  const hd = await headAt();
  await p.mouse.click(hd.x, hd.y);
  check('panel: a click on the title bar folds the panel up, and another opens it', (await box()).closed === true && (await (async () => { const h2 = await headAt(); await p.mouse.click(h2.x, h2.y); return (await box()).closed === false; })()));
  check('panel: a minimise button sits beside the close button, and folds the panel to its title bar as a click on the title bar does; pressed again it opens', await (async () => {
    const label = () => sr((r) => r.querySelector('.min')?.getAttribute('aria-label'));
    if (!/^Minimise/.test(await label())) return false;
    await sr((r) => r.querySelector('.min').click());
    const closed = (await box()).closed === true && /^Open/.test(await label()) && (await sr((r) => r.querySelector('.head').getAttribute('aria-expanded'))) === 'false';
    await sr((r) => r.querySelector('.min').click());
    return closed && (await box()).closed === false && /^Minimise/.test(await label());
  })());
  await dragBy(3000, 3000);
  const far = await box();
  check('panel: dragged far past the edge, it stays inside the window', far.x + far.w <= 1000 - 8 + 1 && far.y + far.h <= 900 - 8 + 1);
  await sr((r) => r.querySelector('.head').focus());
  const k0 = await box();
  await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('Shift+ArrowUp');
  const k1 = await box();
  check('panel: with the title bar focused, the arrow keys move the panel (16 pixels, 60 with Shift), not the slides', Math.abs(k1.x - (k0.x - 16)) <= 1 && Math.abs(k1.y - (k0.y - 60)) <= 1);
  await dragBy(-3000, -3000);
  await dragBy(220, 20);
  const placed = await box();

  // ---- the camera
  check('meet: the camera Meet gets is a stand-in track', (await p.evaluate(() => window.cam())) === 'MediaStreamTrackGenerator');
  check('meet: the video plays, through the stand-in, and frames go through it', await waitFor(p, (k) => document.getElementById('v').videoWidth > 0 && window[k]?.().frames > 10, DEBUG));
  check("meet: MediaPipe loads on the page's own thread under those rules, and the hand model starts", await waitFor(p, (k) => window[k]?.().model === 'ready', DEBUG, 90000), JSON.stringify((await debug())?.model));
  const empty = await region({ x: 0, y: 0, w: 2000, h: 2000 });
  check('meet: with nothing shown, the video is just the camera', empty.light < 0.2, `${(empty.light * 100).toFixed(1)}% light`);

  // ---- the panel opens on Text, and the tabs run Text, Screen, Picture, Slides
  check('tabs: the tabs run Text, Screen, Picture, Slides, Terminal (the You tab waits for presentation mode), and the panel opens on Text', (await sr((r) => [...r.querySelectorAll('.tab')].filter((t) => t.offsetParent !== null).map((t) => t.textContent).join())) === 'Text,Screen,Picture,Slides,Terminal' && (await sr((r) => [...r.querySelectorAll('.tab')].some((t) => t.textContent === 'You' && t.offsetParent === null))) && (await sr((r) => [...r.querySelectorAll('.tab')].find((t) => t.getAttribute('aria-selected') === 'true')?.textContent)) === 'Text');
  await clickText('Slides');

  // ---- a PowerPoint deck: the sample
  check('present: before a file is open, the panel offers to drop one, or a sample deck or dashboard', /Drop a PowerPoint or Excel file here/.test(await panelText()) && /Sample deck/.test(await panelText()) && /Sample dashboard/.test(await panelText()));
  await clickText('Sample deck');
  check('present: "Sample deck" opens the sample PowerPoint: one slide per slide, the hidden one named as left out', await waitFor(p, (k) => window[k]?.().deck.state === 'ready' && window[k]().deck.rendered, DEBUG), JSON.stringify((await dbg())?.slides));
  let d = await dbg();
  check('present: the slides are named by their titles, in order', d.kind === 'pptx' && d.slides.length === 8 && d.slides[0] === 'Quarterly product review' && d.skipped.join() === 'Slide 9', `${d.kind} ${d.slides.join(' | ')}`);
  check('present: it opens in Entire mode, on the first slide', d.mode === 'entire' && d.index === 0);
  await clickText('Show in my video');
  check('present: "Show in my video" puts the slide in the video', await waitFor(p, (k) => window[k]?.().deck.visible && !!window[k]().deck.card, DEBUG));
  await p.waitForTimeout(900);
  d = await dbg();
  let card = d.card;
  const onCard = await region({ x: card.x + 4, y: card.y + 4, w: card.w - 8, h: card.h - 8 });
  check("present: the card is in the sent video, mostly white like the slide, in the slide's shape (16:9)", onCard.light > 0.6 && Math.abs(card.w / card.h - 1280 / 720) < 0.02, `${(onCard.light * 100).toFixed(0)}% light, ${(card.w / card.h).toFixed(3)}`);
  check('present: "Right" (the default, as you see yourself) puts it on the left of the sent video', card.x < 0.1 * onCard.w);
  await shot('present-slide-1');

  // ---- the folds, with a slide in the video: the Show button, "What others see", then the folds, then the file
  const order = await sr((r) => {
    const main = [...r.querySelectorAll('button.main')].find((b) => b.offsetParent !== null);
    const heads = Object.fromEntries([...r.querySelectorAll('.fold-head')].filter((h) => h.offsetParent !== null).map((h) => [h.textContent.trim(), h]));
    const file = [...r.querySelectorAll('.file-row')].find((f) => f.offsetParent !== null);
    const before = (a, b) => !!(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    return { names: Object.keys(heads), ok: before(main, heads['What others see']) && before(heads['What others see'], heads['Zoom and move']) && before(heads['Zoom and move'], heads['Size, shape and place']) && before(heads['Size, shape and place'], file) };
  });
  check('folds: on Slides the order is the Show button, "What others see", "Zoom and move", "Size, shape and place", then the file', order.ok, JSON.stringify(order));
  const pvTop = () => sr((r) => r.querySelector('.preview').getBoundingClientRect().top - r.querySelector('.panel').getBoundingClientRect().top); // from the panel's own top: a tall panel that the window had pushed up goes back to its place when it gets shorter, and that is not the picture moving in the panel
  const top0 = await pvTop();
  await clickFold('Zoom and move');
  await clickFold('Size, shape and place');
  const shut = (await foldHeads()).filter((f) => f.shown && f.text !== 'What others see');
  check('folds: shutting those two hides their controls (the slide\'s small picture, the sliders) and leaves "What others see" exactly where it was', shut.length >= 2 && shut.every((f) => f.open === 'false' && !f.bodyShown) && Math.abs((await pvTop()) - top0) < 1 && !(await sr((r) => [...r.querySelectorAll('input[type="range"]')].some((x) => x.offsetParent !== null))), JSON.stringify(shut));
  await p.waitForTimeout(300); // the chevrons turn over 160 ms
  await shot('folds-shut');
  await clickFold('Size, shape and place');
  await clickFold('Zoom and move');
  const zoomHeads = (await foldHeads()).filter((f) => f.text === 'Zoom and move');
  check('folds: Zoom and move is one setting for every tab (open on Slides, Picture, Screen and You together)', zoomHeads.length >= 3 && zoomHeads.every((f) => f.open === 'true'), JSON.stringify(zoomHeads));
  await clickFold('What others see');
  check('folds: "What others see" can be folded away too (the picture goes), and the video still has the slide', (await sr((r) => r.querySelector('.preview').offsetParent === null)) && (await dbg()).visible === true);
  await clickFold('What others see');
  check('folds: and it comes back', await sr((r) => r.querySelector('.preview').offsetParent !== null));

  // ---- keys: only while the panel has focus
  await p.mouse.click(5, 700); // on the page, outside the panel
  await p.keyboard.press('ArrowRight');
  check('keys: with the focus elsewhere in Meet, the arrow keys do not change the slide', (await dbg()).index === 0 && (await debug()).keys === false);
  await sr((r) => r.querySelector('.panel').focus());
  check('keys: clicking the panel turns its keys on, and the panel\'s edge lights up in the accent colour', (await debug()).keys === true && (await sr((r) => getComputedStyle(r.querySelector('.panel')).boxShadow)).includes('138, 180, 248'));
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('ArrowRight');
  check('keys: → goes to the next slide (twice: the third slide)', (await dbg()).index === 2);
  await p.keyboard.press('ArrowLeft');
  check('keys: ← goes back', (await dbg()).index === 1);
  const s0 = (await dbg()).size;
  await p.keyboard.press('ArrowUp');
  const s1 = (await dbg()).size;
  await p.keyboard.press('ArrowDown');
  await p.keyboard.press('ArrowDown');
  check('keys: ↑ makes the card bigger and ↓ smaller', s1 > s0 && (await dbg()).size < s1, `${s0.toFixed(2)} ${s1.toFixed(2)} ${(await dbg()).size.toFixed(2)}`);
  await p.keyboard.press('ArrowUp');
  await p.keyboard.press('p');
  check('keys: P hides it', (await dbg()).visible === false);
  await p.keyboard.press('p');
  check('keys: and shows it again', (await dbg()).visible === true);

  // the right way round: on the last slide the navy box is on the left and the orange one on the right, as in PowerPoint
  await p.keyboard.press('ArrowLeft');
  await p.keyboard.press('ArrowLeft');
  await p.waitForTimeout(900);
  d = await dbg();
  card = d.card;
  const flow = await region(card, { navy: [31, 58, 95], orange: [242, 140, 40] });
  check('present: the slide reads the right way round in the sent video (the flow runs left to right)', d.index === 7 && flow.navy.n > 500 && flow.orange.n > 500 && flow.navy.x < flow.orange.x, `slide ${d.index}, navy ${flow.navy.n} at ${Math.round(flow.navy.x)}, orange ${flow.orange.n} at ${Math.round(flow.orange.x)}`);
  await shot('present-flow');

  // ---- Entire mode: the slide's small picture is back, with no chart buttons; zoom and back
  await p.keyboard.press('ArrowRight'); // round to the first slide
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('ArrowRight');
  d = await dbg();
  check('present: the Slides tab shows a small picture of the slide, and no chart buttons', d.index === 2 && (await sr((r) => r.querySelector('.thumb')?.offsetParent !== null && r.querySelectorAll('.chip').length === 0)));
  await p.keyboard.press('+');
  await p.keyboard.press('+');
  await p.waitForTimeout(800);
  await shot('present-chart');
  await p.keyboard.press('0');
  check('keys: 0 goes back to the whole slide', Math.abs((await dbg()).zoom - 1) < 0.001);
  await p.keyboard.press('+');
  check('keys: + zooms in', (await dbg()).zoom > 1.2);
  await p.keyboard.press('0');

  // ---- the card's shape (Landscape, Portrait, Square), and resizing with the mouse on the preview and the thumbnail
  const shapeNow = async () => ({ d: await dbg(), ratio: (await dbg()).card ? (await dbg()).card.w / (await dbg()).card.h : 0 });
  const pickShape = (label) => sr((r, t) => r.querySelector(`.panel button[aria-label="${t}"]`).click(), label);
  const waitRatio = (want) => waitFor(p, ([k, w]) => { const c = window[k]?.().deck.card; return !!c && Math.abs(c.w / c.h - w) < 0.03; }, [DEBUG, want], 4000);
  await pickShape('Portrait (9:16)');
  const portraitWaited = await waitRatio(9 / 16);
  const portraitNow = await dbg();
  check('shape: Portrait makes the card tall (9:16); what it shows is a full-height slice of the slide, still zoom 1', portraitWaited && Math.abs(portraitNow.crop.w / portraitNow.crop.h - 9 / 16) < 0.01 && Math.abs(portraitNow.zoom - 1) < 0.02 && Math.abs(portraitNow.shape - 9 / 16) < 0.01, JSON.stringify({ portraitWaited, card: portraitNow.card, crop: portraitNow.crop, zoom: portraitNow.zoom, shape: portraitNow.shape }));
  await shot('shape-portrait');
  check('shape: the Portrait button is the one pressed', await sr((r) => [...r.querySelectorAll('.panel button[aria-label^="Portrait"]')].filter((b) => b.offsetParent !== null).every((b) => b.getAttribute('aria-pressed') === 'true') && [...r.querySelectorAll('.panel button[aria-label^="Landscape"]')].filter((b) => b.offsetParent !== null).every((b) => b.getAttribute('aria-pressed') === 'false')));
  await pickShape('Square (1:1)');
  check('shape: Square makes it square', await waitRatio(1));
  await pickShape('Landscape (16:9)');
  check('shape: Landscape makes it wide (16:9)', await waitRatio(16 / 9));
  await pickShape('Portrait (9:16)');
  await waitRatio(9 / 16);
  await pickShape('Same shape as the picture');
  check('shape: "Same shape as the picture" gives the slide its own shape back, and the whole slide', (await waitRatio(1280 / 720)) && (await dbg()).shape === null && Math.abs((await dbg()).crop.w - 1280) < 2);

  // the handles on the preview: a dot on each corner and each side of the card
  await p.waitForTimeout(1000); // the card has eased into its shape and the handles have followed it (they follow four times a second)
  const gripAt = (g) => sr((r, g) => { const e = r.querySelector(`.grip.${g}`); const b = e?.getBoundingClientRect(); return !e || e.offsetParent === null || !b.width ? null : { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }, g);
  const previewBox = () => sr((r) => { const b = r.querySelector('.preview').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  await sr((r) => r.querySelector('.preview').scrollIntoView({ block: 'center' })); // the preview sits low in a tall panel
  const grips = {};
  for (const g of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) grips[g] = await gripAt(g);
  const pb = await previewBox();
  const dc = await dbg();
  const wantSE = { x: pb.x + ((dc.card.x + dc.card.w) / dc.frame.w) * pb.w, y: pb.y + ((dc.card.y + dc.card.h) / dc.frame.h) * pb.h };
  check('resize: the card on the preview has eight handles (corners and sides), and they sit on the card', Object.values(grips).every(Boolean) && Math.hypot(grips.se.x - wantSE.x, grips.se.y - wantSE.y) < 4, JSON.stringify({ grips: grips.se, wantSE }));
  await shot('resize-handles');
  const sizeBefore = (await dbg()).size;
  await p.mouse.move(grips.se.x, grips.se.y);
  await p.mouse.down();
  for (let i = 1; i <= 6; i++) await p.mouse.move(grips.se.x - (i * 20) / 6, grips.se.y - (i * 12) / 6);
  await p.mouse.up();
  await p.waitForTimeout(300);
  const afterSE = await dbg();
  check('resize: dragging a corner inwards makes the card smaller and keeps its shape; it is no longer pinned to a side', afterSE.size < sizeBefore - 0.05 && afterSE.place === null && Math.abs(afterSE.shape ?? 0) === 0, JSON.stringify({ before: sizeBefore, after: afterSE.size, place: afterSE.place }));
  const g2 = await gripAt('e');
  await p.mouse.move(g2.x, g2.y);
  await p.mouse.down();
  for (let i = 1; i <= 6; i++) await p.mouse.move(g2.x + (i * 10) / 6, g2.y);
  await p.mouse.up();
  await p.waitForTimeout(500);
  const afterE = await dbg();
  check('resize: dragging a side outwards changes the card\'s shape (wider), not its height; no shape button is pressed', afterE.shape > 1.85 && Math.abs(afterE.card.w / afterE.card.h - afterE.shape) < 0.05 && Math.abs(afterE.card.h - afterSE.card.h) < 14 && (await sr((r) => [...r.querySelectorAll('.panel button[aria-label^="Landscape"], .panel button[aria-label^="Portrait"], .panel button[aria-label^="Square"], .panel button[aria-label^="Same"]')].filter((b) => b.offsetParent !== null).every((b) => b.getAttribute('aria-pressed') === 'false'))), JSON.stringify({ shape: afterE.shape, card: afterE.card }));
  const g3 = await gripAt('n');
  await p.mouse.move(g3.x, g3.y);
  await p.mouse.down();
  for (let i = 1; i <= 6; i++) await p.mouse.move(g3.x, g3.y - (i * 6) / 6);
  await p.mouse.up();
  await p.waitForTimeout(500);
  const afterN = await dbg();
  check('resize: dragging the top outwards makes it taller and keeps its width', afterN.size > afterE.size + 0.02 && Math.abs(afterN.card.w - afterE.card.w) < 16, JSON.stringify({ size: [afterE.size, afterN.size], w: [afterE.card.w, afterN.card.w] }));
  await pickShape('Same shape as the picture');
  await waitRatio(1280 / 720);
  await p.keyboard.press('0');

  // the box on the thumbnail has a square on each corner: drag one to zoom, the opposite corner stays where it is
  await sr((r) => r.querySelector('.thumb').scrollIntoView({ block: 'center' }));
  const thumbBox = () => sr((r) => { const b = r.querySelector('.thumb').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  const tb = await thumbBox();
  await p.mouse.move(tb.x + 5.5, tb.y + 5.5);
  await p.mouse.down();
  for (let i = 1; i <= 6; i++) await p.mouse.move(tb.x + 5.5 + (i * 55) / 6, tb.y + 5.5 + (i * 31) / 6);
  await p.mouse.up();
  await p.waitForTimeout(500);
  const afterThumb = await dbg();
  check('thumbnail: dragging the top-left corner of the box inwards zooms in, and the bottom-right corner stays where it was', afterThumb.zoom > 1.2 && afterThumb.zoom < 1.6 && Math.abs(afterThumb.crop.x + afterThumb.crop.w - 1280) < 3 && Math.abs(afterThumb.crop.y + afterThumb.crop.h - 720) < 3, JSON.stringify({ zoom: afterThumb.zoom, crop: afterThumb.crop }));
  await p.keyboard.press('0');
  await p.waitForTimeout(300);

  // ---- Specific mode: a snapshot taken on the spot, and one saved for later
  await p.keyboard.press('s');
  check('snapshot: S opens the picker over Meet, on the current slide', await waitFor(p, (id) => !document.getElementById(id).shadowRoot.querySelector('.picker').hidden, PANEL, 3000));
  await p.waitForTimeout(400);
  const stage = await sr((r) => { const b = r.querySelector('.stage-pic').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  // box the second KPI tile ("212 Fixes"): on the slide at 355,168 to 624,331 (of 1280 x 720)
  const sx = (v) => stage.x + (v / 1280) * stage.w;
  const sy = (v) => stage.y + (v / 720) * stage.h;
  await p.mouse.move(sx(345), sy(160));
  await p.mouse.down();
  for (let i = 1; i <= 6; i++) await p.mouse.move(sx(345 + (290 * i) / 6), sy(160 + (180 * i) / 6));
  await p.mouse.up();
  const selBox = await sr((r) => { const s = r.querySelector('.sel'); return s.hidden ? null : s.getBoundingClientRect().width; });
  check('snapshot: dragging on the slide draws a box (a moving outline, not a redrawn picture)', !!selBox && selBox > 50, String(selBox));
  await shot('snapshot-picker');
  await clickText('Present this part');
  await p.waitForTimeout(900);
  d = await dbg();
  card = d.card;
  check('snapshot: "Present this part" switches to Specific mode and shows just that part', d.mode === 'specific' && d.snapshots.length === 1 && d.snapshot === 0 && d.index === 2 && Math.abs(d.crop.x - 345) < 3 && Math.abs(d.crop.y - 160) < 3 && Math.abs(d.crop.w - 290) < 4 && Math.abs(d.crop.h - 180) < 4, JSON.stringify(d.crop));
  check("snapshot: the card takes the snapshot's shape", Math.abs(card.w / card.h - 290 / 180) < 0.04, (card.w / card.h).toFixed(3));
  const tile = await region(card, { navy: [31, 58, 95] });
  check('snapshot: the video shows that part: the tile, and its navy number, large', tile.light > 0.5 && tile.navy.n > 1500, `${(tile.light * 100).toFixed(0)}% light, navy ${tile.navy.n}`);
  await shot('snapshot-shown');
  check('shape: in Specific mode the Shape row is hidden (a snapshot is its own shape), and only the corner handles stay on the preview', (await sr((r) => [...r.querySelectorAll('.field')].find((f) => f.textContent.startsWith('Shape'))?.offsetParent === null)) && !(await gripAt('e')) && !!(await gripAt('se')));
  // a second one, on another slide, kept for later
  await sr((r) => [...r.querySelectorAll('button')].find((b) => b.textContent === 'Take a snapshot').click());
  await p.waitForTimeout(300);
  await p.keyboard.press('ArrowRight'); // in the picker: the next slide
  await p.keyboard.press('ArrowRight');
  await p.waitForTimeout(400);
  await p.mouse.move(sx(80), sy(150));
  await p.mouse.down();
  await p.mouse.move(sx(500), sy(400), { steps: 5 });
  await p.mouse.up();
  await clickText('Save for later');
  await p.waitForTimeout(300);
  d = await dbg();
  check('snapshot: "Save for later" keeps it in the list and leaves the shown part as it was', d.snapshots.length === 2 && d.snapshot === 0 && d.snapshots[1].slide === 4, JSON.stringify(d.snapshots.map((s) => s.slide)));
  check('snapshot: the list shows a small picture of each', (await sr((r) => r.querySelectorAll('.snap').length)) === 2);
  await sr((r) => r.querySelector('.panel').focus());
  await p.keyboard.press('ArrowRight');
  await p.waitForTimeout(300);
  check('keys: in Specific mode → goes to the next snapshot (and its slide)', (await dbg()).snapshot === 1 && (await dbg()).index === 4);
  await p.keyboard.press('s');
  await p.waitForTimeout(200);
  await p.keyboard.press('Escape');
  check('snapshot: Escape closes the picker without keeping anything', (await sr((r) => r.querySelector('.picker').hidden)) && (await dbg()).snapshots.length === 2);
  await sr((r) => r.querySelectorAll('.snap-del')[1].click());
  check('snapshot: × deletes one; the list and the shown part follow', (await dbg()).snapshots.length === 1 && (await dbg()).snapshot === 0);
  // taken and presented on the spot while the card is hidden: it must appear in the video
  await sr((r) => r.querySelector('.panel').focus());
  await p.keyboard.press('p');
  await waitFor(p, (k) => window[k]?.().deck.visible === false, DEBUG, 3000);
  await p.keyboard.press('s');
  await p.waitForTimeout(400);
  const stage2 = await sr((r) => { const b = r.querySelector('.stage-pic').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  await p.mouse.move(stage2.x + stage2.w * 0.1, stage2.y + stage2.h * 0.3);
  await p.mouse.down();
  await p.mouse.move(stage2.x + stage2.w * 0.5, stage2.y + stage2.h * 0.6, { steps: 5 });
  await p.mouse.up();
  await clickText('Present this part');
  check('snapshot: presenting a snapshot while the card is hidden shows it in the video at once', await waitFor(p, (k) => window[k]?.().deck.visible === true && !!window[k]().deck.card, DEBUG, 3000) && (await dbg()).snapshot === (await dbg()).snapshots.length - 1);
  await shot('snapshot-picker-2');
  await sr((r) => r.querySelectorAll('.snap-del')[r.querySelectorAll('.snap-del').length - 1].click());
  await clickText('Entire presentation');
  check('modes: "Entire presentation" goes back to whole slides', (await dbg()).mode === 'entire' && Math.abs((await dbg()).zoom - 1) < 0.001);
  await clickText('Specific part');
  check('modes: "Specific part" shows the snapshot again', (await dbg()).mode === 'specific' && (await dbg()).snapshot === 0);
  await clickText('Entire presentation');

  // ---- hands: two fingers move the card; nothing else they do changes it
  const aspect = 16 / 9;
  const K = (t, pose, x, y) => ({ t, pose, x, y });
  const at = (keys, t) => {
    let i = -1;
    keys.forEach((k, n) => k.t <= t && (i = n));
    if (i < 0) return null;
    const a = keys[i];
    const b = keys[i + 1];
    if (!b || b.pose !== a.pose) return a;
    const u = (t - a.t) / (b.t - a.t);
    return { ...a, x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  };
  const play = async (left, right, seconds) => {
    for (let t = 0; t <= seconds; t += 0.066) {
      const hands = [];
      for (const [label, keys] of [['Left', left], ['Right', right]]) {
        const k = at(keys, t);
        if (k && k.pose !== 'lost') hands.push(poseHand(k.pose, { x: k.x, y: k.y }, label, aspect));
      }
      await p.evaluate(([h, src]) => window.postMessage({ source: src, hands: h }, '*'), [hands, `${ID}-test`]);
      await p.waitForTimeout(55);
    }
  };
  // in the middle and not too big, so the move has room inside the picture
  await clickText('Centre');
  await slider(1, 0.5);
  await p.waitForTimeout(900);
  d = await dbg();
  const frameH = onCard.h;
  const before = mid(d.card);
  const TX = aspect / 2 - 0.2;
  await play([K(0, 'two', TX, 0.55), K(0.6, 'two', TX, 0.55), K(1.6, 'two', TX + 0.3, 0.45), K(2.2, 'two', TX + 0.3, 0.45)], [], 2.4);
  check('hands: while two fingers hold it, the panel says "Moving it"', (await status()) === 'Moving it', await status());
  await play([K(0, 'open', TX + 0.3, 0.45), K(0.5, 'open', TX + 0.3, 0.45)], [], 0.6);
  await p.waitForTimeout(500);
  const after = mid((await dbg()).card);
  check('hands: two fingers up and moving the hand moves the card as far as the hand moved (0.3 across = 216 px the other way in the sent video, 0.1 up = 72 px up)', Math.abs(after.x - before.x + 0.3 * frameH) < 12 && Math.abs(after.y - before.y + 0.1 * frameH) < 12, `moved ${Math.round(after.x - before.x)}, ${Math.round(after.y - before.y)}`);
  const i0 = (await dbg()).index;
  const size0 = (await dbg()).size;
  await play([K(0, 'open', 1.3, 0.5), K(0.4, 'open', 1.3, 0.5), K(0.7, 'open', 0.8, 0.5), K(1.2, 'open', 0.8, 0.5)], [], 1.3);
  await play([K(0, 'open', aspect / 2 - 0.15, 0.6), K(0.3, 'pinch', aspect / 2 - 0.15, 0.6), K(0.9, 'pinch', aspect / 2 - 0.15, 0.6), K(1.9, 'pinch', aspect / 2 - 0.3, 0.6)], [K(0, 'open', aspect / 2 + 0.15, 0.6), K(0.3, 'pinch', aspect / 2 + 0.15, 0.6), K(0.9, 'pinch', aspect / 2 + 0.15, 0.6), K(1.9, 'pinch', aspect / 2 + 0.3, 0.6)], 2.1);
  check('hands: a swipe does not change the slide, and pinching both hands and spreading them makes the card bigger', (await dbg()).index === i0 && (await dbg()).size > size0 + 0.1, `${size0} -> ${(await dbg()).size}`);
  // "Lock my gestures": the hands do nothing until unlocked
  await clickText('Lock my gestures');
  const lockedAt = mid((await dbg()).card);
  await play([K(0, 'two', TX, 0.55), K(0.6, 'two', TX, 0.55), K(1.6, 'two', TX + 0.3, 0.45), K(2.2, 'two', TX + 0.3, 0.45)], [], 2.4);
  await p.waitForTimeout(400);
  const lockedEnd = mid((await dbg()).card);
  check('lock: with "Lock my gestures" on, two fingers do not move the card, and the panel says so', (await debug()).locked === true && Math.abs(lockedEnd.x - lockedAt.x) < 4 && Math.abs(lockedEnd.y - lockedAt.y) < 4 && (await status()) === 'Gestures locked', `${await status()}; moved ${Math.round(lockedEnd.x - lockedAt.x)}`);
  await clickText('Unlock my gestures');
  check('lock: "Unlock my gestures" gives the hands back', (await debug()).locked === false && (await sr((r) => r.querySelector('.lock').textContent)) === 'Lock my gestures');

  // ---- the mouse on the preview: drag to place, scroll to resize
  await clickText('Centre');
  await slider(1, 0.5);
  await p.waitForTimeout(900);
  const pv = await sr((r) => { const c = r.querySelector('.preview'); c.scrollIntoView({ block: 'center' }); const b = c.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  const m0 = mid((await dbg()).card);
  await p.mouse.move(pv.x + pv.w / 2, pv.y + pv.h / 2);
  await p.mouse.down();
  for (let i = 1; i <= 8; i++) await p.mouse.move(pv.x + pv.w / 2 + (pv.w * 0.2 * i) / 8, pv.y + pv.h / 2 + (pv.h * 0.1 * i) / 8);
  await p.mouse.up();
  await p.waitForTimeout(700);
  const m1 = mid((await dbg()).card);
  check('mouse: dragging the slide on "What others see" moves it the same way in the sent video', Math.abs(m1.x - m0.x - 0.2 * onCard.w) < 25 && Math.abs(m1.y - m0.y - 0.1 * frameH) < 20, `moved ${Math.round(m1.x - m0.x)}, ${Math.round(m1.y - m0.y)}`);
  const sz = (await dbg()).size;
  await p.mouse.move(pv.x + pv.w * 0.7, pv.y + pv.h * 0.6);
  await p.mouse.wheel(0, 200);
  await p.waitForTimeout(200);
  check('mouse: scrolling down on it makes it smaller', (await dbg()).size < sz - 0.05);
  await clickText('Right');
  await slider(1, 0.8);

  // ---- an Excel workbook still works, and a wrong file is refused
  await p.locator(`#${PANEL} input[type="file"][accept^=".pptx"]`).setInputFiles({ name: 'notes.pptx', mimeType: 'application/octet-stream', buffer: Buffer.from('this is not a presentation') });
  check('files: a file that is not a .pptx or .xlsx is refused with a plain reason, and the slides already open stay', await waitFor(p, (k) => /notes\.pptx: This is not a \.pptx or \.xlsx file/.test(window[k]?.().deck.error ?? ''), DEBUG) && (await dbg()).state === 'ready' && (await dbg()).visible);
  await clickText('Change file');
  await p.locator(`#${PANEL} input[type="file"][accept^=".pptx"]`).setInputFiles(fileURLToPath(new URL('../public/sample-dashboard.xlsx', import.meta.url)));
  check('files: an Excel workbook opens too (one slide per visible sheet)', await waitFor(p, (k) => window[k]?.().deck.kind === 'xlsx' && window[k]().deck.state === 'ready' && window[k]().deck.slides.length === 4, DEBUG), JSON.stringify((await dbg()).slides));
  const deckB64 = readFileSync(fileURLToPath(new URL('../public/sample-deck.pptx', import.meta.url))).toString('base64');
  await sr((r, b) => {
    const bytes = Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'Dropped deck.pptx', { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }));
    r.querySelector('.panel').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, deckB64);
  check('files: a .pptx dropped on the panel opens', await waitFor(p, (k) => window[k]?.().deck.file === 'Dropped deck.pptx' && window[k]().deck.state === 'ready', DEBUG));

  // ---- pasted text: the Text tab; typing only types; shown only on Show; font and size; a real keyboard paste
  const tabNow = () => sr((r) => [...r.querySelectorAll('.tab')].find((t) => t.getAttribute('aria-selected') === 'true')?.textContent ?? '');
  const ink = { ink: [32, 33, 36] };
  await p.evaluate(() => { window.meetKeys = 0; document.addEventListener('keydown', () => { window.meetKeys++; }); });
  const slidesBefore = await dbg();
  await clickText('Text');
  check('text: the Text tab has a box, a font list and a size; "Show in my video" is off while the box is empty', (await tabNow()) === 'Text' && (await sr((r) => !!r.querySelector('.text-box') && r.querySelectorAll('.select option').length >= 3 && [...r.querySelectorAll('button')].find((b) => b.textContent === 'Show in my video' && b.offsetParent !== null)?.disabled === true)));
  await sr((r) => r.querySelector('.text-box').focus());
  const typed = 'Speed please: press E, S and P';
  await p.keyboard.type(typed);
  await p.waitForTimeout(500);
  d = await dbg();
  check('text: typing in the box only types: the slide, the mode and the video stay as they were, and Meet\'s page hears no keys', d.index === slidesBefore.index && d.mode === slidesBefore.mode && d.visible && d.shown === 'slides' && (await p.evaluate(() => window.meetKeys)) === 0 && (await sr((r) => r.querySelector('.text-box').value)) === typed, `meet heard ${await p.evaluate(() => window.meetKeys)} keys; ${JSON.stringify({ index: d.index, mode: d.mode, shown: d.shown })}`);
  check('text: the words are drawn (a preview in the panel) but not put in the video until Show', (await debug()).text.ready && (await dbg()).shown === 'slides' && (await sr((r) => !r.querySelector('.text-preview').hidden)));
  await clickText('Show in my video');
  check('text: "Show in my video" puts the text on its own card in the video, beside the slide (which stays)', await waitFor(p, (k) => window[k]?.().text.visible && !!window[k]().text.card && window[k]().deck.visible && window[k]().deck.shown === 'slides', DEBUG));
  await p.waitForTimeout(900);
  let tcard = (await debug()).text.card;
  const t1 = await region(tcard, ink);
  check('text: on a white card with dark writing, its height set by the text size (one line at 40 on a 720 video: 88 px)', t1.light > 0.6 && t1.ink.n > 100 && Math.abs(tcard.h - 88) < 5, `${(t1.light * 100).toFixed(0)}% light, ${t1.ink.n} ink, ${tcard.w.toFixed(0)}x${tcard.h.toFixed(0)}`);
  await shot('text-shown');
  await slider(0, 80);
  await p.waitForTimeout(900);
  const tcard2 = (await debug()).text.card;
  check('text: a bigger size makes the writing bigger in the video (and it wraps at about 60% of the width)', tcard2.h > tcard.h * 1.9 && tcard2.w <= 0.66 * 1280, `${tcard.h.toFixed(0)} -> ${tcard2.h.toFixed(0)} tall, ${tcard2.w.toFixed(0)} wide`);
  const fonts = await sr((r) => [...r.querySelectorAll('.select option')].map((o) => o.value));
  const mono = fonts.includes('Courier New') ? 'Courier New' : fonts[fonts.length - 1];
  await sr((r, f) => { const s = r.querySelector('.select'); s.value = f; s.dispatchEvent(new Event('change', { bubbles: true })); }, mono);
  await p.waitForTimeout(900);
  const tcard3 = (await debug()).text.card;
  check(`text: another font (${mono}) changes the writing in the video`, (await debug()).text.font === mono && (Math.abs(tcard3.w - tcard2.w) > 10 || Math.abs(tcard3.h - tcard2.h) > 10), `${tcard2.w.toFixed(0)}x${tcard2.h.toFixed(0)} -> ${tcard3.w.toFixed(0)}x${tcard3.h.toFixed(0)}`);
  const inkAt = async () => { const c = (await debug()).text.card; const g = await region(c, ink); return (g.ink.x - c.x) / c.w; };
  check('text: it starts centred in the card', (await debug()).text.align === 'centre' && Math.abs((await inkAt()) - 0.5) < 0.08, (await inkAt()).toFixed(2));
  await sr((r) => r.querySelector('[aria-label="Align the text left"]').click());
  await p.waitForTimeout(700);
  const leftX = await inkAt();
  await sr((r) => r.querySelector('[aria-label="Align the text right"]').click());
  await p.waitForTimeout(700);
  const rightX = await inkAt();
  check('text: Align Left and Right move the lines to that side of the card in the video (not mirrored)', leftX < 0.47 && rightX > 0.53, `${leftX.toFixed(2)} / ${rightX.toFixed(2)}`);
  await sr((r) => r.querySelector('[aria-label="Align the text centre"]').click());
  await sr((r) => r.querySelector('.panel').focus());
  await p.keyboard.press('ArrowDown');
  check('text: with the panel focused (not the box), ↓ makes the text smaller', (await debug()).text.size === 74, String((await debug()).text.size));
  // a real paste from the clipboard (the keyboard shortcut), on the panel: the words replace the box's, not yet shown
  const pasted = 'Pasted from the clipboard: Q3 revenue up 12%';
  await p.evaluate((t) => navigator.clipboard.writeText(t), pasted);
  await clickText('Slides');
  await sr((r) => r.querySelector('.panel').focus());
  await p.keyboard.press('ControlOrMeta+V');
  check('paste: a real keyboard paste of words on the panel opens the Text tab with them', await waitFor(p, ([id, t]) => document.getElementById(id)?.shadowRoot?.querySelector('.text-box')?.value === t, [PANEL, pasted], 3000) && (await tabNow()) === 'Text' && (await debug()).text.chars === pasted.length);
  await p.waitForTimeout(600);
  check('paste: pasted while text was in the video, the text card leaves the video (the slide stays): the new words wait for Show', (await debug()).text.visible === false && (await debug()).text.card === null && (await dbg()).visible, `text visible ${(await debug()).text.visible}, card ${JSON.stringify((await debug()).text.card)}`);
  await clickText('Show in my video');
  await waitFor(p, (k) => window[k]?.().text.visible, DEBUG);
  // long text: made smaller to fit, never taller than the video
  await sr((r, t) => { const b = r.querySelector('.text-box'); b.value = t; b.dispatchEvent(new Event('input', { bubbles: true })); }, Array.from({ length: 60 }, (_, i) => `Line ${i + 1}: the quick brown fox jumps over the lazy dog.`).join('\n'));
  await p.waitForTimeout(1200);
  tcard = (await debug()).text.card;
  check('text: a long text is made smaller to fit the video, and the panel says so', ['shrunk', 'cut'].includes((await debug()).text.fit) && tcard.h <= 0.92 * 720 && /smaller to fit|only the start/.test(await panelText()), `${(await debug()).text.fit}, ${tcard.h.toFixed(0)} tall`);

  await clickText('Hide from my video');
  check('text: "Hide from my video" on the Text tab takes only the text out; the slide stays', await waitFor(p, (k) => window[k]?.().text.visible === false, DEBUG) && (await dbg()).visible);

  // ---- pasted pictures: the Picture tab; shown only on Show; zoom; moved by the hand; dropped files; refused kinds
  const makePng = () => p.evaluate(async () => {
    const c = new OffscreenCanvas(800, 450);
    const x = c.getContext('2d');
    x.fillStyle = '#e53935';
    x.fillRect(0, 0, 400, 450);
    x.fillStyle = '#1e40af';
    x.fillRect(400, 0, 400, 450);
    const b = await c.convertToBlob({ type: 'image/png' });
    return Array.from(new Uint8Array(await b.arrayBuffer()));
  });
  const png = await makePng();
  await p.evaluate(async (bytes) => navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(bytes)], { type: 'image/png' }) })]), png);
  await sr((r) => r.querySelector('.panel').focus());
  await p.keyboard.press('ControlOrMeta+V');
  check('paste: a real keyboard paste of a picture (no words on the clipboard) opens the Picture tab with it, not yet shown', await waitFor(p, (k) => window[k]?.().pic.state === 'ready', DEBUG, 5000) && (await tabNow()) === 'Picture' && (await debug()).pic.name === 'Pasted picture' && (await debug()).pic.width === 800 && (await dbg()).shown === 'slides');
  await clickText('Show in my video');
  check('picture: "Show in my video" puts the picture in the video, in place of the slide', await waitFor(p, (k) => window[k]?.().deck.shown === 'picture' && window[k]().deck.visible, DEBUG));
  await clickText('Centre');
  await slider(1, 0.5);
  await p.waitForTimeout(900);
  let pcard = (await dbg()).card;
  const colours = { red: [229, 57, 53], blue: [30, 64, 175] };
  const pr = await region(pcard, colours);
  check('picture: it is in the video the right way round (the red half on the left), with no slide label', pr.red.n > 1000 && pr.blue.n > 1000 && pr.red.x < pr.blue.x && Math.abs(pcard.w / pcard.h - 16 / 9) < 0.03, JSON.stringify({ red: pr.red, blue: pr.blue }));
  await shot('picture-shown');
  await sr((r) => r.querySelector('.panel').focus());
  await p.keyboard.press('+');
  await p.keyboard.press('+');
  check('picture: + zooms into it (the box on its thumbnail), 0 shows it whole', Math.abs((await debug()).pic.zoom - 1.5625) < 0.01 && (await (async () => { await p.keyboard.press('0'); return (await debug()).pic.zoom === 1; })()));
  const pBefore = mid((await dbg()).card);
  await play([K(0, 'two', TX, 0.55), K(0.6, 'two', TX, 0.55), K(1.6, 'two', TX + 0.3, 0.45), K(2.2, 'two', TX + 0.3, 0.45)], [], 2.4);
  await play([K(0, 'open', TX + 0.3, 0.45), K(0.5, 'open', TX + 0.3, 0.45)], [], 0.6);
  await p.waitForTimeout(500);
  const pAfter = mid((await dbg()).card);
  check('picture: two fingers move the picture card as they move a slide', Math.abs(pAfter.x - pBefore.x + 0.3 * frameH) < 12 && Math.abs(pAfter.y - pBefore.y + 0.1 * frameH) < 12, `moved ${Math.round(pAfter.x - pBefore.x)}, ${Math.round(pAfter.y - pBefore.y)}`);
  await p.evaluate(async (bytes) => navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(bytes)], { type: 'image/png' }) })]), png);
  await sr((r) => r.querySelector('.panel').focus());
  await p.keyboard.press('ControlOrMeta+V');
  const hidPic = await waitFor(p, (k) => window[k]?.().deck.visible === false && window[k]().pic.state === 'ready', DEBUG, 5000);
  await p.waitForTimeout(600);
  const afterPic = await region({ x: 0, y: 0, w: 2000, h: 2000 }, colours);
  check('paste: a picture pasted while a picture is in the video takes the card out: the new one waits for Show', hidPic && afterPic.red.n < 100, `visible ${(await dbg()).visible}, shown ${(await dbg()).shown}, pic ${(await debug()).pic.state}, red ${afterPic.red.n}`);
  const dropFile = (name, type, bytes) => sr((r, a) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(a.bytes)], a.name, { type: a.type }));
    r.querySelector('.panel').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, { name, type, bytes });
  await clickText('Slides');
  await dropFile('chart.png', 'image/png', png);
  check('picture: a picture dropped on the panel opens in the Picture tab (a .pptx would open in Slides)', await waitFor(p, (k) => window[k]?.().pic.name === 'chart.png' && window[k]().pic.state === 'ready', DEBUG) && (await tabNow()) === 'Picture');
  await dropFile('drawing.svg', 'image/svg+xml', Array.from(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')));
  check('picture: an SVG is refused with a plain reason, and the picture already open stays', await waitFor(p, (k) => /drawing\.svg: .*SVG/.test(window[k]?.().pic.error ?? ''), DEBUG) && (await debug()).pic.state === 'ready' && (await debug()).pic.name === 'chart.png', (await debug()).pic.error);
  // words and a picture together (as Office copies are): the words win
  await p.evaluate(async (bytes) => navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob(['Words and a picture'], { type: 'text/plain' }), 'image/png': new Blob([new Uint8Array(bytes)], { type: 'image/png' }) })]), png);
  await sr((r) => r.querySelector('.panel').focus());
  await p.keyboard.press('ControlOrMeta+V');
  check('paste: a clipboard with words and a picture (as from PowerPoint or Word) goes to Text, as words', await waitFor(p, (k) => window[k]?.().text.chars === 19, DEBUG, 3000) && (await tabNow()) === 'Text' && (await debug()).pic.name === 'chart.png', JSON.stringify((await debug()).text));
  // a paste outside the panel (Meet's chat, say) is not taken
  const charsBefore = (await debug()).text.chars;
  await p.evaluate(() => { const t = document.createElement('textarea'); t.id = 'chat'; document.body.append(t); t.focus(); });
  await p.evaluate((t) => navigator.clipboard.writeText(t), 'a message for the chat');
  await p.keyboard.press('ControlOrMeta+V');
  await p.waitForTimeout(300);
  check('paste: a paste into a text box outside the panel goes there, and the panel takes nothing', (await p.evaluate(() => document.getElementById('chat').value)) === 'a message for the chat' && (await debug()).text.chars === charsBefore && (await debug()).pic.name === 'chart.png');
  await p.evaluate(() => document.getElementById('chat').remove());
  // back to the slides
  await clickText('Slides');
  await clickText('Show in my video');
  check('tabs: back on Slides, "Show in my video" puts the slide back in the video', await waitFor(p, (k) => window[k]?.().deck.shown === 'slides' && window[k]().deck.visible, DEBUG) && (await sr((r) => [...r.querySelectorAll('.tab.live')].map((t) => t.textContent).join())) === 'Slides');

  // ---- the text beside the slide: its own card and place; the hands take the card nearest them
  const tx = async () => (await debug()).text;
  await clickText('Text');
  const capWords = 'Caption check: revenue up';
  await sr((r, t) => { const b = r.querySelector('.text-box'); b.value = t; b.dispatchEvent(new Event('input', { bubbles: true })); }, capWords);
  await slider(0, 40);
  await p.waitForTimeout(400);
  await clickText('Show in my video');
  check('beside: the text and the slide are both in the video', await waitFor(p, (k) => window[k]?.().text.visible && !!window[k]().text.card && window[k]().deck.visible, DEBUG));
  await p.waitForTimeout(900);
  const cc = (await tx()).card;
  const ccInk = await region(cc, ink);
  const slideNow = (await dbg()).card;
  const slidePart = await region({ x: slideNow.x, y: slideNow.y, w: slideNow.w, h: Math.min(slideNow.h, cc.y - slideNow.y) * 0.8 });
  check('beside: the text starts at the bottom, in the middle, a white card with dark writing; the slide is still in the video above it', Math.abs(mid(cc).x - 640) < 12 && cc.y + cc.h > 0.9 * 720 && ccInk.light > 0.5 && ccInk.ink.n > 80 && slidePart.light > 0.4, `text at ${Math.round(mid(cc).x)},${Math.round(cc.y)} ${Math.round(cc.w)}x${Math.round(cc.h)}, ${(ccInk.light * 100).toFixed(0)}% light, ink ${ccInk.ink.n}; slide ${(slidePart.light * 100).toFixed(0)}% light`);
  check('beside: the two tabs that are in the video (Slides and Text) are picked out', (await sr((r) => [...r.querySelectorAll('.tab.live')].map((t) => t.textContent).join())) === 'Text,Slides');
  await shot('text-and-slide');
  // the hands: two fingers on the text move the text, not the slide
  const slideAt = mid((await dbg()).card);
  const capAt = mid((await tx()).card);
  const CX = aspect - capAt.x / 720;
  const CY = capAt.y / 720;
  await play([K(0, 'two', CX, CY), K(0.6, 'two', CX, CY), K(1.6, 'two', CX + 0.3, CY - 0.15), K(2.2, 'two', CX + 0.3, CY - 0.15)], [], 2.4);
  await play([K(0, 'open', CX + 0.3, CY - 0.15), K(0.5, 'open', CX + 0.3, CY - 0.15)], [], 0.6);
  await p.waitForTimeout(500);
  const capMoved = mid((await tx()).card);
  const slideStill = mid((await dbg()).card);
  check('beside: two fingers on the text move the text (as far as the hand), and leave the slide where it was', Math.abs(capMoved.x - capAt.x + 0.3 * 720) < 15 && Math.abs(capMoved.y - capAt.y + 0.15 * 720) < 15 && Math.abs(slideStill.x - slideAt.x) < 3 && Math.abs(slideStill.y - slideAt.y) < 3, `text moved ${Math.round(capMoved.x - capAt.x)}, ${Math.round(capMoved.y - capAt.y)}; slide ${Math.round(slideStill.x - slideAt.x)}`);
  await clickText('Lock my gestures');
  await play([K(0, 'two', CX + 0.3, CY - 0.15), K(0.6, 'two', CX + 0.3, CY - 0.15), K(1.6, 'two', CX, CY), K(2.2, 'two', CX, CY)], [], 2.4);
  await p.waitForTimeout(400);
  check('beside: "Lock my gestures" locks the text card too', Math.abs(mid((await tx()).card).x - capMoved.x) < 3);
  await clickText('Unlock my gestures');
  await clickText('Top');
  await p.waitForTimeout(900);
  const capTop = (await tx()).card;
  check('beside: Top puts the text at the top (keeping where it is across)', capTop.y < 0.08 * 720 && (await tx()).vplace === 'top' && Math.abs(mid(capTop).x - capMoved.x) < 6, `y ${Math.round(capTop.y)}, x ${Math.round(mid(capTop).x)}`);
  await sr((r) => [...r.querySelectorAll('[title="Centre as you see yourself in Meet"]')].find((b) => b.offsetParent !== null).click());
  await clickText('Bottom');
  await p.waitForTimeout(900);
  const capHome = (await tx()).card;
  check('beside: Centre and Bottom put it back at the bottom in the middle', Math.abs(mid(capHome).x - 640) < 6 && capHome.y + capHome.h > 0.9 * 720, `${Math.round(mid(capHome).x)}, ${Math.round(capHome.y + capHome.h)}`);
  // the mouse: dragging the text on "What others see" moves the text, not the slide
  const pv2 = await sr((r) => { const c = r.querySelector('.preview'); c.scrollIntoView({ block: 'center' }); const b = c.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  const slideBeforeDrag = mid((await dbg()).card);
  const cm = mid(capHome);
  await p.mouse.move(pv2.x + (cm.x / 1280) * pv2.w, pv2.y + (cm.y / 720) * pv2.h);
  await p.mouse.down();
  for (let i = 1; i <= 8; i++) await p.mouse.move(pv2.x + (cm.x / 1280) * pv2.w + (pv2.w * 0.15 * i) / 8, pv2.y + (cm.y / 720) * pv2.h - (pv2.h * 0.3 * i) / 8);
  await p.mouse.up();
  await p.waitForTimeout(700);
  const capDragged = mid((await tx()).card);
  check('beside: dragging the text on "What others see" moves the text, and not the slide', Math.abs(capDragged.x - cm.x - 0.15 * 1280) < 25 && Math.abs(capDragged.y - cm.y + 0.3 * 720) < 25 && Math.abs(mid((await dbg()).card).x - slideBeforeDrag.x) < 3, `text moved ${Math.round(capDragged.x - cm.x)}, ${Math.round(capDragged.y - cm.y)}`);
  // a paste into the text box itself goes in at the cursor, and waits for Show
  await p.evaluate((t) => navigator.clipboard.writeText(t), ' 12%');
  await sr((r) => { const b = r.querySelector('.text-box'); b.focus(); b.setSelectionRange(b.value.length, b.value.length); });
  await p.keyboard.press('ControlOrMeta+V');
  await p.waitForTimeout(500);
  check('beside: a paste into the text box goes in at the cursor, and the text waits for Show (the slide stays)', (await sr((r) => r.querySelector('.text-box').value)) === capWords + ' 12%' && (await tx()).visible === false && (await dbg()).visible, `${await sr((r) => r.querySelector('.text-box').value)}; visible ${(await tx()).visible}`);
  await clickText('Slides');

  // ---- sharing a window into the card: Chrome's picker is stood in for by a drawn window (left red, right blue, 1280x800)
  const installFakeScreen = () => p.evaluate(() => {
    window.screenMode = 'ok';
    navigator.mediaDevices.getDisplayMedia = async (opts) => {
      window.screenOpts = opts;
      if (window.screenHold) await new Promise((r) => { window.screenRelease = r; }); // Chrome's picker stays open until the test lets it go
      if (window.screenMode === 'cancel') throw new DOMException('Permission denied', 'NotAllowedError');
      const [lc, rc] = window.screenColors ?? ['rgb(229,57,53)', 'rgb(30,64,175)'];
      const c = document.createElement('canvas');
      c.width = 1280;
      c.height = 800;
      const x = c.getContext('2d');
      let n = 0;
      const paint = () => { x.fillStyle = lc; x.fillRect(0, 0, 640, 800); x.fillStyle = rc; x.fillRect(640, 0, 640, 800); x.fillStyle = '#fff'; x.fillRect(0, 0, 4 + (n++ % 8), 4); };
      paint();
      const timer = setInterval(paint, 66);
      const stream = c.captureStream(15);
      const t = stream.getVideoTracks()[0];
      Object.defineProperty(t, 'label', { value: window.screenLabel ?? 'Test window' });
      const stop = t.stop.bind(t);
      t.stop = () => { clearInterval(timer); stop(); };
      window.screenTrack = t;
      return stream;
    };
    window.endScreen = () => window.screenTrack.dispatchEvent(new Event('ended'));
  });
  const scr = async () => (await debug()).screen;
  await installFakeScreen();
  await clickText('Screen');
  check('screen: a Screen tab offers "Share a window", with a warning about sharing the call itself; nothing is shared yet', (await tabNow()) === 'Screen' && (await sr((r) => [...r.querySelectorAll('button')].some((b) => b.textContent === 'Share a window' && b.offsetParent !== null) && /holds this call/.test(r.querySelector('.panel').textContent))) && (await scr()).state === 'idle');
  await p.evaluate(() => { window.screenMode = 'cancel'; });
  await clickText('Share a window');
  check('screen: closing the picker shares nothing, says so plainly, and leaves the slide in the video', await waitFor(p, (k) => /Nothing was shared/.test(window[k]?.().screen.error ?? ''), DEBUG, 5000) && (await scr()).state === 'idle' && (await dbg()).shown === 'slides' && (await dbg()).visible);
  await p.evaluate(() => { window.screenMode = 'ok'; });
  await clickText('Share a window');
  check('screen: choosing a window starts the share; the picker was asked to leave out this tab and whole screens, and no sound', await waitFor(p, (k) => window[k]?.().screen.state === 'live' && window[k]().screen.width === 1280, DEBUG, 8000) && (await scr()).name === 'Test window' && (await p.evaluate(() => window.screenOpts.selfBrowserSurface === 'exclude' && window.screenOpts.monitorTypeSurfaces === 'exclude' && window.screenOpts.audio === false)), JSON.stringify(await scr()));
  await p.waitForTimeout(500);
  check('screen: the panel shows a live copy of the window, and it is not in the video until Show (the slide stays)', (await sr((r) => { const t = r.querySelector('.panel [aria-label*="Test window"]'); return !!t && t.offsetParent !== null && t.width > 100; })) && (await dbg()).shown === 'slides');
  await shot('screen-tab');
  await clickText('Show in my video');
  check('screen: "Show in my video" puts the window on the card, in place of the slide', await waitFor(p, (k) => window[k]?.().deck.shown === 'screen' && window[k]().deck.visible && !!window[k]().deck.card, DEBUG));
  await p.waitForTimeout(900);
  const scard = (await dbg()).card;
  const sr1 = await region(scard, colours);
  check('screen: it is in the video the right way round (the red half on the left), in the window\'s shape (1280 x 800), with no label', sr1.red.n > 1000 && sr1.blue.n > 1000 && sr1.red.x < sr1.blue.x && Math.abs(scard.w / scard.h - 1.6) < 0.03, JSON.stringify({ red: sr1.red, blue: sr1.blue, shape: (scard.w / scard.h).toFixed(3) }));
  check('screen: the Screen tab is picked out as the one in the video', (await sr((r) => [...r.querySelectorAll('.tab.live')].map((t) => t.textContent).join())) === 'Screen');
  await sr((r) => r.querySelector('.panel').focus());
  await p.keyboard.press('+');
  await p.keyboard.press('+');
  await p.waitForTimeout(500);
  const zoomed = await scr();
  check('screen: + zooms into the window (the box on its copy), 0 shows it whole', Math.abs(zoomed.zoom - 1.5625) < 0.01 && zoomed.crop.w < 1000 && (await (async () => { await p.keyboard.press('0'); return (await scr()).zoom === 1; })()), `zoom ${zoomed.zoom}`);
  // ---- "Share something else": pick another window while sharing; the shared one stays in the video until the new one comes
  const colours2 = { green: [16, 185, 129], yellow: [250, 204, 21] };
  check('screen: while a window is shared the panel offers "Share something else" (and "Stop sharing")', await sr((r) => ['Share something else', 'Stop sharing'].every((t) => [...r.querySelectorAll('button')].some((b) => b.textContent === t && b.offsetParent !== null))));
  await p.evaluate(() => { window.firstScreenTrack = window.screenTrack; window.screenHold = true; window.screenColors = ['rgb(16,185,129)', 'rgb(250,204,21)']; window.screenLabel = 'Second window'; });
  await clickText('Share something else');
  await p.waitForTimeout(600);
  const during = await region((await dbg()).card ?? { x: 0, y: 0, w: 1, h: 1 }, { ...colours, ...colours2 });
  check('screen: while Chrome\'s picker is open the first window is still shared and still in the video (nothing flickers out)', (await scr()).asking === true && (await scr()).state === 'live' && (await scr()).name === 'Test window' && (await dbg()).visible && !!(await dbg()).card && during.red.n > 1000 && during.green.n < 100, JSON.stringify({ red: during.red.n, green: during.green.n, scr: (await scr()).state }));
  check('screen: and the button says that Chrome\'s box is waiting', await sr((r) => [...r.querySelectorAll('button')].some((b) => /Chrome box/.test(b.textContent) && b.disabled)));
  await p.evaluate(() => { window.screenHold = false; window.screenRelease(); });
  check('screen: choosing another window replaces the first: the new picture is on the card, the old share ended, and it stays shown', await waitFor(p, (k) => window[k]?.().screen.name === 'Second window' && window[k]().screen.asking === false, DEBUG, 8000) && (await p.evaluate(() => window.firstScreenTrack.readyState)) === 'ended' && (await dbg()).shown === 'screen' && (await dbg()).visible);
  await p.waitForTimeout(700);
  const after2 = await region((await dbg()).card, { ...colours, ...colours2 });
  check('screen: the video now shows the second window (green and yellow, not red and blue)', after2.green.n > 1000 && after2.yellow.n > 1000 && after2.red.n < 100, JSON.stringify({ green: after2.green.n, red: after2.red.n }));
  await p.evaluate(() => { window.screenMode = 'cancel'; });
  await clickText('Share something else');
  await p.waitForTimeout(500);
  check('screen: closing the picker while sharing changes nothing and says nothing: the second window stays shared and shown', (await scr()).state === 'live' && (await scr()).name === 'Second window' && (await scr()).error === '' && (await dbg()).visible && (await scr()).asking === false);
  await p.evaluate(() => { window.screenMode = 'ok'; window.screenColors = undefined; window.screenLabel = undefined; });
  await p.evaluate(() => window.endScreen());
  check('screen: Chrome\'s "Stop sharing" ends it: the card leaves the video, and the panel offers to share again', await waitFor(p, (k) => window[k]?.().screen.state === 'idle' && window[k]().deck.visible === false, DEBUG, 5000) && (await sr((r) => [...r.querySelectorAll('button')].some((b) => b.textContent === 'Share a window' && b.offsetParent !== null))));
  await p.waitForTimeout(700);
  check('screen: and the video is just the camera again', (await region({ x: 0, y: 0, w: 2000, h: 2000 }, colours)).red.n < 100 && (await dbg()).card === null);
  await clickText('Share a window');
  await waitFor(p, (k) => window[k]?.().screen.state === 'live', DEBUG, 8000);
  await clickText('Show in my video');
  await waitFor(p, (k) => window[k]?.().deck.shown === 'screen' && window[k]().deck.visible, DEBUG);
  await clickText('Stop sharing');
  check('screen: "Stop sharing" in the panel stops it and takes the card out of the video, and Chrome\'s share ends', await waitFor(p, (k) => window[k]?.().screen.state === 'idle' && window[k]().deck.visible === false, DEBUG, 5000) && (await p.evaluate(() => window.screenTrack.readyState)) === 'ended');
  await clickText('Slides');
  await clickText('Show in my video');
  check('screen: back on Slides, the slide shows again', await waitFor(p, (k) => window[k]?.().deck.shown === 'slides' && window[k]().deck.visible, DEBUG));

  // ---- sharing an Android phone. The suite has no phone, so a stand-in PhoneLink writes REAL H.264 video (Chrome's own encoder: a portrait
  // picture, red on the left and blue on the right, with a small square that moves so every picture differs). From there it is the real
  // path: the stream is read, cut into pictures, decoded by WebCodecs, drawn on a canvas, and shared like a window. Only the USB side
  // (Chrome's USB box, the phone's "Allow USB debugging", the phone's screen recorder) is proven with a real phone, not here.
  const h264 = await p.evaluate(async () => (typeof VideoEncoder !== 'undefined' && typeof VideoDecoder !== 'undefined' && (await VideoEncoder.isConfigSupported({ codec: 'avc1.42001f', width: 352, height: 640, bitrate: 1_500_000, framerate: 15, avc: { format: 'annexb' } })).supported) || false);
  check('phone: this Chrome can encode and decode H.264, so the phone checks can run (they use real video)', h264 === true);
  const installFakePhone = () => p.evaluate(() => {
    window.phoneOpens = 0;
    window.phoneAttempts = []; // the try number each time the recorder was asked for (0 first, then up after each stop at once)
    window.phoneBurst = false; // true: stream the pictures made by buildBurst at 120 a second by the clock, catching up in a burst after a stall
    window.phoneFailUntil = 0; // tries below this number stop at once, printing an error, as a phone's recorder does when it cannot start
    window.phoneClosed = false;
    window.phoneSay = [];
    window.phoneRecorderMs = 3000; // the real recorder stops after three minutes: this one after three seconds, so the reopening is seen
    let unplug;
    const gone = new Promise((r) => { unplug = r; });
    window.phoneUnplug = () => unplug();
    window.__inframePhoneTest = async (say) => {
      say('Fake phone: connecting…');
      window.phoneSay.push('hook');
      const W = 352, H = 640;
      return {
        name: 'Test phone',
        info: 'Test phone, Android 14',
        disconnected: gone,
        close: async () => { window.phoneClosed = true; },
        open: async (attempt) => {
          window.phoneAttempts.push(attempt);
          if (attempt < window.phoneFailUntil) return new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('ERROR: unable to configure the encoder (test)\n')); c.close(); } });
          window.phoneOpens++;
          if (window.phoneBurst && window.phoneBurstChunks) {
            const chunks = window.phoneBurstChunks;
            let timer = 0;
            return new ReadableStream({
              start(c) {
                const t0 = performance.now();
                let next = 0;
                timer = setInterval(() => {
                  const due = Math.floor(((performance.now() - t0) * 120) / 1000); // by the clock: a stall of the page is caught up in a burst, as USB events are
                  while (next <= due && next < chunks.length) c.enqueue(chunks[next++]);
                  if (next >= chunks.length) { clearInterval(timer); try { c.close(); } catch { /* closed */ } }
                }, 4);
              },
              cancel() { clearInterval(timer); },
            });
          }
          const canvas = document.createElement('canvas');
          canvas.width = W;
          canvas.height = H;
          const x = canvas.getContext('2d');
          let controller;
          let n = 0;
          let timer = 0;
          let enc;
          const stream = new ReadableStream({ start(c) { controller = c; }, cancel() { clearInterval(timer); try { enc.close(); } catch { /* closed */ } } });
          enc = new VideoEncoder({ output: (chunk) => { const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); try { controller.enqueue(b); } catch { /* the stream is closed */ } }, error: () => {} });
          enc.configure({ codec: 'avc1.42001f', width: W, height: H, bitrate: 1_500_000, framerate: 15, avc: { format: 'annexb' }, latencyMode: 'realtime' });
          const began = performance.now();
          timer = window.setInterval(() => {
            if (performance.now() - began > window.phoneRecorderMs) {
              clearInterval(timer);
              enc.flush().then(() => { try { enc.close(); controller.close(); } catch { /* closed */ } }, () => {});
              return;
            }
            x.fillStyle = 'rgb(229,57,53)';
            x.fillRect(0, 0, W / 2, H);
            x.fillStyle = 'rgb(30,64,175)';
            x.fillRect(W / 2, 0, W / 2, H);
            x.fillStyle = '#fff';
            x.fillRect(8 + (n % 10) * 8, 8, 16, 16);
            const f = new VideoFrame(canvas, { timestamp: n * 66_666 });
            enc.encode(f, { keyFrame: n % 15 === 0 });
            f.close();
            n++;
          }, 66);
          return stream;
        },
      };
    };
  });
  // the phone remote's stand-in for the USB side: the same RemoteLink phone-usb.ts gives, with the cable left out. What the tab sends is
  // recorded (window.remoteSent) and handed to the suite's own server (__remoteOut and friends), which a real phone page is connected to.
  const installFakeRemote = () => p.evaluate(() => {
    window.remoteSent = [];
    window.remoteClosed = 0;
    window.remoteHandlers = null;
    window.remoteSay = [];
    window.remoteActive = null;
    let unplug;
    const gone = new Promise((r) => { unplug = r; });
    window.remoteUnplug = () => unplug();
    window.__inframeRemoteTest = async (say) => {
      window.remoteActive = navigator.userActivation.isActive;
      window.remoteSay.push('hook');
      say('Fake phone: connecting…');
      return {
        name: window.remoteName || 'Test phone',
        listen: (h) => { window.remoteHandlers = h; },
        send: (t) => { window.remoteSent.push(t); window.__remoteOut?.(t); },
        sendPicture: (b) => {
          window.remoteSent.push('bytes:' + b.length);
          let s = '';
          for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
          window.__remotePic?.(btoa(s));
        },
        disconnected: gone,
        close: async () => { window.remoteClosed++; window.__remoteClose?.(); },
      };
    };
  });
  const phoneText = () => sr((r) => [...r.querySelectorAll('.deck > .hint')].map((h) => h.textContent).join(' '));
  const screenDrop = (r) => [...r.querySelectorAll('.drop')].find((d) => /Share a window/.test(d.textContent));
  await clickText('Screen');
  check('phone: the Screen tab offers "Share an Android phone" next to "Share a window", and says what to do on the phone', await sr((r) => ['Share a window', 'Share an Android phone'].every((t) => [...r.querySelectorAll('button')].some((b) => b.textContent === t && b.offsetParent !== null)) && /USB debugging/.test([...r.querySelectorAll('.drop')].find((d) => /Share a window/.test(d.textContent))?.textContent ?? '') && /Do Not Disturb/.test([...r.querySelectorAll('.drop')].find((d) => /Share a window/.test(d.textContent))?.textContent ?? '')));
  await installFakePhone();
  await clickText('Share an Android phone');
  check('phone: pressing it connects, and the panel is live with the phone\'s name, as a phone and not a window', await waitFor(p, (k) => window[k]?.().screen.state === 'live' && window[k]().screen.kind === 'phone' && window[k]().screen.name === 'Test phone', DEBUG, 20000), JSON.stringify((await scr())));
  const ph = await scr();
  check('phone: the picture is the phone\'s own size (352 x 640, portrait), decoded from real H.264', ph.width === 352 && ph.height === 640, `${ph.width} x ${ph.height}`);
  check('phone: it is not in the video until Show is pressed (the slide stays)', (await dbg()).shown === 'slides' && (await dbg()).visible === true);
  check('phone: the panel shows a live copy of it, named', await sr((r) => { const t = r.querySelector('.panel [aria-label*="Test phone"]'); return !!t && t.offsetParent !== null && t.width > 40 && t.height > 40; }));
  check('phone: the buttons offer to switch (Share something else, Share a phone) and Stop sharing, and the name is shown', await sr((r) => ['Share something else', 'Share a phone', 'Stop sharing'].every((t) => [...r.querySelectorAll('button')].some((b) => b.textContent === t && b.offsetParent !== null)) && [...r.querySelectorAll('.file-name')].some((n) => n.textContent === 'Test phone')));
  await clickText('Show in my video');
  await waitFor(p, (k) => window[k]?.().deck.shown === 'screen' && window[k]().deck.visible && !!window[k]().deck.card, DEBUG);
  await p.waitForTimeout(900);
  const phCard = (await dbg()).card;
  const phPx = await region(phCard, colours);
  check('phone: Show puts it on the card in the sent video the right way round (red on the left of blue), in the phone\'s portrait shape', phPx.red.n > 1000 && phPx.blue.n > 1000 && phPx.red.x < phPx.blue.x && Math.abs(phCard.w / phCard.h - 352 / 640) < 0.03, JSON.stringify({ red: phPx.red, blue: phPx.blue, shape: (phCard.w / phCard.h).toFixed(3) }));
  check('phone: the Screen tab is picked out as the one in the video, with a Hide button', (await sr((r) => [...r.querySelectorAll('.tab.live')].map((t) => t.textContent).join())) === 'Screen' && (await sr((r) => [...r.querySelectorAll('button')].some((b) => b.textContent === 'Hide from my video'))));
  await p.waitForTimeout(4300);
  check('phone: when the phone\'s recorder stops (it does after three minutes) it is started again, and the picture carries on', (await p.evaluate(() => window.phoneOpens)) >= 2 && (await scr()).state === 'live' && (await region((await dbg()).card, colours)).red.n > 1000);
  await clickText('Hide from my video');
  await p.waitForTimeout(700);
  check('phone: Hide takes it out of the video and keeps the phone connected', (await dbg()).visible === false && (await scr()).state === 'live' && (await p.evaluate(() => window.phoneClosed)) === false && (await region({ x: 0, y: 0, w: 4000, h: 4000 }, colours)).red.n < 200);
  await clickText('Stop sharing');
  check('phone: Stop sharing lets go of the phone (its link is closed) and goes back to the start screen', (await waitFor(p, (k) => window[k]?.().screen.state === 'idle', DEBUG, 5000)) && (await p.evaluate(() => window.phoneClosed)) === true && (await sr((r) => [...r.querySelectorAll('.drop')].find((d) => /Share a window/.test(d.textContent)).offsetParent !== null)));
  // the cable is pulled while it is in the video
  await installFakePhone();
  await clickText('Share an Android phone');
  await waitFor(p, (k) => window[k]?.().screen.state === 'live' && window[k]().screen.kind === 'phone', DEBUG, 20000);
  await clickText('Show in my video');
  await waitFor(p, (k) => window[k]?.().deck.shown === 'screen' && window[k]().deck.visible, DEBUG);
  await p.evaluate(() => window.phoneUnplug());
  check('phone: unplugged, the card leaves the video at once, the phone is let go, and the panel says why', (await waitFor(p, (k) => window[k]?.().screen.state === 'idle' && window[k]().deck.visible === false, DEBUG, 8000)) && (await p.evaluate(() => window.phoneClosed)) === true && /unplugged/.test(await phoneText()), await phoneText());
  await p.waitForTimeout(700);
  check('phone: ... and the video is just the camera again', (await region({ x: 0, y: 0, w: 4000, h: 4000 }, colours)).red.n < 200 && (await dbg()).card === null);
  // a recorder that stops at once (a phone whose encoder will not take the first size): it is asked for again, smaller each time
  await installFakePhone();
  await p.evaluate(() => { window.phoneFailUntil = 2; window.phoneRecorderMs = 60000; });
  await clickText('Share an Android phone');
  check('phone: a recorder that stops at once is tried again, with a higher try number each time (0, 1, 2), and when the third works the phone is shared', (await waitFor(p, (k) => window[k]?.().screen.state === 'live' && window[k]().screen.kind === 'phone', DEBUG, 25000)) && JSON.stringify(await p.evaluate(() => window.phoneAttempts)) === '[0,1,2]', JSON.stringify(await p.evaluate(() => window.phoneAttempts)));
  await clickText('Stop sharing');
  await waitFor(p, (k) => window[k]?.().screen.state === 'idle', DEBUG, 5000);
  // a recorder that never starts: four tries, then the phone's own words and its model, and nothing is shared
  await installFakePhone();
  await p.evaluate(() => { window.phoneFailUntil = 99; window.phoneRecorderMs = 60000; });
  await clickText('Share an Android phone');
  check('phone: a recorder that never starts is given up on after four tries, and the panel says what the phone said and which phone it is', (await waitFor(p, (id) => { const t = [...document.getElementById(id).shadowRoot.querySelectorAll('.deck > .hint')].map((h) => h.textContent).join(' '); return /keeps stopping/.test(t) && /unable to configure the encoder/.test(t) && /Test phone, Android 14/.test(t) && /Stop sharing/.test(t); }, PANEL, 25000)) && JSON.stringify(await p.evaluate(() => window.phoneAttempts)) === '[0,1,2,3]' && (await scr()).state === 'idle' && (await p.evaluate(() => window.phoneClosed)) === true, JSON.stringify(await p.evaluate(() => window.phoneAttempts)) + ' ' + (await phoneText()));
  check('phone: ... and the video is just the camera (nothing was shared)', (await dbg()).card === null && (await region({ x: 0, y: 0, w: 4000, h: 4000 }, colours)).red.n < 200);
  // fast scrolling on a 120 Hz phone while the page (Meet) is busy: a stall brings many pictures at once. They used to be thrown away until the
  // next key picture, and the phone sends one only every 10 seconds, so the card froze for up to 10 seconds. Six seconds of pictures with one key
  // picture at the start are made first (not on the clock of the share), then streamed by the clock.
  await p.evaluate(async () => {
    const W = 352, H = 640, N = 720;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const x = canvas.getContext('2d');
    const chunks = [];
    const enc = new VideoEncoder({ output: (chunk) => { const b = new Uint8Array(chunk.byteLength); chunk.copyTo(b); chunks.push(b); }, error: () => {} });
    enc.configure({ codec: 'avc1.42001f', width: W, height: H, bitrate: 3_000_000, framerate: 120, avc: { format: 'annexb' }, latencyMode: 'realtime' });
    for (let n = 0; n < N; n++) {
      x.fillStyle = 'rgb(229,57,53)';
      x.fillRect(0, 0, W / 2, H);
      x.fillStyle = 'rgb(30,64,175)';
      x.fillRect(W / 2, 0, W / 2, H);
      x.fillStyle = '#fff';
      x.fillRect(8 + (n % 40) * 7, 8 + ((n * 13) % 500), 16, 16); // every picture differs
      const f = new VideoFrame(canvas, { timestamp: n * 8333 });
      enc.encode(f, { keyFrame: n === 0 });
      f.close();
      while (enc.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 2));
    }
    await enc.flush();
    enc.close();
    window.phoneBurstChunks = chunks;
  });
  const phoneFrames = () => p.evaluate((k) => window[k]().screen.phoneFrames, DEBUG);
  const stall = (ms) => p.evaluate((n) => { const s = performance.now(); while (performance.now() - s < n); }, ms);
  await installFakePhone();
  await p.evaluate(() => { window.phoneBurst = true; window.phoneRecorderMs = 60000; });
  await clickText('Share an Android phone');
  check('phone: a phone that sends 120 pictures a second is shared', await waitFor(p, (k) => window[k]?.().screen.state === 'live' && window[k]().screen.kind === 'phone', DEBUG, 25000));
  await p.waitForTimeout(300);
  const f0 = await phoneFrames();
  await p.waitForTimeout(500);
  const f1 = await phoneFrames();
  await stall(400);
  const f2 = await phoneFrames();
  await p.waitForTimeout(900);
  const f3 = await phoneFrames();
  check('phone: the page stalls for 0.4 s while 120 pictures a second arrive: the picture carries on straight away (it used to freeze until the next key picture, which the phone sends only every 10 s)', f1 - f0 >= 15 && f3 - f2 >= 25, JSON.stringify({ before: f1 - f0, afterTheStall: f3 - f2 }));
  check('phone: ... and nothing was thrown away or restarted for it (one recorder, no "lost its place" in the console)', (await p.evaluate(() => window.phoneOpens)) === 1 && !problems.some((t) => /lost its place/.test(t)));
  await clickText('Stop sharing');
  await waitFor(p, (k) => window[k]?.().screen.state === 'idle', DEBUG, 5000);
  // a stall so long that the decoder is far behind (2.5 s of pictures at once): the recorder is started again, which begins with a key picture at once
  await installFakePhone();
  await p.evaluate(() => { window.phoneBurst = true; window.phoneRecorderMs = 60000; });
  await clickText('Share an Android phone');
  await waitFor(p, (k) => window[k]?.().screen.state === 'live' && window[k]().screen.kind === 'phone', DEBUG, 25000);
  await p.waitForTimeout(300);
  await stall(2500);
  check('phone: a stall so long that the decoder is hopelessly behind starts the recorder again (a fresh key picture at once, not up to 10 s later)', await waitFor(p, () => window.phoneOpens >= 2, null, 8000), String(await p.evaluate(() => window.phoneOpens)));
  const g0 = await phoneFrames();
  await p.waitForTimeout(1000);
  const g1 = await phoneFrames();
  check('phone: ... and the picture is moving again within a second of that', g1 - g0 >= 20, String(g1 - g0));
  const lost = problems.filter((t) => /lost its place/.test(t));
  check('phone: ... and why is written to the console (for a bug report)', lost.length >= 1 && lost.every((t) => /behind/.test(t)), String(lost.length));
  for (let i = problems.length - 1; i >= 0; i--) if (/lost its place/.test(problems[i])) problems.splice(i, 1);
  await clickText('Stop sharing');
  await waitFor(p, (k) => window[k]?.().screen.state === 'idle', DEBUG, 5000);
  // each stop at once is also written to the console (for a bug report). The suite counts any "[InFrame]" console line as a problem, so these
  // expected ones are checked and then taken out of the list
  const stopLines = problems.filter((t) => /screen recorder stopped at once/.test(t));
  check('phone: every stop at once is written to the browser console with the phone, the try number and what the phone said (2 + 4 lines here)', stopLines.length === 6 && stopLines.every((t) => /Test phone, Android 14/.test(t) && /unable to configure the encoder/.test(t)) && /try 4 of 4/.test(stopLines[5]), String(stopLines.length));
  for (let i = problems.length - 1; i >= 0; i--) if (/screen recorder stopped at once/.test(problems[i])) problems.splice(i, 1);
  // a phone that is switched to from a window keeps the window until the phone has a picture
  await installFakeScreen();
  await clickText('Share a window');
  await waitFor(p, (k) => window[k]?.().screen.state === 'live', DEBUG, 8000);
  await installFakePhone();
  await clickText('Share a phone');
  check('phone: switching from a window to a phone: the window stays shared until the phone has a picture, then the phone replaces it', await waitFor(p, (k) => window[k]?.().screen.state === 'live' && window[k]().screen.kind === 'phone' && window[k]().screen.name === 'Test phone', DEBUG, 20000) && (await p.evaluate(() => window.screenTrack.readyState)) === 'ended');
  await clickText('Stop sharing');
  await waitFor(p, (k) => window[k]?.().screen.state === 'idle', DEBUG, 5000);
  // what a person meets with a real phone: the real USB side is loaded from the site (phone-usb.mjs) and Chrome's USB box is stood in for
  await p.evaluate(() => { delete window.__inframePhoneTest; });
  const hasUsb = await p.evaluate(() => !!navigator.usb);
  check('phone: this Chrome offers WebUSB on the stand-in page, so the real USB side can be loaded and tried', hasUsb === true);
  // Chrome opens its USB box only for a few seconds after a click. The phone code is downloaded in the same click, so the box is asked for
  // FIRST: here the download is held back six seconds, and the box must still be asked for while the click counts (and answered without waiting)
  await p.route('**/phone-usb.mjs', async (route) => { await new Promise((done) => setTimeout(done, 6000)); await route.continue().catch(() => {}); }); // (the route is taken off again before the six seconds are up: continuing it then is not an error)
  await p.evaluate(() => { window.phoneActive = null; navigator.usb.requestDevice = async () => { window.phoneActive = navigator.userActivation.isActive; throw new DOMException('No device selected.', 'NotFoundError'); }; });
  const clickedAt = Date.now();
  await clickText('Share an Android phone');
  check('phone: Chrome\'s USB box is asked for in the click itself, before the phone code has downloaded (held back 6 s here), so a slow network cannot make the click go stale', (await waitFor(p, (id) => /No phone was chosen/.test([...document.getElementById(id).shadowRoot.querySelectorAll('.deck > .hint')].map((h) => h.textContent).join(' ')), PANEL, 20000)) && (await p.evaluate(() => window.phoneActive)) === true && Date.now() - clickedAt < 5000, `active ${await p.evaluate(() => window.phoneActive)}, ${Date.now() - clickedAt} ms`);
  await p.unroute('**/phone-usb.mjs');
  await p.evaluate(() => { navigator.usb.requestDevice = async () => { throw new DOMException('No device selected.', 'NotFoundError'); }; });
  await clickText('Share an Android phone');
  check('phone: closing Chrome\'s USB box without choosing says so in plain words, changes nothing, and the button is back', await waitFor(p, (id) => /No phone was chosen/.test([...document.getElementById(id).shadowRoot.querySelectorAll('.deck > .hint')].map((h) => h.textContent).join(' ')), PANEL, 20000) && (await scr()).state === 'idle' && (await dbg()).visible === false && (await sr((r) => [...r.querySelectorAll('button')].some((b) => b.textContent === 'Share an Android phone' && !b.disabled))));
  await p.evaluate(() => { navigator.usb.requestDevice = async () => { throw new DOMException('Must be handling a user gesture to show a permission request.', 'SecurityError'); }; });
  await clickText('Share an Android phone');
  check('phone: Chrome wanting a fresh click is said in plain words', await waitFor(p, (id) => /fresh click/.test([...document.getElementById(id).shadowRoot.querySelectorAll('.deck > .hint')].map((h) => h.textContent).join(' ')), PANEL, 10000));
  await p.evaluate(() => { navigator.usb.requestDevice = async () => { throw new DOMException('USB is blocked on this page.', 'NotAllowedError'); }; });
  await clickText('Share an Android phone');
  check('phone: any other failure of Chrome\'s USB box (it is blocked on this page) is passed on in plain words, with Chrome\'s own reason', await waitFor(p, (id) => /Chrome could not open its USB box \(USB is blocked on this page/.test([...document.getElementById(id).shadowRoot.querySelectorAll('.deck > .hint')].map((h) => h.textContent).join(' ')), PANEL, 10000));
  // the real phone-usb.mjs is downloaded and run (Tango and all, under the stand-in page's rules) when a device without a debug service is chosen
  await p.evaluate(() => { navigator.usb.requestDevice = async () => ({ vendorId: 1, productId: 2, serialNumber: 'x', opened: false, configuration: null, configurations: [] }); });
  await clickText('Share an Android phone');
  check('phone: a USB device that has no debug service is said so in plain words (the real phone-usb.mjs was downloaded and run)', await waitFor(p, (id) => /no debug service/.test([...document.getElementById(id).shadowRoot.querySelectorAll('.deck > .hint')].map((h) => h.textContent).join(' ')), PANEL, 20000) && (await scr()).state === 'idle');
  await p.evaluate(() => { Object.defineProperty(navigator, 'usb', { value: undefined, configurable: true }); });
  await clickText('Share an Android phone');
  check('phone: a page that cannot use USB says so, and what to check', await waitFor(p, (id) => /cannot use USB/.test([...document.getElementById(id).shadowRoot.querySelectorAll('.deck > .hint')].map((h) => h.textContent).join(' ')), PANEL, 10000));
  await p.evaluate(() => { delete navigator.usb; });
  await clickText('Slides');
  await clickText('Show in my video');
  await waitFor(p, (k) => window[k]?.().deck.shown === 'slides' && window[k]().deck.visible, DEBUG, 5000);

  // ---- the Terminal tab: a terminal in your video. A real helper (terminal/host.mjs) runs a real program; the tab connects to it and puts its screen on the card.
  // The program draws a red block and a blue block side by side (so the video can be checked for the right way round), and a green block once something is typed.
  const { startHost } = await import(new URL('../terminal/host.mjs', import.meta.url).href);
  const helperEvents = [];
  const blocks = "i=0; while [ $i -lt 6 ]; do printf '\\033[48;2;229;57;53m                    \\033[48;2;30;64;175m                    \\033[0m\\r\\n'; i=$((i+1)); done; printf '\\033[1;32mgreen\\033[0m plain\\r\\n'; read word; printf '\\033[48;2;0;160;0m                    \\033[0m\\r\\n'; exec cat";
  helper = await startHost({ command: '/bin/sh', args: ['-c', blocks], cols: 48, rows: 14, adminPort: 0, localOrigins: true, log: (m) => helperEvents.push(m) });
  const HELPER_KEY = `${BRAND.id}:terminal:helper`;
  const termColours = { red: [229, 57, 53], blue: [30, 64, 175], green: [0, 160, 0] };
  const termText = (s) => s((r) => [...r.querySelectorAll('.term-row')].map((x) => x.textContent).join('\n'));
  const termNote = (s) => s((r) => r.querySelector('.term-note')?.textContent ?? '');
  const panelWidth = () => sr((r) => r.querySelector('.panel').getBoundingClientRect().width);
  const termLive = (pg) => waitFor(pg, (id) => document.getElementById(id)?.shadowRoot.querySelector('.term-screen')?.offsetParent !== null, PANEL, 10000);
  const useHelper = (port) => p.evaluate(([k, v]) => localStorage.setItem(k, `ws://127.0.0.1:${v}/admin`), [HELPER_KEY, port]);
  const inVideo = (on, ms = 8000) => waitFor(p, ([k, want]) => (window[k]?.().deck.shown === 'terminal' && window[k]().deck.visible && !!window[k]().deck.card) === want, [DEBUG, on], ms);
  const termButton = (text) => p.locator(`#${PANEL} .term-live button`, { hasText: text });
  await clickText('Terminal');
  await p.waitForTimeout(200);
  check('terminal: the Terminal tab offers to show a terminal in your video (not to share or join), and the panel is wider (a terminal needs its columns)', (await sr((r) => [...r.querySelectorAll('.term-start button')].some((b) => b.textContent === 'Show in my video' && b.offsetParent !== null) && ![...r.querySelectorAll('button')].some((b) => /Share your terminal|Join a session|Let others type|Copy link/.test(b.textContent)))) && (await panelWidth()) > 480, String(await panelWidth()));
  check('terminal: the start screen says everything on the terminal goes into the video and any recording', await sr((r) => /video, and into any recording/.test(r.querySelector('.term-start')?.textContent ?? '')));
  const expectedCommand = `npx ${SITE}/${helperFile()}`;
  check('terminal: the start screen names the one command that starts the helper, with a Copy command button', await sr((r, want) => { const code = r.querySelector('.term-cmd-text'); const b = [...r.querySelectorAll('.term-cmd button')].find((x) => x.textContent.trim() === 'Copy command'); return !!code && code.offsetParent !== null && code.textContent === want && !!b && b.offsetParent !== null; }, expectedCommand));
  check('terminal: the helper package that command names is on the site (a real gzip file)', await (async () => { for (let go = 0; go < 4; go++) { try { const r = await fetch(`${SITE}/${helperFile()}`); const bytes = new Uint8Array(await r.arrayBuffer()); return r.ok && bytes[0] === 0x1f && bytes[1] === 0x8b && bytes.length > 10000; } catch { await new Promise((done) => setTimeout(done, 1500)); } } return false; })());
  check('terminal: Copy command puts exactly that command on the clipboard, and says so', await (async () => { await p.locator(`#${PANEL} .term-cmd button`, { hasText: 'Copy command' }).click(); await p.waitForTimeout(200); const clip = await p.evaluate(() => navigator.clipboard.readText()); const label = await sr((r) => r.querySelector('.term-cmd button').textContent.trim()); return clip === expectedCommand && label === 'Copied'; })());
  const slidesWereOn = (await dbg()).visible && (await dbg()).shown === 'slides';
  await p.evaluate((k) => localStorage.setItem(k, 'ws://127.0.0.1:1/admin'), HELPER_KEY);
  await clickText('Show in my video');
  check('terminal: with no helper running, Show says to start the helper with the command below, stays on the start screen, and puts nothing in the video', await waitFor(p, (id) => /Could not reach the helper[\s\S]*command below the button/.test(document.getElementById(id).shadowRoot.querySelector('.term > .hint')?.textContent ?? ''), PANEL, 12000) && (await sr((r) => r.querySelector('.term-start').offsetParent !== null)) && (await dbg()).shown !== 'terminal');
  await useHelper(helper.adminPort);
  await clickText('Show in my video');
  check('terminal: with the helper running, Show connects and puts the terminal on the card, in place of the slide', (await termLive(p)) && (await inVideo(true)) && (await dbg()).shown === 'terminal', JSON.stringify((await dbg()).card));
  check('terminal: the tab shows the program\'s screen to type into, with its colours', (await waitFor(p, (id) => /green plain/.test([...document.getElementById(id).shadowRoot.querySelectorAll('.term-row')].map((x) => x.textContent).join()), PANEL, 5000)) && (await sr((r) => { const sp = [...r.querySelectorAll('.term-row span')].find((x) => x.textContent === 'green'); return !!sp && getComputedStyle(sp).color === 'rgb(13, 188, 121)' && Number(getComputedStyle(sp).fontWeight) >= 600; })));
  await p.waitForTimeout(900);
  const termCard = (await dbg()).card;
  const tr1 = await region(termCard, termColours);
  check('terminal: it is in the sent video the right way round (the red block on the left of the blue one), in the terminal\'s own shape', tr1.red.n > 1000 && tr1.blue.n > 1000 && tr1.red.x < tr1.blue.x && termCard.w / termCard.h > 1.35 && termCard.w / termCard.h < 1.85 && tr1.green.n < 100, JSON.stringify({ red: tr1.red, blue: tr1.blue, green: tr1.green, shape: (termCard.w / termCard.h).toFixed(3) }));
  check('terminal: the button now says it can be hidden, and the Terminal tab is picked out as the one in the video', (await sr((r) => [...r.querySelectorAll('.term-bar button')].some((b) => b.textContent === 'Hide from my video' && b.getAttribute('aria-pressed') === 'true'))) && (await sr((r) => [...r.querySelectorAll('.tab.live')].map((t) => t.textContent).join())) === 'Terminal');
  check('terminal: "What others see" is shown on this tab now, as for every card, and the card is in it', await sr((r) => { const h = [...r.querySelectorAll('.fold-head')].find((x) => x.textContent.trim() === 'What others see'); return !!h && h.offsetParent !== null; }) && (await dbg()).frame !== null);
  check('terminal: the tab warns that everything is in the video and any recording while it is shown', await sr((r) => [...r.querySelectorAll('.term-warn')].some((w) => w.offsetParent !== null && /in your video and in any recording/.test(w.textContent))));
  check('terminal: the tab says how to end it all (Ctrl+C in the helper\'s window) and that you type here, not there', await sr((r) => { const e = r.querySelector('.term-end'); return !!e && e.offsetParent !== null && /Ctrl\+C in the terminal window where you ran the helper command/.test(e.textContent) && /type here, in this tab/.test(e.textContent); }));
  check('terminal: the helper is the version this page expects, so there is no "out of date" note', await sr((r) => [...r.querySelectorAll('.term-warn')].every((w) => !/expects/.test(w.textContent) || w.offsetParent === null)));
  check('terminal: the Size and Place controls are here, like the other cards, and not the Shape row (a terminal keeps its own shape)', await (async () => { await sr((r) => { const h = [...r.querySelectorAll('.fold-head')].find((x) => x.textContent.trim() === 'Size and place'); if (h && h.getAttribute('aria-expanded') !== 'true') h.click(); }); await p.waitForTimeout(150); return sr((r) => { const h = [...r.querySelectorAll('.fold-head')].find((x) => x.textContent.trim() === 'Size and place'); const labels = [...r.querySelectorAll('.term ~ .stack .fold-body, .folds .fold-body')].filter((b) => b.offsetParent !== null).map((b) => b.textContent).join(' '); return !!h && h.offsetParent !== null && /Left/.test(labels) && !/Landscape|Portrait|Square/.test(labels); }); })());
  await shot('terminal-in-video');

  // you type in the tab, never in the helper's own window
  await p.evaluate(() => { window.__metKeys = 0; window.addEventListener('keydown', () => window.__metKeys++); window.addEventListener('keypress', () => window.__metKeys++); });
  await p.locator(`#${PANEL} .term-screen`).focus();
  await p.keyboard.type('go');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(1200);
  const tr2 = await region((await dbg()).card, termColours);
  check('terminal: what is typed in the tab reaches the program, and its answer (a green block) is in the sent video', tr2.green.n > 500 && tr2.red.x < tr2.blue.x, JSON.stringify({ green: tr2.green, red: tr2.red, blue: tr2.blue }));
  await p.keyboard.type('typed by the host');
  await p.keyboard.press('Enter');
  check('terminal: a line sent with Enter comes back, typed and echoed', await waitFor(p, (id) => ([...document.getElementById(id).shadowRoot.querySelectorAll('.term-row')].map((x) => x.textContent).join('\n').match(/typed by the host/g) ?? []).length >= 2, PANEL, 5000));
  check('terminal: what is typed on it never reaches Meet\'s own key listeners', (await p.evaluate(() => window.__metKeys)) === 0);
  const textBoxBefore = await sr((r) => r.querySelector('.text-box').value); // the Text tab was used earlier in this run
  await p.evaluate(() => navigator.clipboard.writeText('pasted from the clipboard'));
  await p.keyboard.press('ControlOrMeta+V');
  check('terminal: a paste goes into the terminal, and not into the Text tab', (await waitFor(p, (id) => /pasted from the clipboard/.test([...document.getElementById(id).shadowRoot.querySelectorAll('.term-row')].map((x) => x.textContent).join()), PANEL, 5000)) && (await sr((r, before) => r.querySelector('.text-box').value === before, textBoxBefore)));
  await p.keyboard.press('Tab');
  check('terminal: Tab goes to the program, not to the next button (and Ctrl+Shift+M leaves the terminal)', (await sr((r) => r.activeElement === r.querySelector('.term-screen'))) && (await (async () => { await p.keyboard.press('Control+Shift+M'); return sr((r) => r.activeElement !== r.querySelector('.term-screen')); })()));

  // hide and show, and the card in presentation mode
  await termButton('Hide from my video').click();
  check('terminal: Hide takes the card out of the video and keeps the session (the screen is still there to type into)', (await inVideo(false)) && (await sr((r) => r.querySelector('.term-screen').offsetParent !== null)) && (await sr((r) => [...r.querySelectorAll('.term-bar button')].some((b) => b.textContent === 'Show in my video'))));
  await p.waitForTimeout(800);
  const termGone = await region(termCard, termColours);
  check('terminal: ... and it really is gone from the sent video', termGone.red.n < 200 && termGone.blue.n < 200, JSON.stringify({ red: termGone.red, blue: termGone.blue }));
  await termButton('Show in my video').click();
  check('terminal: Show puts it back, as it was', (await inVideo(true)) && (await waitFor(p, (k) => window[k]?.().deck.visible, DEBUG)));
  await clickText('Presentation');
  await waitFor(p, (k) => window[k]?.().presenter.on && window[k]().deck.presenting, DEBUG, 8000);
  await waitFor(p, (k) => window[k]?.().presenter.layout > 0.99, DEBUG, 5000);
  await p.waitForTimeout(800);
  const termPres = await dbg();
  const termPresPx = await region(termPres.card, termColours);
  check('terminal: in presentation mode it fills the video (fitted, whole), the right way round, with you in the bubble', termPres.presenting && termPres.card.h >= termPres.frame.h * 0.97 && termPres.card.w <= termPres.frame.w && termPresPx.red.n > 2000 && termPresPx.blue.n > 2000 && termPresPx.red.x < termPresPx.blue.x && (await debug()).presenter.bubble !== null, JSON.stringify({ card: termPres.card, frame: termPres.frame, red: termPresPx.red.n }));
  await clickText('Normal');
  await waitFor(p, (k) => !window[k]?.().presenter.on && !window[k]().deck.presenting, DEBUG, 8000);
  await clickText('Terminal');
  await p.waitForTimeout(500);
  check('terminal: back in Normal mode it is on its card again, still in the video', (await inVideo(true)) && (await dbg()).card.w < 1200 && !(await dbg()).presenting);

  // disconnect, and a helper that is not the version this page expects
  await termButton('Disconnect').click();
  check('terminal: Disconnect takes it out of the video and goes back to the start screen (the helper keeps running)', (await inVideo(false)) && (await sr((r) => r.querySelector('.term-start').offsetParent !== null && r.querySelector('.term-live').hidden)) && (await (async () => { for (let i = 0; i < 40; i++) { if (helper.connected === false) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()));
  const oldHelper = await startHost({ command: '/bin/cat', adminPort: 0, localOrigins: true, version: '0.0.1' });
  await useHelper(oldHelper.adminPort);
  await clickText('Show in my video');
  check('terminal: a helper of another version is said to be out of date, with its version and what to do', await waitFor(p, (id) => [...document.getElementById(id).shadowRoot.querySelectorAll('.term-warn')].some((w) => w.offsetParent !== null && /version 0\.0\.1/.test(w.textContent) && /expects/.test(w.textContent) && /Ctrl\+C/.test(w.textContent)), PANEL, 8000));
  check('terminal: ... but it still works (the card is in the video)', await inVideo(true));
  oldHelper.close();
  check('terminal: when the helper stops, the card leaves the video at once and the tab says why (a frozen terminal is never left in the call)', (await inVideo(false)) && (await waitFor(p, (id) => /closed the session/.test(document.getElementById(id).shadowRoot.querySelector('.term-note')?.textContent ?? ''), PANEL, 5000)) && (await sr((r) => [...r.querySelectorAll('.term-bar button')].some((b) => b.textContent === 'Close' && b.offsetParent !== null) && ![...r.querySelectorAll('.term-bar button')].some((b) => /video/.test(b.textContent) && b.offsetParent !== null))));
  await termButton('Close').click();
  check('terminal: Close goes back to the start screen', await sr((r) => r.querySelector('.term-start').offsetParent !== null));

  // a program that ends by itself
  const shortHelper = await startHost({ command: '/bin/sh', args: ['-c', 'echo short; sleep 3'], adminPort: 0, localOrigins: true });
  await useHelper(shortHelper.adminPort);
  await clickText('Show in my video');
  check('terminal: a short program is shown in the video while it runs', await inVideo(true));
  check('terminal: and when the program ends the card leaves the video, with the reason', (await inVideo(false, 12000)) && (await waitFor(p, (id) => /The program ended/.test(document.getElementById(id).shadowRoot.querySelector('.term-note')?.textContent ?? ''), PANEL, 5000)));
  await termButton('Close').click();

  // back to the real helper, the way a host leaves it: connected, hidden, the slide back in the video
  await useHelper(helper.adminPort);
  await clickText('Show in my video');
  check('terminal: the tab can connect again to the helper that kept running, and the program is still there', (await inVideo(true)) && (await waitFor(p, (id) => /typed by the host/.test([...document.getElementById(id).shadowRoot.querySelectorAll('.term-row')].map((x) => x.textContent).join()), PANEL, 5000)));
  await termButton('Hide from my video').click();
  await inVideo(false);
  helperEvents.length = 0; // the × check below needs a disconnect that happens after this point
  await clickText('Text');
  await p.waitForTimeout(200);
  check('terminal: leaving the tab, the panel is its usual width again', Math.abs((await panelWidth()) - 296) <= 1, String(await panelWidth()));
  await clickText('Slides');
  if (slidesWereOn) {
    if (!((await dbg()).visible && (await dbg()).shown === 'slides')) await clickText('Show in my video');
    await waitFor(p, (k) => window[k]?.().deck.shown === 'slides' && window[k]().deck.visible, DEBUG, 5000);
  }


  // ======================================================== presentation mode: the picture fills the video, you in a bubble
  const mode = () => sr((r) => [...r.querySelectorAll('.modes .seg')].find((b) => b.getAttribute('aria-pressed') === 'true')?.textContent ?? '');
  const pres = async () => (await debug()).presenter;
  const tabsShown = () => sr((r) => [...r.querySelectorAll('.tab')].filter((t) => t.offsetParent !== null).map((t) => t.textContent).join());
  const byLabel = (label) => sr((r, l) => { const b = [...r.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === l && x.offsetParent !== null); b?.click(); return !!b; }, label);
  await waitFor(p, (k) => !!window[k]?.().deck.card, DEBUG, 5000);
  await p.waitForTimeout(700);
  check('mode: Normal is the mode the tool starts in, with a Normal and a Presentation choice at the top of the panel', (await mode()) === 'Normal' && (await sr((r) => [...r.querySelectorAll('.modes .seg')].map((b) => b.textContent).join())) === 'Normal,Presentation' && (await pres()).on === false && (await dbg()).presenting === false);
  check('mode: in Normal the video is as before: the slide on a card, no bubble', (await pres()).bubble === null && (await dbg()).card.w < 1200);
  await clickText('Screen');
  await clickText('Share a window');
  await waitFor(p, (k) => window[k]?.().screen.state === 'live', DEBUG, 8000);
  await clickText('Show in my video');
  await waitFor(p, (k) => window[k]?.().deck.shown === 'screen' && window[k]().deck.visible && !!window[k]().deck.card, DEBUG);
  await p.waitForTimeout(700);
  const normalCard = (await dbg()).card;
  await clickText('Presentation');
  check('mode: Presentation switches it on, and the You tab appears and opens', await waitFor(p, (k) => window[k]?.().presenter.on && window[k]().deck.presenting, DEBUG) && (await mode()) === 'Presentation' && (await tabNow()) === 'You' && (await tabsShown()) === 'Text,Screen,Picture,Slides,Terminal,You');
  check('mode: the You tab is picked out as in the video while something is shown', await waitFor(p, (k) => window[k]?.().presenter.layout > 0.99, DEBUG, 5000) && (await sr((r) => [...r.querySelectorAll('.tab.live')].map((t) => t.textContent).includes('You'))));
  await p.waitForTimeout(500);
  const vp = await pres();
  const vframe = (await dbg()).frame;
  const fcard = (await dbg()).card;
  check('presentation: the shared window is fitted to the whole video (1280 x 800 in 16:9: full height, bars at the sides), never cut', Math.abs(fcard.h - vframe.h) < 2 && Math.abs(fcard.w / fcard.h - 1.6) < 0.03 && Math.abs(fcard.x + fcard.w / 2 - vframe.w / 2) < 2, JSON.stringify({ fcard, vframe }));
  check('presentation: you are in a circle at the bottom right, a third of the video high, clear of the edge', vp.shape === 'circle' && vp.corner === 'br' && vp.bubble && Math.abs(vp.bubble.w - 0.3 * vframe.h) < 2 && Math.abs(vp.bubble.x + vp.bubble.w - (vframe.w - 0.05 * vframe.h)) < 2 && Math.abs(vp.bubble.y + vp.bubble.h - (vframe.h - 0.05 * vframe.h)) < 2, JSON.stringify(vp.bubble));
  const sideBars = await region({ x: 2, y: 2, w: 40, h: 700 }, colours);
  const leftSide = await region({ x: fcard.x + 20, y: 40, w: 300, h: 300 }, colours);
  const rightSide = await region({ x: fcard.x + fcard.w - 400, y: 40, w: 300, h: 300 }, colours);
  check('presentation: the window fills the video with no white card, shadow or label round it: dark bars at the sides, red left, blue right', sideBars.red.n < 50 && sideBars.blue.n < 50 && sideBars.light < 0.02 && leftSide.red.n > 40000 && rightSide.blue.n > 40000 && leftSide.light < 0.02, JSON.stringify({ bars: sideBars.light, red: leftSide.red.n, blue: rightSide.blue.n }));
  const inBubble = await region({ x: vp.bubble.x + vp.bubble.w * 0.3, y: vp.bubble.y + vp.bubble.h * 0.3, w: vp.bubble.w * 0.4, h: vp.bubble.h * 0.4 }, colours);
  check('presentation: inside the bubble is you (the camera), not the window', inBubble.blue.n < 200 && inBubble.red.n < 200, JSON.stringify({ blue: inBubble.blue.n }));
  const behind = await region({ x: vp.bubble.x - 60, y: vp.bubble.y - 60, w: 40, h: 40 }, colours);
  check('presentation: and round the bubble is the window', behind.blue.n > 800, JSON.stringify(behind.blue));
  const circleCorner = await region({ x: vp.bubble.x + vp.bubble.w * 0.1, y: vp.bubble.y + vp.bubble.h * 0.1, w: 6, h: 6 }, colours);
  check('presentation: a circle leaves the window showing in the corners of its square', circleCorner.blue.n > 20, JSON.stringify(circleCorner.blue));
  await shot('presentation-you');
  check('presentation: the handles on the preview are gone (the picture fills the video: nothing to drag)', await sr((r) => r.querySelector('.handles').hidden));
  await clickText('Screen');
  check('presentation: Size, Shape and Place do not apply, so the Screen tab does not offer them; Zoom stays', await sr((r) => { const vis = (t) => [...r.querySelectorAll('.field')].filter((f) => f.offsetParent !== null && f.textContent.startsWith(t)).length; return vis('Size') === 0 && vis('Shape') === 0 && vis('Place') === 0 && vis('Zoom') === 1; }));
  await clickText('Slides');
  check('presentation: nor does the Slides tab', await sr((r) => { const vis = (t) => [...r.querySelectorAll('.field')].filter((f) => f.offsetParent !== null && f.textContent.startsWith(t)).length; return vis('Size') === 0 && vis('Shape') === 0 && vis('Place') === 0; }));
  // the panel's width: five tabs and every row must fit its 296 px, whatever the font (Meet's own is wider than the system's, which once pushed the right edge out)
  check('panel: in presentation mode (five tabs) every tab fits the panel, nothing pushed out past its edge', (await fitsEverywhere()) === '', await fitsEverywhere());
  await sr((r) => { const st = document.createElement('style'); st.id = 'stress'; st.textContent = '.tab, .seg, .small, .main, .link, .note, .hint, .field > span, .drop-title, .drop-text { font-size: 17px !important; }'; r.append(st); });
  check('panel: and with the text a third bigger (a stand-in for Meet\'s wider font) still nothing is pushed out', (await fitsEverywhere()) === '', await fitsEverywhere());
  await sr((r) => r.querySelector('#stress')?.remove());
  await clickText('You');
  check('you: the tab has a live copy of the camera with a box on it, a shape, size and corner, and "Follow my face"', await sr((r) => { const t = r.querySelector('.panel [aria-label^="Your camera"]'); return !!t && t.offsetParent !== null && t.width > 100 && ['Circle', 'Rounded', 'Follow my face'].every((x) => [...r.querySelectorAll('button')].some((b) => b.textContent === x && b.offsetParent !== null)) && ['Top left', 'Top right', 'Bottom left', 'Bottom right'].every((l) => !!r.querySelector(`[aria-label="${l}"]`)); }));
  const crop0 = (await pres()).crop;
  check('you: the box starts on a square round the middle of the camera picture, head and shoulders', crop0 && Math.abs(crop0.w - crop0.h) < 1 && Math.abs(crop0.x + crop0.w / 2 - vframe.w / 2) < 2 && crop0.w < vframe.h, JSON.stringify(crop0));

  // the box on the camera copy: drag it to pick another part of you, drag a corner or scroll to zoom
  await sr((r) => r.querySelector('.panel [aria-label^="Your camera"]').scrollIntoView({ block: 'center' }));
  await p.waitForTimeout(500);
  const camBox = () => sr((r) => { const b = r.querySelector('.panel [aria-label^="Your camera"]').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
  const cb = await camBox();
  const kc = cb.w / vframe.w;
  const boxMid = { x: cb.x + (crop0.x + crop0.w / 2) * kc, y: cb.y + (crop0.y + crop0.h / 2) * kc };
  await p.mouse.move(boxMid.x, boxMid.y);
  await p.mouse.down();
  for (let i = 1; i <= 6; i++) await p.mouse.move(boxMid.x - (i * 30) / 6, boxMid.y);
  await p.mouse.up();
  await p.waitForTimeout(300);
  const crop1 = (await pres()).crop;
  check('you: dragging the box moves the part of you that shows (30 pixels of the copy to the left = 30 / scale in the camera picture)', Math.abs(crop1.x - (crop0.x - 30 / kc)) < 6 && Math.abs(crop1.y - crop0.y) < 3, JSON.stringify({ crop0, crop1 }));
  await p.mouse.move(cb.x + cb.w / 2, cb.y + cb.h / 2);
  await p.mouse.wheel(0, -200);
  await p.waitForTimeout(300);
  const crop2 = (await pres()).crop;
  check('you: scrolling on the copy zooms the box in (a smaller part of you)', crop2.w < crop1.w - 20 && Math.abs(crop2.w - crop2.h) < 1, JSON.stringify({ before: crop1.w, after: crop2.w }));
  await p.waitForTimeout(500);
  const bubbleNow = (await pres()).bubble;
  const zoomedIn = await region({ x: bubbleNow.x + bubbleNow.w * 0.3, y: bubbleNow.y + bubbleNow.h * 0.3, w: bubbleNow.w * 0.4, h: bubbleNow.h * 0.4 }, colours);
  check('you: the bubble in the video is still you after the move and zoom (the camera, not the window)', zoomedIn.blue.n < 300 && zoomedIn.red.n < 300);

  // shape, size, corner
  await clickText('Rounded');
  await p.waitForTimeout(500);
  const rb = (await pres()).bubble;
  const roundedCorner = await region({ x: rb.x + rb.w * 0.1, y: rb.y + rb.h * 0.1, w: 6, h: 6 }, colours);
  check('shape: Rounded makes it a rounded square: the same corner of its square is you now, not the window', (await pres()).shape === 'rounded' && roundedCorner.blue.n < 12, JSON.stringify(roundedCorner.blue));
  await clickText('Circle');
  await slider(0, 0.4);
  await byLabel('Top left');
  await p.waitForTimeout(1000);
  const tl = (await pres()).bubble;
  check('size and corner: the size slider (0.4) makes it 40% of the video high and "Top left" moves it there, the edge kept clear', (await pres()).shape === 'circle' && Math.abs(tl.w - 0.4 * vframe.h) < 2 && Math.abs(tl.x - 0.05 * vframe.h) < 2 && Math.abs(tl.y - 0.05 * vframe.h) < 2, JSON.stringify(tl));
  const tlPix = await region({ x: tl.x + tl.w * 0.3, y: tl.y + tl.h * 0.3, w: tl.w * 0.4, h: tl.h * 0.4 }, colours);
  const brPix = await region({ x: vframe.w - 150, y: vframe.h - 150, w: 100, h: 100 }, colours);
  check('size and corner: in the video you are at the top left now, and the window shows where you were', tlPix.blue.n < 300 && tlPix.red.n < 300 && brPix.blue.n > 6000, JSON.stringify({ tlBlue: tlPix.blue.n, brBlue: brPix.blue.n }));
  await byLabel('Bottom right');
  await slider(0, 0.3);
  await shot('presentation-moved');

  // the bubble dragged anywhere on "What others see": grab it, put it down in the middle of the video, and the corners stay as snaps
  {
    await p.waitForTimeout(600);
    const pv = await sr((r) => { const c = r.querySelector('.preview'); c.scrollIntoView({ block: 'center' }); const b = c.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
    const onPreview = (vx, vy) => ({ x: pv.x + (vx / vframe.w) * pv.w, y: pv.y + (vy / vframe.h) * pv.h });
    const b0 = (await pres()).bubble;
    const c0 = { x: b0.x + b0.w / 2, y: b0.y + b0.h / 2 };
    const pressed = () => sr((r) => [...r.querySelectorAll('[aria-label="Corner of the video"] button')].map((b) => b.getAttribute('aria-pressed')));
    check('place: the You tab says the bubble can be dragged anywhere, and the preview says so', /put it anywhere in the video/.test(await panelText()) && /Drag your bubble/.test((await sr((r) => r.querySelector('.preview').title)) ?? ''), await sr((r) => r.querySelector('.preview').title));
    // a press on the empty part of the preview (the window, not the bubble) moves nothing
    const away = onPreview(vframe.w * 0.3, vframe.h * 0.3);
    await p.mouse.move(away.x, away.y);
    await p.mouse.down();
    for (let i = 1; i <= 4; i++) await p.mouse.move(away.x + i * 8, away.y + i * 6);
    await p.mouse.up();
    await p.waitForTimeout(300);
    const bAway = (await pres()).bubble;
    check('place: pressing and dragging on the window (not on the bubble) moves nothing', (await pres()).corner === 'br' && Math.abs(bAway.x - b0.x) < 2 && Math.abs(bAway.y - b0.y) < 2, JSON.stringify([b0, bAway]));
    // the corner of a circle's square is not the bubble
    const sq = onPreview(b0.x + b0.w * 0.04, b0.y + b0.h * 0.04);
    await p.mouse.move(sq.x, sq.y);
    await p.mouse.down();
    for (let i = 1; i <= 4; i++) await p.mouse.move(sq.x - i * 8, sq.y - i * 6);
    await p.mouse.up();
    await p.waitForTimeout(300);
    check('place: nor does the corner of the circle\'s square (only the circle is the bubble)', (await pres()).corner === 'br' && Math.abs((await pres()).bubble.x - b0.x) < 2, JSON.stringify((await pres()).bubble));
    // grab it by its middle and put it down in the middle of the video, a little above the centre
    const from = onPreview(c0.x, c0.y);
    const to = onPreview(vframe.w * 0.5, vframe.h * 0.38);
    await p.mouse.move(from.x, from.y);
    await p.mouse.down();
    for (let i = 1; i <= 8; i++) await p.mouse.move(from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8);
    await p.mouse.up();
    await p.waitForTimeout(700);
    const b1 = (await pres()).bubble;
    const c1 = { x: b1.x + b1.w / 2, y: b1.y + b1.h / 2 };
    check('place: dragging the bubble on "What others see" puts it where the mouse let go, in the middle of the video', Math.abs(c1.x - vframe.w * 0.5) < 14 && Math.abs(c1.y - vframe.h * 0.38) < 14 && Math.abs(b1.w - b0.w) < 2, JSON.stringify({ b0, b1 }));
    check('place: it is no longer in a corner, so no corner button is lit', (await pres()).corner === null && (await pressed()).every((v) => v === 'false'), JSON.stringify(await pressed()));
    const nowPix = await region({ x: b1.x + b1.w * 0.3, y: b1.y + b1.h * 0.3, w: b1.w * 0.4, h: b1.h * 0.4 }, colours);
    const oldPix = await region({ x: vframe.w - 150, y: vframe.h - 150, w: 100, h: 100 }, colours);
    check('place: in the video you are there now, and the window shows where you were in the corner', nowPix.blue.n < 300 && nowPix.red.n < 300 && oldPix.blue.n > 6000, JSON.stringify({ now: [nowPix.blue.n, nowPix.red.n], old: oldPix.blue.n }));
    // let go far outside the preview: it stops at the video's edge, all of it inside (the pointer is captured, so the drag goes on)
    const g = onPreview(c1.x, c1.y);
    await p.mouse.move(g.x, g.y);
    await p.mouse.down();
    for (let i = 1; i <= 6; i++) await p.mouse.move(g.x - i * 40, g.y - i * 20);
    await p.mouse.up();
    await p.waitForTimeout(700);
    const b2 = (await pres()).bubble;
    check('place: dragged beyond the video it stops at the top left, all of it still inside and not cut off', b2.x >= 0 && b2.y >= 0 && b2.x < 0.02 * vframe.h && b2.y < 0.02 * vframe.h && Math.abs(b2.w - b0.w) < 2, JSON.stringify(b2));
    // a bigger bubble where it was put stays inside the video
    await slider(0, 0.5);
    await p.waitForTimeout(500);
    const b3 = (await pres()).bubble;
    check('place: a bigger size keeps a bubble that was put at the edge inside the video', b3.x >= 0 && b3.y >= 0 && b3.x + b3.w <= vframe.w && b3.y + b3.h <= vframe.h && (await pres()).corner === null, JSON.stringify(b3));
    await slider(0, 0.3);
    await shot('presentation-bubble-moved');
    // a corner button is a snap: the bubble goes there and the button lights
    await byLabel('Top right');
    await p.waitForTimeout(700);
    const b4 = (await pres()).bubble;
    check('place: "Top right" snaps it to that corner with the usual gap, and lights the button', (await pres()).corner === 'tr' && Math.abs(b4.x + b4.w - (vframe.w - 0.05 * vframe.h)) < 2 && Math.abs(b4.y - 0.05 * vframe.h) < 2 && (await pressed())[1] === 'true', JSON.stringify({ b4, pressed: await pressed() }));
    // and it can be picked up again from there
    const f2 = onPreview(b4.x + b4.w / 2, b4.y + b4.h / 2);
    await p.mouse.move(f2.x, f2.y);
    await p.mouse.down();
    for (let i = 1; i <= 5; i++) await p.mouse.move(f2.x - i * 12, f2.y + i * 6);
    await p.mouse.up();
    await p.waitForTimeout(600);
    const b5 = (await pres()).bubble;
    const wantDx = (-60 / pv.w) * vframe.w;
    const wantDy = (30 / pv.h) * vframe.h;
    check('place: taken from a corner it moves from where it was by what the mouse moved', (await pres()).corner === null && Math.abs(b5.x - (b4.x + wantDx)) < 6 && Math.abs(b5.y - (b4.y + wantDy)) < 6, JSON.stringify({ b4, b5 }));
    await byLabel('Bottom right');
    await p.waitForTimeout(700);
  }

  // follow my face: the model loads when asked (230 KB), then the box follows the face; a scripted face stands in for one
  check('follow: starts off, and says nothing about a model', (await pres()).follow === false && (await debug()).face.state === 'idle');
  await clickText('Follow my face');
  check('follow: the face model loads on the page (a CPU model from the site, under the same rules), and the tab says it is looking', await waitFor(p, (k) => window[k]?.().face.state === 'ready', DEBUG, 60000) && (await pres()).follow === true && (await debug()).face.state === 'ready', JSON.stringify((await debug()).face));
  check('follow: with no face in the test camera it says so, and runs the detector on the camera without a fault', await waitFor(p, (k) => window[k]?.().face.runs > 2, DEBUG, 10000) && /Looking for your face/.test(await panelText()), JSON.stringify((await debug()).face));
  const cropBefore = (await pres()).crop;
  await p.evaluate((id) => window.postMessage({ source: `${id}-test`, face: { x: 0.82, y: 0.45, w: 0.12 } }, '*'), ID);
  await p.waitForTimeout(1800);
  const cropAfter = (await pres()).crop;
  check('follow: a face to the right pulls the box that way (kept inside the camera picture)', cropAfter.x > cropBefore.x + 60 && cropAfter.x + cropAfter.w <= vframe.w + 0.5, JSON.stringify({ before: cropBefore.x, after: cropAfter.x }));
  check('follow: the line under the button is gone once a face is seen', !/Looking for your face/.test(await panelText()) && (await pres()).seen === true);
  await shot('presentation-follow');
  const zoomA = (await pres()).zoom;
  await p.mouse.move(cb.x + cb.w / 2, cb.y + cb.h / 2);
  await p.waitForTimeout(100);
  const camBox2 = await camBox();
  await p.mouse.move(camBox2.x + camBox2.w / 2, camBox2.y + camBox2.h / 2);
  await p.mouse.wheel(0, 100);
  await p.waitForTimeout(300);
  check('follow: zooming the box is still yours while it follows', (await pres()).follow === true && (await pres()).zoom < zoomA);
  const c3 = (await pres()).crop;
  const mid3 = { x: camBox2.x + (c3.x + c3.w / 2) * kc, y: camBox2.y + (c3.y + c3.h / 2) * kc };
  await p.mouse.move(mid3.x, mid3.y);
  await p.mouse.down();
  await p.mouse.move(mid3.x - 20, mid3.y);
  await p.mouse.up();
  await p.waitForTimeout(300);
  check('follow: taking the box with the mouse turns following off (the button says so)', (await pres()).follow === false && (await sr((r) => [...r.querySelectorAll('button')].find((b) => b.textContent === 'Follow my face')?.getAttribute('aria-pressed'))) === 'false');
  check('follow: turning it off lets the face model go', await waitFor(p, (k) => window[k]?.().face.state === 'idle', DEBUG, 5000));

  // the laser pointer: a switch; on, the hands are the laser (no card moves) and a red dot follows the hand in any pose
  let la;
  const lasr = async () => (await debug()).laser;
  const dotColour = { dot: [255, 38, 38] };
  const dotAtPx = (x, y) => region({ x: x - 16, y: y - 16, w: 32, h: 32 }, dotColour);
  const laserVisible = () => sr((r) => { const l = r.querySelector('.laser'); return !!l && l.offsetParent !== null; });
  const laserButton = () => sr((r) => { const b = [...r.querySelectorAll('.laser button')].find((x) => x.textContent === 'Laser pointer'); b?.click(); return !!b; });
  const laserPressed = () => sr((r) => [...r.querySelectorAll('.laser button')].find((x) => x.textContent === 'Laser pointer')?.getAttribute('aria-pressed'));
  const laserNote = () => sr((r) => { const n = r.querySelector('.laser .note'); return n && !n.hidden ? n.textContent : ''; });
  const lockShown = () => sr((r) => { const l = r.querySelector('.lock'); return !!l && !l.hidden && l.offsetParent !== null; });
  const PX = 0.75; // the fingertip, as the camera sees it: 0.75 across, 0.3 down; in the person's mirror (and poseHand's units) 0.25 across
  const PY = 0.3;
  const hold = (pose, seconds, x = PX, y = PY) => play([K(0, pose, (1 - x) * aspect, y), K(seconds, pose, (1 - x) * aspect, y)], [], seconds);
  check('laser: in presentation mode there is a "Laser pointer" button, off at first, with no flip button and no dot', (await laserVisible()) && (await laserPressed()) === 'false' && (await laserNote()) === '' && !(await sr((r) => [...r.querySelectorAll('button')].some((b) => /flip/i.test(b.textContent)))) && (await lasr()).showing === false && (await lasr()).on === false);
  check('laser: while it is off the hands do what they did (Lock my gestures is there)', await lockShown());
  await laserButton();
  check('laser: pressing it turns it on: the button is pressed, a dot comes up at once, and the note says the gestures are locked', (await laserPressed()) === 'true' && await waitFor(p, (k) => window[k]?.().laser.shown === true, DEBUG, 3000) && /Gestures are locked/.test(await laserNote()));
  la = await lasr();
  check('laser: with no hand in view the dot is at the middle of the video, where it can be seen to be on', Math.abs(la.x - 0.5) < 0.03 && Math.abs(la.y - 0.5) < 0.03, JSON.stringify(la));
  check('laser: the header says "Laser on", and Lock my gestures is gone (the hands are the laser, nothing to lock)', (await status()) === 'Laser on' && !(await lockShown()));
  await hold('open', 1.2);
  la = await lasr();
  check('laser: an open hand, nothing held up: the dot is on the index fingertip (0.75 across, 0.3 down)', la.shown === true && Math.abs(la.x - PX) < 0.03 && Math.abs(la.y - PY) < 0.03, JSON.stringify(la));
  const dotNow = await dotAtPx(PX * vframe.w, PY * vframe.h);
  check('laser: and it is really drawn: red over the blue half of the window, at that place in the sent frame', dotNow.dot.n > 25, JSON.stringify(dotNow.dot));
  await p.mouse.move(990, 880);
  await shot('presentation-laser');
  check('laser: and not at the mirror place (0.25)', (await dotAtPx(0.25 * vframe.w, PY * vframe.h)).dot.n < 8);
  check('laser mirror: in the picture Meet shows you (the sent video flipped), the dot is at 0.25 across: where your fingertip is in that picture', Math.abs((1 - la.x) - 0.25) < 0.03);
  await hold('fist', 1.0);
  check('laser: curling the fingers does not drop it or move it', (await lasr()).shown === true && Math.abs((await lasr()).x - PX) < 0.03 && Math.abs((await lasr()).y - PY) < 0.03, JSON.stringify(await lasr()));
  await play([K(0, 'open', (1 - PX) * aspect, PY), K(1.4, 'open', (1 - 0.3) * aspect, 0.6), K(1.8, 'open', (1 - 0.3) * aspect, 0.6)], [], 1.8);
  la = await lasr();
  check('laser: and it follows the hand across the picture (now 0.3 across, 0.6 down)', Math.abs(la.x - 0.3) < 0.03 && Math.abs(la.y - 0.6) < 0.03, JSON.stringify(la));
  await hold('two', 1.0, 0.3, 0.6);
  check('laser: two fingers are not the move gesture now: the hands move no card while it is on', (await debug()).hands === 'off' && (await lasr()).shown === true);
  await play([], [], 1.2);
  check('laser: the hand goes out of view and the dot waits where it was', (await lasr()).shown === true && Math.abs((await lasr()).x - 0.3) < 0.03);
  check('laser: and after a few seconds with no hand it goes quietly, nothing left in the video', (await waitFor(p, (k) => window[k]?.().laser.showing === false, DEBUG, 6000)) && (await dotAtPx(0.3 * vframe.w, 0.6 * vframe.h)).dot.n < 6);
  await hold('open', 1.0);
  check('laser: and a hand coming back brings it up on the fingertip', (await lasr()).shown === true && Math.abs((await lasr()).x - PX) < 0.03);
  await laserButton();
  await p.waitForTimeout(150);
  check('laser: pressed again it is off: the dot goes, the note goes, Lock my gestures is back', (await laserPressed()) === 'false' && (await laserNote()) === '' && (await waitFor(p, (k) => window[k]?.().laser.showing === false, DEBUG, 3000)) && (await lockShown()));
  await hold('open', 1.2);
  check('laser: and a hand shows no dot', (await lasr()).showing === false);
  await laserButton();
  await p.waitForTimeout(300);
  await clickText('Normal');
  await p.waitForTimeout(200);
  const goneAfterLeaving = await waitFor(p, (k) => window[k]?.().laser.showing === false, DEBUG, 3000); // it fades out over a fifth of a second
  check('laser: leaving presentation mode turns it off and takes the button away', (await lasr()).on === false && !(await laserVisible()) && goneAfterLeaving);
  await clickText('Presentation');
  await waitFor(p, (k) => window[k]?.().presenter.on && window[k]().deck.presenting, DEBUG);
  await p.waitForTimeout(600);
  await clickText('You');

  // nothing shown: the plain camera; shown again: the bubble comes back
  await clickText('Screen');
  await clickText('Hide from my video');
  check('presentation: with nothing shown the video is just the camera again, and no bubble', await waitFor(p, (k) => window[k]?.().presenter.layout === 0, DEBUG, 5000) && (await pres()).bubble === null && (await region({ x: 0, y: 0, w: 2000, h: 2000 }, colours)).blue.n < 300);
  await clickText('Show in my video');
  check('presentation: shown again, the window fills the video and you are back in the corner', await waitFor(p, (k) => window[k]?.().presenter.layout > 0.99 && !!window[k]().presenter.bubble, DEBUG, 5000));
  await p.waitForTimeout(500);

  // back to Normal: the card beside you, as before
  await clickText('Normal');
  check('mode: Normal takes the bubble away and puts the window back on a card (as it was), and the You tab goes', await waitFor(p, (k) => window[k]?.().presenter.layout === 0 && !window[k]().deck.presenting, DEBUG, 5000) && (await mode()) === 'Normal' && (await tabsShown()) === 'Text,Screen,Picture,Slides,Terminal' && (await tabNow()) !== 'You');
  await p.waitForTimeout(900);
  const backCard = (await dbg()).card;
  check('mode: and the card is the size and place it had in Normal', Math.abs(backCard.w - normalCard.w) < 4 && Math.abs(backCard.x - normalCard.x) < 4 && Math.abs(backCard.h - normalCard.h) < 4, JSON.stringify({ normalCard, backCard }));
  check('mode: the Laser pointer button is for presentation only: gone in Normal, and a hand shows no dot there', !(await laserVisible()) && await (async () => { await hold('open', 1.2); return (await lasr()).showing === false; })());
  await play([], [], 0.6);
  check('mode: its Size, Shape and Place are offered again', await (async () => { await clickText('Screen'); return sr((r) => ['Size', 'Shape', 'Place'].every((t) => [...r.querySelectorAll('.field')].some((f) => f.offsetParent !== null && f.textContent.startsWith(t)))); })());
  check('mode: the handles on the preview are back', await waitFor(p, (id) => document.getElementById(id)?.shadowRoot?.querySelector('.handles')?.hidden === false, PANEL, 3000));
  await clickText('Stop sharing');
  await waitFor(p, (k) => window[k]?.().screen.state === 'idle', DEBUG, 5000);
  await clickText('Slides');
  await clickText('Show in my video');
  await waitFor(p, (k) => window[k]?.().deck.shown === 'slides' && window[k]().deck.visible, DEBUG);

  // ---- the phone remote. A real phone page (the page the phone is given, from the BUILT phone-usb.mjs, served by the real server on a real
  // TCP port) is opened in a touch browser, and real touches (a flick, a pinch, a held finger) drive the real tab. Only the USB cable between
  // them is a stand-in. What only a real phone proves: Chrome's USB box, adb reverse on a real adbd, `am start`, the wake lock, how fast it is.
  await installFakeRemote();
  const phoneUsb = await import(new URL('../dist/phone-usb.mjs', import.meta.url).href);
  const RTOKEN = 'c0ffee00c0ffee00c0ffee00c0ffee00';
  let rs = null;
  const rtcp = net.createServer((sock) => {
    sock.on('error', () => {});
    if (rs) void rs.handle({ readable: Readable.toWeb(sock), writable: Writable.toWeb(sock) });
    else sock.destroy();
  });
  const rport = await listen(rtcp);
  const RURL = `http://127.0.0.1:${rport}/r/${RTOKEN}`;
  const newRemoteServer = () => {
    rs = new phoneUsb.RemoteServer(RTOKEN, phoneUsb.remotePage());
    rs.setPort(rport);
    rs.onMessage = (t) => p.evaluate((t) => window.remoteHandlers?.message(t), t).catch(() => {});
    rs.onPage = (c) => p.evaluate((c) => window.remoteHandlers?.page(c), c).catch(() => {});
  };
  await p.exposeFunction('__remoteOut', (t) => rs?.send(t));
  await p.exposeFunction('__remotePic', (b64) => rs?.sendBinary(Buffer.from(b64, 'base64')));
  await p.exposeFunction('__remoteClose', () => void rs?.close());
  const remoteInfo = async () => (await debug()).remote;
  const remoteButton = () => sr((r) => { const b = [...r.querySelectorAll('.laser button')].find((x) => x.classList.contains('remote')); return b ? { text: b.textContent, pressed: b.getAttribute('aria-pressed'), shown: b.offsetParent !== null } : null; });
  const pressRemote = () => sr((r) => { const b = [...r.querySelectorAll('.laser button')].find((x) => x.classList.contains('remote')); b?.click(); return !!b; });
  const remoteNote = () => sr((r) => { const n = r.querySelector('.laser .remote-note'); return n && !n.hidden ? n.textContent : ''; });
  /** The labels on the laser line that are cut off (their text is wider than the button), and whether the panel scrolls sideways. */
  const cutLabels = () => sr((r) => [...r.querySelectorAll('.laser-line button')].filter((b) => b.offsetParent !== null && b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent));
  const sideways = () => sr((r) => { const pn = r.querySelector('.panel'); return pn.scrollWidth > pn.clientWidth + 1; });
  const stress = (on) => sr((r, on) => { r.querySelector('#stress')?.remove(); if (on) { const st = document.createElement('style'); st.id = 'stress'; st.textContent = '.tab, .seg, .small, .main, .link, .note, .hint, .field > span, .drop-title, .drop-text { font-size: 17px !important; }'; r.append(st); } }, on);
  const REMOTE_NAME = 'Samsung Galaxy S24 Ultra 5G';
  await p.evaluate((n) => { window.remoteName = n; }, REMOTE_NAME);

  await clickText('Presentation');
  await waitFor(p, (k) => window[k]?.().presenter.on && window[k]().deck.presenting, DEBUG);
  await p.waitForTimeout(600);
  const r_tabsBefore = await tabsShown();
  check('remote: in presentation mode the laser line has one more button, "Phone remote", beside "Laser pointer"; there is no new tab and nothing to say yet', JSON.stringify((await remoteButton())) === JSON.stringify({ text: 'Phone remote', pressed: 'false', shown: true }) && (await sr((r) => [...r.querySelectorAll('.laser button')].map((b) => b.textContent).join())) === 'Laser pointer,Phone remote' && (await remoteNote()) === '' && /Laser pointer/.test(await sr((r) => r.querySelector('.laser').textContent)));
  check('remote: and the panel still fits (nothing pushed it sideways), with no label cut off on the line', !(await sideways()) && (await cutLabels()).length === 0, JSON.stringify(await cutLabels()));
  await stress(true);
  check('remote: also with the text a third bigger (Meet\'s wider font): no label is cut off (the buttons go one above the other if they must) and nothing is pushed sideways', !(await sideways()) && (await cutLabels()).length === 0, JSON.stringify(await cutLabels()));
  await stress(false);

  newRemoteServer();
  await pressRemote();
  check('remote: pressing it asks for the phone in the click itself (Chrome\'s USB box needs that), and connects', await waitFor(p, (k) => window[k]?.().remote.state === 'on', DEBUG, 8000) && (await p.evaluate(() => window.remoteActive)) === true && (await remoteInfo()).name === REMOTE_NAME);
  check('remote: the button now says Disconnect (a long phone name would not fit a button), and the note under it names the phone and says it is opening', JSON.stringify(await remoteButton()) === JSON.stringify({ text: 'Disconnect', pressed: 'true', shown: true }) && (await remoteNote()).includes(`Opening the remote on ${REMOTE_NAME}`));
  check('remote: with a long phone name nothing is cut off and nothing is pushed sideways, also with the text a third bigger', !(await sideways()) && (await cutLabels()).length === 0 && await (async () => { await stress(true); const ok = !(await sideways()) && (await cutLabels()).length === 0; await stress(false); return ok; })());
  check('remote: connecting changed nothing else in the panel (same tabs)', (await tabsShown()) === r_tabsBefore);
  check('remote: the phone code is not asked to share its screen (nothing started on the Screen tab)', (await scr()).state === 'idle' || (await scr()).kind !== 'phone');

  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const rph = await phoneCtx.newPage();
  const r_cdp = await phoneCtx.newCDPSession(rph);
  const r_touch = (type, ...points) => r_cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const r_swipe = async (x0, x1, y = 420) => {
    await r_touch('touchStart', [x0, y]);
    for (let i = 1; i <= 6; i++) { await r_touch('touchMove', [x0 + ((x1 - x0) * i) / 6, y + i]); await rph.waitForTimeout(12); }
    await r_touch('touchEnd');
  };
  const phView = () => rph.evaluate(() => { const v = document.getElementById('view'); const r = v.getBoundingClientRect(); const img = document.getElementById('img'); return { hidden: v.hidden, x: r.left, y: r.top, w: r.width, h: r.height, loaded: img.naturalWidth > 0, transform: img.style.transform, count: document.getElementById('count').textContent, msg: document.getElementById('msg').hidden ? '' : document.getElementById('msg').textContent, dot: !document.getElementById('dot').hidden }; });
  const r_scale = (t) => Number(/scale\(([\d.e+-]+)\)/.exec(t)?.[1] ?? 0);
  const r_slideCount = (await dbg()).slides.length;

  const r_bad404 = await Promise.all([fetch(`http://127.0.0.1:${rport}/r/ffffffffffffffffffffffffffffffff`), fetch(`http://127.0.0.1:${rport}/`)]).then((rs2) => rs2.map((r) => r.status));
  check('remote: a request without the token (or with a wrong one) gets a 404 from the server on the phone\'s port', r_bad404.join() === '404,404');
  await rph.goto(RURL);
  check('remote: the phone page opens and shows the slide that is going into the video (its picture arrived and is fitted to the phone)', await rph.waitForFunction(() => { const v = document.getElementById('view'); return !v.hidden && document.getElementById('img').naturalWidth > 0; }, null, { timeout: 15000 }).then(() => true, () => false));
  let r_v0 = await phView();
  check('remote: it fits the slide to the phone (full width, the slide\'s shape, in the middle), and says which slide of how many', Math.abs(r_v0.w - 390) < 2 && Math.abs(r_v0.h / r_v0.w - 9 / 16) < 0.02 && Math.abs(r_v0.y + r_v0.h / 2 - 422) < 3 && r_v0.count === `1 / ${r_slideCount}`, JSON.stringify(r_v0));
  check('remote: the tab knows a phone page is connected, and it was sent the view, then the picture, in that order', (await remoteInfo()).page === true && JSON.stringify((await p.evaluate(() => window.remoteSent.slice(0, 3).map((s) => (s.startsWith('bytes:') ? 'bytes' : JSON.parse(s).t))))) === '["view","pic","bytes"]');
  check('remote: the note under the buttons now names the phone and says what the fingers do', (await remoteNote()).includes(`Connected to ${REMOTE_NAME}.`) && /Swipe: next slide\. Pinch: zoom\. Press and hold: point\./.test(await remoteNote()));
  check('remote: the phone page puts no phone-specific pixels in the way (no scrolling, nothing to pinch in the browser)', await rph.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight));
  await shot('remote-phone-page');

  // a flick to the left is the next slide
  const r_src0 = await rph.evaluate(() => document.getElementById('img').src);
  await r_swipe(320, 70);
  check('remote: a flick to the left changes the slide in the video (the next one), and the phone shows the new slide with its number', await waitFor(p, (k) => window[k]?.().deck.index === 1, DEBUG, 5000) && (await rph.waitForFunction((n) => document.getElementById('count').textContent === n, `2 / ${r_slideCount}`, { timeout: 5000 }).then(() => true, () => false)));
  check('remote: it sent the new slide\'s own picture (the phone shows a different picture now)', await rph.waitForFunction((s) => { const i = document.getElementById('img'); return i.src !== s && i.naturalWidth > 0 && !document.getElementById('view').hidden; }, r_src0, { timeout: 5000 }).then(() => true, () => false));
  await r_swipe(70, 320);
  check('remote: a flick to the right goes back', await waitFor(p, (k) => window[k]?.().deck.index === 0, DEBUG, 5000));
  // not a flick: a short or a slow or a mostly-vertical drag changes nothing
  await r_swipe(200, 180);
  await r_touch('touchStart', [200, 300]); await r_touch('touchMove', [215, 400]); await r_touch('touchMove', [220, 560]); await r_touch('touchEnd');
  await p.waitForTimeout(300);
  check('remote: a short drag and a mostly-downward one change nothing', (await dbg()).index === 0);

  // a pinch zooms the slide in the video, and the phone zooms with it
  const r_zoom0 = (await dbg()).zoom;
  const r_s0 = r_scale((await phView()).transform);
  await r_touch('touchStart', [165, 421], [225, 421]);
  for (let i = 1; i <= 8; i++) { await r_touch('touchMove', [165 - i * 8, 421], [225 + i * 8, 421]); await rph.waitForTimeout(14); }
  await r_touch('touchEnd');
  await p.waitForTimeout(400);
  const r_zoom1 = (await dbg()).zoom;
  const r_s1 = r_scale((await phView()).transform);
  check('remote: spreading two fingers zooms the slide in the video (by about the spread: 60 to 188 pixels apart)', r_zoom0 === 1 && r_zoom1 > 2.2 && r_zoom1 < 4, `${r_zoom0} -> ${r_zoom1}`);
  check('remote: and the phone shows the same, zoomed part', r_s1 > r_s0 * 2 && Math.abs(r_s1 / r_s0 - r_zoom1) < 0.25 * r_zoom1, `${r_s0} -> ${r_s1}`);
  const r_crop1 = (await dbg()).crop;
  await r_touch('touchStart', [150, 400], [240, 400]);
  for (let i = 1; i <= 6; i++) { await r_touch('touchMove', [150 + i * 10, 400], [240 + i * 10, 400]); await rph.waitForTimeout(14); }
  await r_touch('touchEnd');
  await p.waitForTimeout(300);
  const r_crop2 = (await dbg()).crop;
  check('remote: dragging two fingers to the right moves the picture with them (the part in the video goes left), without changing the zoom', r_crop2.x < r_crop1.x - 20 && Math.abs(r_crop2.w - r_crop1.w) < 2, `${JSON.stringify(r_crop1)} -> ${JSON.stringify(r_crop2)}`);
  await r_touch('touchStart', [200, 421]); await r_touch('touchEnd'); await rph.waitForTimeout(90);
  await r_touch('touchStart', [203, 423]); await r_touch('touchEnd');
  check('remote: two quick taps give the whole slide back', await waitFor(p, (k) => window[k]?.().deck.zoom === 1, DEBUG, 3000));

  // a finger pressed and held is the laser: where it is on the phone is the same place on the slide in the video
  await p.waitForTimeout(700);
  const r_card = (await dbg()).card;
  const r_pv = await phView();
  const r_at = (u, v) => ({ x: r_pv.x + u * r_pv.w, y: r_pv.y + v * r_pv.h, fx: r_card.x + u * r_card.w, fy: r_card.y + v * r_card.h });
  const r_A = r_at(0.5, 0.5);
  check('remote: (before the hold there is no dot, and the hand laser is off)', (await lasr()).showing === false && (await lasr()).on === false);
  await r_touch('touchStart', [r_A.x, r_A.y]);
  await rph.waitForTimeout(450);
  la = await lasr();
  check('remote: held for a moment, the dot comes up in the video (and the phone shows a ring under the finger), without turning the hand laser on', la.pointing === true && la.showing === true && la.on === false && (await phView()).dot === true);
  await p.waitForTimeout(250);
  check('remote: it is red in the video at the same place of the slide as the finger on the phone (the middle)', (await dotAtPx(r_A.fx, r_A.fy)).dot.n > 25, JSON.stringify(await dotAtPx(r_A.fx, r_A.fy)));
  const r_B = r_at(0.2, 0.75);
  for (let i = 1; i <= 8; i++) { await r_touch('touchMove', [r_A.x + ((r_B.x - r_A.x) * i) / 8, r_A.y + ((r_B.y - r_A.y) * i) / 8]); await rph.waitForTimeout(16); }
  await p.waitForTimeout(500);
  check('remote: moving the finger moves the dot (to a fifth across and three quarters down)', (await dotAtPx(r_B.fx, r_B.fy)).dot.n > 25 && (await dotAtPx(r_A.fx, r_A.fy)).dot.n < 8, JSON.stringify([await dotAtPx(r_B.fx, r_B.fy), await dotAtPx(r_A.fx, r_A.fy)]));
  check('remote: while it is up the slide does not change', (await dbg()).index === 0);
  await r_touch('touchEnd');
  await p.waitForTimeout(500);
  check('remote: lifting the finger leaves the dot where it was for a moment', (await lasr()).pointing === false && (await lasr()).showing === true && (await dotAtPx(r_B.fx, r_B.fy)).dot.n > 25 && (await phView()).dot === false);
  check('remote: and then it fades out of the video', await waitFor(p, (k) => window[k]?.().laser.showing === false, DEBUG, 6000));
  // a flick across the slide is not the laser: no dot streaks over the slide
  let r_streak = 0;
  const r_watcher = (async () => { for (let i = 0; i < 12; i++) { r_streak += (await region({ x: 0, y: 0, w: 4000, h: 4000 }, dotColour)).dot.n > 25 ? 1 : 0; await p.waitForTimeout(20); } })();
  await r_swipe(320, 70);
  await r_watcher;
  check('remote: a flick that changes the slide never shows the dot', r_streak === 0 && (await dbg()).index === 1);
  await r_swipe(70, 320);
  await waitFor(p, (k) => window[k]?.().deck.index === 0, DEBUG, 5000);

  // Disconnect from the panel: the phone says so
  await pressRemote();
  check('remote: Disconnect lets the phone go (its link is closed once), and the button is back to "Phone remote"', await waitFor(p, (k) => window[k]?.().remote.state === 'off', DEBUG, 5000) && (await p.evaluate(() => window.remoteClosed)) === 1 && (await remoteButton()).text === 'Phone remote' && (await remoteNote()) === '');
  check('remote: and the phone page says the remote was turned off, in plain words, instead of retrying forever', await rph.waitForFunction(() => /turned off in Meet/.test(document.getElementById('msg').textContent), null, { timeout: 5000 }).then(() => true, () => false));
  check('remote: the dot is gone with it', (await lasr()).pointing === false);

  // leaving presentation mode lets the phone go
  newRemoteServer();
  await pressRemote();
  await waitFor(p, (k) => window[k]?.().remote.state === 'on', DEBUG, 8000);
  const r_closedBefore = await p.evaluate(() => window.remoteClosed);
  await clickText('Normal');
  check('remote: going back to Normal turns the remote off and lets the phone go (it is a presentation tool, like the laser)', await waitFor(p, (k) => window[k]?.().remote.state === 'off', DEBUG, 5000) && (await p.evaluate(() => window.remoteClosed)) === r_closedBefore + 1 && !(await laserVisible()));
  await clickText('Presentation');
  await waitFor(p, (k) => window[k]?.().presenter.on && window[k]().deck.presenting, DEBUG);
  await p.waitForTimeout(400);
  check('remote: back in presentation mode it starts off, as the laser does', (await remoteButton()).text === 'Phone remote' && (await remoteInfo()).state === 'off');

  // the phone can be used by one thing at a time, and each says so in plain words
  const r_hooksBefore = await p.evaluate(() => window.remoteSay.length);
  await installFakePhone();
  await clickText('Screen');
  await clickText('Share an Android phone');
  await waitFor(p, (k) => window[k]?.().screen.state === 'live' && window[k]().screen.kind === 'phone', DEBUG, 20000);
  newRemoteServer();
  await pressRemote();
  check('remote: while the phone is on the Screen tab, Phone remote says so, in plain words (and does not touch the phone)', await waitFor(p, (k) => window[k]?.().remote.state === 'error', DEBUG, 5000) && /Screen tab/.test(await remoteNote()) && /Stop sharing/.test(await remoteNote()) && (await p.evaluate(() => window.remoteSay.length)) === r_hooksBefore && (await remoteButton()).text === 'Phone remote');
  await clickText('Stop sharing');
  await waitFor(p, (k) => window[k]?.().screen.state === 'idle', DEBUG, 5000);
  newRemoteServer();
  await pressRemote();
  check('remote: and once the phone is let go on the Screen tab the remote can have it (the error is cleared)', await waitFor(p, (k) => window[k]?.().remote.state === 'on', DEBUG, 8000) && (await remoteNote()) !== '' && !/Screen tab/.test(await remoteNote()));
  const r_phoneHooksBefore = await p.evaluate(() => window.phoneSay.length);
  await clickText('Share an Android phone');
  check('remote: while the remote has the phone, sharing it on the Screen tab says so (and does not touch the phone)', await waitFor(p, (k) => /Phone remote/.test(window[k]?.().screen.error), DEBUG, 5000) && (await p.evaluate(() => window.phoneSay.length)) === r_phoneHooksBefore && (await scr()).state === 'idle');
  // the cable is pulled
  await p.evaluate(() => window.remoteUnplug());
  check('remote: the cable being pulled turns the remote off with a plain sentence, and lets the link go', await waitFor(p, (k) => window[k]?.().remote.state === 'error', DEBUG, 5000) && /unplugged/.test(await remoteNote()) && (await remoteButton()).text === 'Phone remote' && (await p.evaluate(() => window.remoteClosed)) >= 2);
  await phoneCtx.close();
  rtcp.close();
  await p.evaluate(() => { delete window.__inframeRemoteTest; });
  await clickText('Normal');
  await waitFor(p, (k) => !window[k]?.().presenter.on, DEBUG, 5000);
  await p.waitForTimeout(500);
  await clickText('Slides');
  await clickText('Show in my video');
  await waitFor(p, (k) => window[k]?.().deck.shown === 'slides' && window[k]().deck.visible, DEBUG);

  // ---- cost, and putting it away
  await p.waitForTimeout(1500);
  const cost = (await debug()).processMs;
  check('cost: drawing the slide into each frame is cheap (under 8 ms a frame on average here)', cost < 8, `${cost.toFixed(2)} ms`);
  await clickText('Hide from my video');
  await p.waitForTimeout(800);
  const hidden = await region({ x: 0, y: 0, w: 2000, h: 2000 });
  check('present: "Hide from my video" takes it out of the video again', (await dbg()).visible === false && (await dbg()).card === null && hidden.light < 0.2);
  await p.evaluate(() => window.camOff());
  check('meet: when Meet stops the camera, the panel says it is waiting again', await waitFor(p, (k) => window[k]?.().camera === false, DEBUG) && (await waitFor(p, (id) => (document.getElementById(id)?.shadowRoot?.querySelector('.panel')?.textContent ?? '').includes('Waiting for your camera'), PANEL)));

  // ---- after a reload: the panel where it was left, and the snapshots of a file remembered
  await p.goto(MEET);
  await p.evaluate(code);
  check('panel: after a reload, the bookmark brings the panel back where it was left', await waitFor(p, (id) => !!document.getElementById(id), PANEL) && Math.abs((await box()).x - placed.x) <= 1 && Math.abs((await box()).y - placed.y) <= 1, `${JSON.stringify(await box())} against ${JSON.stringify(placed)}, saved ${await p.evaluate((k) => localStorage.getItem(k), `${ID}:panel-position`)}`);
  await clickText('Slides'); // a fresh panel opens on Text
  await clickText('Sample deck');
  await waitFor(p, (k) => window[k]?.().deck.state === 'ready', DEBUG);
  check('snapshot: opening the same file again brings back its snapshots', (await dbg()).snapshots.length === 1 && (await dbg()).snapshots[0].slide === 2, JSON.stringify((await dbg()).snapshots));

  // ---- closing with ×: the slide leaves the video, the file and the panel go, the video keeps running; the bookmark starts afresh
  await p.evaluate(() => window.cam());
  await waitFor(p, (k) => window[k]?.().camera && window[k]().model === 'ready', DEBUG, 90000);
  await clickText('Show in my video');
  check('close: (a slide is in the video before closing)', await waitFor(p, (k) => window[k]?.().deck?.visible && !!window[k]().deck.card, DEBUG));
  await installFakeScreen();
  await clickText('Screen');
  await clickText('Share a window');
  await waitFor(p, (k) => window[k]?.().screen.state === 'live', DEBUG, 8000);
  await clickText('Show in my video');
  check('close: (a shared window is in the video before closing)', await waitFor(p, (k) => window[k]?.().deck.shown === 'screen' && window[k]().deck.visible && !!window[k]().deck.card, DEBUG));
  await p.waitForTimeout(600);
  const hd2 = await headAt();
  await p.mouse.click(hd2.x, hd2.y); // folded, to see that the fresh panel is not
  check('close: the title bar has a × to close it, named for screen readers', await sr((r) => r.querySelector('.close')?.getAttribute('aria-label') === 'Close InFrame' && r.querySelector('.close').offsetParent !== null));
  await shot('close-button');
  await sr((r) => r.querySelector('.close').click());
  check('close: × lets go of the shared window (Chrome\'s share ends)', await waitFor(p, () => window.screenTrack?.readyState === 'ended', null, 5000));
  check('close: × takes the panel off the page and closes the tool', await waitFor(p, ([id, k]) => !document.getElementById(id) && window[k]?.().open === false, [PANEL, DEBUG]));
  check('close: × also lets go of the terminal helper (its link to this page ends; the helper keeps running)', await (async () => { for (let i = 0; i < 40; i++) { if (helperEvents.some((e) => /tab disconnected/.test(e))) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })());
  await p.waitForTimeout(500);
  const framesAtClose = (await debug()).frames;
  const closedVideo = await region({ x: 0, y: 0, w: 2000, h: 2000 });
  const stored = await p.evaluate(() => Object.keys(localStorage).map((k) => `${k}=${localStorage.getItem(k)}`).join('\n'));
  check('close: nothing pasted was ever saved in the browser (only snapshot boxes and the panel\'s spot)', !/Speed please|Caption check|Pasted from the clipboard|quick brown fox|chart\.png|Pasted picture/.test(stored), stored.slice(0, 200));
  check('close: the slide leaves the video at once, and the camera keeps running, untouched', closedVideo.light < 0.2 && (await waitFor(p, ([k, n]) => window[k]().frames > n + 10, [DEBUG, framesAtClose])), `${(closedVideo.light * 100).toFixed(1)}% light`);
  await p.evaluate(code);
  check('close: the bookmark then opens it afresh: one panel, open, no file, the drop zone', await waitFor(p, ([id, k]) => !!document.getElementById(id) && window[k]?.().open === true && window[k]().deck.state === 'empty' && window[k]().deck.file === '', [PANEL, DEBUG]) && (await p.locator(`#${PANEL}`).count()) === 1 && !(await box()).closed && /Drop a PowerPoint or Excel file here/.test(await panelText()));
  check('close: after reopening, the hand model loads again and nothing is in the video', await waitFor(p, (k) => window[k]?.().model === 'ready', DEBUG, 90000) && (await region({ x: 0, y: 0, w: 2000, h: 2000 })).light < 0.2);
  await clickText('Slides'); // a fresh panel opens on Text
  await clickText('Sample deck');
  await waitFor(p, (k) => window[k]?.().deck.state === 'ready', DEBUG);
  await clickText('Show in my video');
  check('close: after reopening, a file opens and shows in the video again, and its saved snapshots are still there', await waitFor(p, (k) => window[k]?.().deck.visible && !!window[k]().deck.card, DEBUG) && (await dbg()).snapshots.length === 1);
  await p.waitForTimeout(800);
  check('close: (the reopened slide is really in the video)', (await region((await dbg()).card)).light > 0.3);
  await sr((r) => r.querySelector('.close').click());
  await waitFor(p, (id) => !document.getElementById(id), PANEL);
  await p.evaluate(code);
  check('close: closing and opening again works more than once', await waitFor(p, ([id, k]) => !!document.getElementById(id) && window[k]?.().open === true && window[k]().deck.state === 'empty', [PANEL, DEBUG]));
  // closed and reopened more times than Chrome allows live WebGL contexts (16): the hand model starts every time, and closing
  // lets its context go (if it did not, Chrome would warn and drop the oldest)
  const delegates = [];
  let reopened = 0;
  const glBefore = glStarts;
  for (let i = 0; i < 18; i++) {
    if (!(await waitFor(p, (k) => window[k]?.().model === 'ready', DEBUG, 60000))) break;
    delegates.push((await debug()).delegate);
    await sr((r) => r.querySelector('.close').click());
    await waitFor(p, (id) => !document.getElementById(id), PANEL);
    await p.evaluate(code);
    if (await waitFor(p, ([id, k]) => !!document.getElementById(id) && window[k]?.().open === true, [PANEL, DEBUG])) reopened++;
  }
  const lastReady = await waitFor(p, (k) => window[k]?.().model === 'ready', DEBUG, 60000);
  check('close: closed and reopened 18 more times (past the 16 live WebGL contexts Chrome allows), the hand model starts every time, and no context is dropped', reopened === 18 && lastReady && delegates.length === 18 && glNotes.length === 0, `delegates ${[...new Set(delegates)].join(',')}; GL starts ${glStarts - glBefore}; ${glNotes.slice(0, 3).join(' | ')}`);

  check('meet: no security-policy or Trusted Types complaints, and no errors, from start to finish', problems.length === 0, problems.slice(0, 4).join(' | '));
} finally {
  helper?.close();
  await browser.close();
  site.close();
  meet.close();
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
