// Builds the terminal helper into the small package the site serves, so that a host needs one command and no copy of this repository:
//
//   npx <site>/inframe-terminal-<version>.tgz [program]
//
// The package is one readable file (terminal/cli.mjs with the screen keeper and the websocket library bundled in) plus its one native
// dependency, the pseudo-terminal library, which npm fetches (with the right prebuilt binary for the computer) when the command runs.
// `npm run build` runs this last, into dist/, so a deploy publishes it with the site. The checks run it into a temporary folder.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import { BRAND } from '../src/brand.ts';
import { HELPER_VERSION, helperFile } from '../src/meet/term-protocol.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** The oldest Node the helper is meant for. A guess from what it uses: only Node 26 has been run (README, "Not tried"). */
export const NODE_RANGE = '>=20';

const README = `# inframe-terminal

The helper for the Terminal tab of ${BRAND.name} (${BRAND.repo}): it runs one program in a real terminal on your computer and
sends its screen to your InFrame tab, which puts it on a card in your Google Meet video.

Run it from the folder you want to show, with the command the Terminal tab shows:

    npx <address from the tab> [program]

\`program\` is what to show (for example \`claude\`); a shell when left out. It starts in the folder you ran it from (\`--cwd DIR\`
chooses another). Then press "Show in my video" in the tab, and type there: this window only shows messages, and Ctrl+C in it ends
everything. Needs Node.js ${NODE_RANGE.replace('>=', '')} or newer.

Whatever the program shows goes into your video once you press Show: keep secrets out of its folder and environment.
`;

/** Bundles the helper and packs it into outDir. Resolves to the path of the .tgz. */
export async function buildHelper(outDir) {
  const rootPackage = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const pty = rootPackage.devDependencies['@lydell/node-pty'];
  if (!pty) throw new Error('package.json has no @lydell/node-pty to depend on');
  const work = mkdtempSync(join(tmpdir(), 'inframe-helper-'));
  try {
    mkdirSync(join(work, 'bin'));
    const bin = join(work, 'bin', 'inframe-terminal.mjs');
    const bundle = await rolldown({
      input: join(ROOT, 'terminal', 'cli.mjs'),
      platform: 'node',
      external: ['@lydell/node-pty'],
      logLevel: 'warn',
    });
    await bundle.write({ file: bin, format: 'esm', banner: '#!/usr/bin/env node' });
    await bundle.close();
    chmodSync(bin, 0o755);
    const manifest = {
      name: 'inframe-terminal',
      version: HELPER_VERSION,
      description: `Put a terminal in your Google Meet video: the helper for ${BRAND.name}'s Terminal tab.`,
      type: 'module',
      bin: { 'inframe-terminal': 'bin/inframe-terminal.mjs' },
      files: ['bin'],
      engines: { node: NODE_RANGE },
      dependencies: { '@lydell/node-pty': pty },
      homepage: BRAND.repo,
    };
    writeFileSync(join(work, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(work, 'README.md'), README);
    const out = resolve(outDir);
    mkdirSync(out, { recursive: true });
    execFileSync('npm', ['pack', '--pack-destination', out, '--silent'], { cwd: work, stdio: ['ignore', 'ignore', 'inherit'] });
    return join(out, helperFile());
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = await buildHelper(join(ROOT, 'dist'));
  console.log(`built ${file.replace(`${ROOT}/`, '')}`);
}
