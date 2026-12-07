// Opening an Office file (.pptx or .xlsx: a zip of XML parts), and the parts' relationships. Shared by the Excel reader
// (read.ts) and the PowerPoint reader (pptx.ts). Erasable TypeScript only.

import { unzipSync } from 'fflate';
import { attr, children, parseXml } from './xml.ts';
import type { XNode } from './xml.ts';

/** A file that cannot be shown, with a sentence a person can act on. */
export class OfficeError extends Error {}

/** Parts that are never drawn and can be very large: video, audio, embedded fonts and workbooks, printer settings. */
const SKIP = /\.(mp4|m4v|mov|wmv|avi|mpg|mpeg|webm|mkv|mp3|m4a|wav|wma|aac|ogg|fntdata|odttf|bin)$/i;

/** Unzips the parts this app reads. Throws OfficeError for files that are not .pptx or .xlsx. */
export function unzipOffice(bytes: Uint8Array): Record<string, Uint8Array> {
  if (bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new OfficeError('This is an older .ppt or .xls file, or a password-protected one. Open it in PowerPoint or Excel and save it as .pptx or .xlsx, without a password.');
  }
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new OfficeError('This is not a .pptx or .xlsx file.');
  try {
    return unzipSync(bytes, {
      filter: (f) => f.originalSize < 120_000_000 && !SKIP.test(f.name) && /^(\[Content_Types\]\.xml|xl\/|ppt\/)/.test(f.name),
    });
  } catch {
    throw new OfficeError('The file could not be opened. It may be damaged, or not a .pptx or .xlsx file.');
  }
}

/** The unzipped parts, read as XML on demand. */
export class Package {
  readonly files: Record<string, Uint8Array>;
  private decoder = new TextDecoder('utf-8');
  private cache = new Map<string, XNode | undefined>();

  constructor(files: Record<string, Uint8Array>) {
    this.files = files;
  }

  xml(path: string): XNode | undefined {
    if (this.cache.has(path)) return this.cache.get(path);
    const b = this.files[path];
    let x: XNode | undefined;
    if (b) {
      try {
        x = parseXml(this.decoder.decode(b));
      } catch {
        x = undefined;
      }
    }
    this.cache.set(path, x);
    return x;
  }

  /** The relationships of a part: id to the part it points at (resolved against the part's folder) and its type's last word. */
  rels(partPath: string): Map<string, { target: string; type: string }> {
    const slash = partPath.lastIndexOf('/');
    const dir = partPath.slice(0, slash);
    const file = partPath.slice(slash + 1);
    const out = new Map<string, { target: string; type: string }>();
    for (const r of children(this.xml(`${dir}/_rels/${file}.rels`), 'Relationship')) {
      if (attr(r, 'TargetMode') === 'External') continue;
      out.set(attr(r, 'Id') ?? '', { target: resolvePath(dir, attr(r, 'Target') ?? ''), type: (attr(r, 'Type') ?? '').split('/').pop() ?? '' });
    }
    return out;
  }
}

export function resolvePath(dir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = dir.split('/').filter(Boolean);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg) parts.push(seg);
  }
  return parts.join('/');
}

export function imageType(path: string): string | null {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' } as Record<string, string>)[ext] ?? null;
}
