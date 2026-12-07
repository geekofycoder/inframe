// Opens a dropped file as slides: a PowerPoint presentation (.pptx) or an Excel workbook (.xlsx), told apart by what is inside
// the zip. Erasable TypeScript only.

import { readPresentationFiles } from './pptx.ts';
import { readWorkbookFiles } from './read.ts';
import type { Deck } from './types.ts';
import { OfficeError, unzipOffice } from './zip.ts';

export { OfficeError };

export function readOfficeFile(bytes: Uint8Array): Deck & { kind: 'pptx' | 'xlsx' } {
  const files = unzipOffice(bytes);
  if (files['ppt/presentation.xml']) return { kind: 'pptx', ...readPresentationFiles(files) };
  if (files['xl/workbook.xml']) return { kind: 'xlsx', ...readWorkbookFiles(files) };
  throw new OfficeError('This file has no slides or sheets in it. Open a PowerPoint (.pptx) or Excel (.xlsx) file.');
}
