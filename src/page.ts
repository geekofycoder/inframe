// The site's one page: what the tool does, the bookmark to drag, and how to use it in Google Meet. The tool itself runs inside
// Meet (meet.js, loaded by the bookmark), not here.
import { BRAND } from './brand.ts';
import { renderInstructions } from './instructions-page.ts';

const root = document.getElementById('app');
if (!root) throw new Error('The page has no #app element.');
document.title = BRAND.name;
renderInstructions(root);
