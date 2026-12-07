// Offline checks of the bookmarklet's text: that it is valid JavaScript, that it keeps the properties that make it work on Meet,
// and that it fits in a bookmark. The behaviour on a Meet-like page is checked in a browser (meet-check.mjs).
// Run: npm test
const src = new URL('../src/', import.meta.url).href;
const { bookmarkletCode, bookmarkletHref } = await import(src + 'bookmarklet.ts');
const { BRAND } = await import(src + 'brand.ts');

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
};

for (const url of ['https://example.github.io/inframe/', 'http://localhost:4173/index.html', 'https://example.com/a b/index.html?x="y"&z=1']) {
  const code = bookmarkletCode(url);
  let parses = true;
  try {
    new Function(code);
  } catch {
    parses = false;
  }
  check(`valid JavaScript for ${url}`, parses);
  const href = bookmarkletHref(url);
  check(`  the address round-trips`, href.startsWith('javascript:') && decodeURIComponent(href.slice('javascript:'.length)) === code);
  check(`  it fits in a bookmark (under 8000 characters, far below what browsers accept)`, href.length < 8000, `${href.length}`);
  check(`  it names the site's address exactly once`, code.split(JSON.stringify(url)).length === 2);
}

const code = bookmarkletCode('https://example.com/index.html');
check('on Meet it downloads meet.js as text and runs it from a blob: address through a Trusted Types policy', code.includes('"meet.google.com"') && code.includes("'meet.js'") && code.includes('URL.createObjectURL') && code.includes('trustedTypes.createPolicy') && code.includes('createScriptURL'));
check('anywhere else it only says that it works in Google Meet (and downloads nothing)', code.indexOf('works in Google Meet') < code.indexOf("'meet.js'") && /indexOf\(location\.hostname\)<0\)\{note\(/.test(code));
check(`a second click on Meet brings the panel back instead of loading it again`, code.includes(`window.__${BRAND.id}.show()`) && code.indexOf(`window.__${BRAND.id}.show()`) < code.indexOf("'meet.js'"));
check("a Trusted Types policy that Meet refuses is reported as Meet's security settings, not as the network", code.includes('would not let it run') && /try\{if\(window\.trustedTypes\)/.test(code));
check('problems are shown as a note on the page, not as a blocking alert', !code.includes('alert(') && code.includes('function note('));
check(`it carries the product's name (${BRAND.name})`, code.includes(BRAND.name));
check('the scripted-hands switch is off in the real bookmark, and on only when asked for', !code.includes('dataset.test') && bookmarkletCode('https://example.com/', { test: true }).includes("s.dataset.test='1'"));
check('the host list can be changed for the browser checks, and then Meet is not in it', bookmarkletCode('https://example.com/', { meetHosts: ['x.test'] }).includes('["x.test"]') && !bookmarkletCode('https://example.com/', { meetHosts: ['x.test'] }).includes('["meet.google.com"]'));
check('it uses no inline style markup, eval or innerHTML, which strict sites refuse', !/innerHTML|eval\(|setAttribute\('style'/.test(code));
check('it contains only plain ASCII', /^[\x20-\x7e]*$/.test(code));

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
