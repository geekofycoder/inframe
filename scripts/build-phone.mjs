// Builds the USB side of "Share an Android phone" (src/meet/phone-usb.ts, with the Tango debug-bridge libraries inside) into one file,
// dist/phone-usb.mjs. meet.js downloads it only when someone presses the phone button (see phone.ts), so the libraries cost nothing
// for people who never share a phone, and they stay out of meet.js, which has to pass the checks for things Meet's rules refuse.
// `npm run build` runs this after the page and meet.js. Run it by itself with: node scripts/build-phone.mjs [outDir]
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Bundles the phone code into outDir/phone-usb.mjs and returns its path. */
export async function buildPhone(outDir = join(ROOT, 'dist')) {
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, 'phone-usb.mjs');
  const bundle = await rolldown({ input: join(ROOT, 'src', 'meet', 'phone-usb.ts'), platform: 'browser', logLevel: 'warn' });
  await bundle.write({ file, format: 'esm', minify: true });
  await bundle.close();
  return file;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const file = await buildPhone(process.argv[2] ? resolve(process.argv[2]) : undefined);
  console.log(`built ${file}`);
}
