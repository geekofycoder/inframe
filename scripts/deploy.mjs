// Builds the site and publishes dist/ to the gh-pages branch of this repository's "origin" remote. GitHub Pages serves that branch,
// and it holds two sites side by side: the stable site, built from the main branch, at its root, and the dev site, built from the
// dev branch, in its dev/ folder. A deploy replaces only its own part and keeps the other, and it adds one commit to gh-pages
// (it does not force-push). From any other branch it refuses. Run it with `npm run deploy` from the project folder.
// The bookmark is made from wherever the site is served, so nothing else needs setting.
// DEPLOY_DRY_RUN=1 builds and puts the result together but does not push, and says where it left the folder.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...options });
const out = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: 'utf8', ...options }).trim();

const branch = out('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
let folder; // where on the published site this branch goes: '' is the root
if (branch === 'main') folder = '';
else if (branch === 'dev') folder = 'dev';
else {
  console.error(`Deploy from main (the stable site) or dev (the dev site). This branch is "${branch}".`);
  process.exit(2);
}
const dryRun = process.env.DEPLOY_DRY_RUN === '1';

run('npm', ['run', 'build']);
const remote = out('git', ['remote', 'get-url', 'origin']);
const name = out('git', ['config', 'user.name']);
const email = out('git', ['config', 'user.email']);
const message = process.env.DEPLOY_MESSAGE || `Publish the ${folder ? 'dev' : 'stable'} site (${branch} ${out('git', ['rev-parse', '--short', 'HEAD'])})`;
// the published files are large (the hand model and its WebAssembly): HTTP/1.1 and a low-speed limit got a stalled push through
const net = ['-c', 'http.version=HTTP/1.1', '-c', 'http.postBuffer=524288000', '-c', 'http.lowSpeedLimit=2000', '-c', 'http.lowSpeedTime=90'];

const tmp = mkdtempSync(join(tmpdir(), 'pages-'));
let keep = false;
try {
  run('git', [...net, 'clone', '--quiet', '--depth', '1', '--branch', 'gh-pages', remote, tmp]);
  if (folder) {
    rmSync(join(tmp, folder), { recursive: true, force: true });
    cpSync('dist', join(tmp, folder), { recursive: true });
  } else {
    // the stable site is everything except the dev site's folder
    for (const entry of readdirSync(tmp)) if (entry !== '.git' && entry !== 'dev') rmSync(join(tmp, entry), { recursive: true, force: true });
    cpSync('dist', tmp, { recursive: true });
  }
  writeFileSync(join(tmp, '.nojekyll'), ''); // serve the files as they are, without Jekyll
  const git = (...args) => run('git', args, { cwd: tmp });
  git('config', 'user.name', name);
  git('config', 'user.email', email);
  git('add', '-A');
  if (out('git', ['status', '--porcelain'], { cwd: tmp }) === '') {
    console.log('The published site already has these files: nothing to push.');
  } else if (dryRun) {
    keep = true;
    console.log(`Dry run: the finished site is in ${tmp} (not committed, not pushed).`);
  } else {
    git('commit', '-q', '-m', message);
    run('git', [...net, 'push', 'origin', 'gh-pages'], { cwd: tmp });
    const site = /github\.com[:/]([^/]+)\/(.+?)(\.git)?$/.exec(remote);
    if (site) console.log(`Published: https://${site[1]}.github.io/${site[2]}/${folder ? `${folder}/` : ''}`);
  }
} finally {
  if (!keep) rmSync(tmp, { recursive: true, force: true });
}
