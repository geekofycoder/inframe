// Serves the built site (dist/) from this computer, so a change can be tried on a real Google Meet call before it is published.
// `vite preview` cannot do this: Meet's page downloads meet.js from another address, which needs a CORS header, and this adds it.
//
//   npm run build && npm run serve
//
// It prints a second bookmark, "InFrame (local)", to make beside the real one: its address is the line it prints that starts with
// javascript: . Click it in the Meet tab, in place of the real bookmark. The real bookmark and the published site are not touched.
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
if (!existsSync(join(DIST, 'meet.js'))) {
  console.error('There is no build yet. Run `npm run build` first.');
  process.exit(1);
}
const { BRAND } = await import(new URL('../src/brand.ts', import.meta.url).href);
const { bookmarkletHref } = await import(new URL('../src/bookmarklet.ts', import.meta.url).href);
const PORT = Number(process.env.PORT ?? 5174);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.pptx': 'application/octet-stream', '.xlsx': 'application/octet-stream' };
// Chrome asks a public page's request to this computer for permission; this answers the check it sends first
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-private-network': 'true', 'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'cache-control': 'no-store' };

http
  .createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = normalize(join(DIST, path));
    if (!file.startsWith(DIST)) {
      res.writeHead(403, CORS);
      res.end('no');
      return;
    }
    try {
      const body = readFileSync(file);
      res.writeHead(200, { ...CORS, 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404, CORS);
      res.end('not found');
    }
  })
  .listen(PORT, '127.0.0.1', () => {
    const site = `http://localhost:${PORT}/`;
    console.log(`${BRAND.name} (this build) is served at ${site}\n`);
    console.log(`Make a bookmark named "${BRAND.name} (local)" and paste this line as its address:\n`);
    console.log(bookmarkletHref(site));
    console.log('\nThen open Google Meet, turn the camera off and on once, and click that bookmark. Stop this with Ctrl+C.');
  });
