// Offline checks for pasted text (src/meet/clip.ts): wrapping and tidying. Drawing is checked in the browser suite.
import { cleanText, looksLikePicture, wrapText, TEXT_MAX_CHARS } from '../src/meet/clip.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};
// one character = 10 pixels, so widths are easy to reason about
const measure = (s: string): number => Array.from(s).length * 10;

check('wrap: a short line stays one line', JSON.stringify(wrapText(measure, 'hello world', 200)) === '["hello world"]');
const wrapped = wrapText(measure, 'the quick brown fox jumps over the lazy dog', 100);
check('wrap: words wrap at spaces, no line wider than the limit', wrapped.every((l) => measure(l) <= 100) && wrapped.join(' ') === 'the quick brown fox jumps over the lazy dog', JSON.stringify(wrapped));
check('wrap: line breaks are kept, and an empty line stays empty', JSON.stringify(wrapText(measure, 'one\n\ntwo', 200)) === '["one","","two"]');
check('wrap: an indent is kept (code in Courier New reads right)', wrapText(measure, '    indented', 200)[0] === '    indented');
const long = wrapText(measure, 'supercalifragilistic', 50);
check('wrap: a word longer than a line is broken where it fills the line', long.every((l) => measure(l) <= 50) && long.join('') === 'supercalifragilistic', JSON.stringify(long));
const emoji = wrapText(measure, '👍👍👍👍👍👍', 30);
check('wrap: an emoji is never split in half', emoji.every((l) => Array.from(l).every((c) => c === '👍')) && emoji.join('') === '👍👍👍👍👍👍', JSON.stringify(emoji));
check('tidy: Windows line ends and tabs become plain ones; blank lines at the start and spaces at the end go', cleanText('\n\r\nA\r\n\tB  \n').text === 'A\n    B');
const big = cleanText('x'.repeat(TEXT_MAX_CHARS + 10));
check(`tidy: very long text is cut at ${TEXT_MAX_CHARS} characters, and says so`, big.cut && big.text.length === TEXT_MAX_CHARS);
check('pictures: told by type, or by name when the type is missing', looksLikePicture({ type: 'image/png' }) && looksLikePicture({ type: '', name: 'Shot.JPG' }) && !looksLikePicture({ type: 'application/pdf', name: 'a.pdf' }) && !looksLikePicture({ type: '', name: 'deck.pptx' }));

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
