// The phone's screen as video: what Android's screen recorder writes is H.264 in "Annex B" form, a run of NAL units each after a
// 00 00 01 (or 00 00 00 01) start code. `AnnexBReader` takes the bytes as they arrive, in any size of piece, and cuts them into
// pictures that the browser's video decoder (WebCodecs) can take one at a time. Pure: no browser calls, so the offline checks
// run it (scripts/check-phone.mts). Erasable TypeScript only.
//
// How a picture is found: a picture is every NAL unit from the one that starts it up to the one before the next picture starts.
// A picture starts at an access-unit delimiter, or at a slice that begins at the top of the screen (its first_mb_in_slice is 0,
// which is the first bit of the slice's data being 1), or at a parameter set that follows a finished picture. The recorder sends
// one slice per picture, so this is a picture a piece.

export interface Picture {
  /** The picture as the decoder wants it: each NAL unit after a 00 00 00 01 start code. */
  data: Uint8Array;
  /** A picture the decoder can start from (it holds an IDR slice). */
  key: boolean;
  /** The sequence parameter set in this picture (a NAL unit with its header byte), or null. */
  sps: Uint8Array | null;
}

const START = [0, 0, 0, 1];

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
};

/** Where each 00 00 01 starts in the bytes. */
function startCodes(bytes: Uint8Array): number[] {
  const at: number[] = [];
  for (let i = 0; i + 2 < bytes.length; i++) {
    if (bytes[i + 2] > 1) {
      i += 2; // no start code can begin in the next two bytes
    } else if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) {
      at.push(i);
      i += 2;
    }
  }
  return at;
}

/** A NAL unit's bytes without the zero bytes that belong to the next start code. */
const trimZeros = (nal: Uint8Array): Uint8Array => {
  let end = nal.length;
  while (end > 0 && nal[end - 1] === 0) end--;
  return nal.subarray(0, end);
};

/** The codec name the decoder needs, from a sequence parameter set: avc1. then profile, constraint flags and level in hex. */
export function codecOf(sps: Uint8Array): string {
  const hex2 = (n: number): string => n.toString(16).padStart(2, '0');
  return `avc1.${hex2(sps[1] ?? 0)}${hex2(sps[2] ?? 0)}${hex2(sps[3] ?? 0)}`;
}

export const sameBytes = (a: Uint8Array | null, b: Uint8Array | null): boolean => {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

export class AnnexBReader {
  private buf: Uint8Array = new Uint8Array(0);
  private nals: Uint8Array[] = [];
  private vcl = false;
  private key = false;
  private sps: Uint8Array | null = null;

  /** Takes the next bytes; returns the pictures that are now complete (a picture is complete when the next one has started). */
  push(chunk: Uint8Array): Picture[] {
    this.buf = this.buf.length ? concat(this.buf, chunk) : chunk.slice();
    const out: Picture[] = [];
    const at = startCodes(this.buf);
    if (!at.length) {
      if (this.buf.length > 2) this.buf = this.buf.slice(this.buf.length - 2); // nothing yet: keep a start code that may be split
      return out;
    }
    // every NAL unit that is followed by another start code is whole; the last one may still be arriving
    for (let k = 0; k + 1 < at.length; k++) this.take(trimZeros(this.buf.subarray(at[k] + 3, at[k + 1])), out);
    this.buf = this.buf.slice(at[at.length - 1]);
    // the NAL unit still arriving already says whether it starts a new picture (its first bytes are here): the picture before it is
    // finished now, not a whole picture later
    const tail = this.buf;
    if (this.vcl && tail.length >= 4) {
      const type = tail[3] & 0x1f;
      if (type === 6 || type === 7 || type === 8 || type === 9 || ((type === 1 || type === 5) && tail.length >= 5 && (tail[4] & 0x80) !== 0)) this.finish(out);
    }
    return out;
  }

  /** Nothing more is coming for now (the screen is still): the NAL unit that was waiting is whole, and so is the picture. */
  flush(): Picture[] {
    const out: Picture[] = [];
    const at = startCodes(this.buf);
    if (at.length) this.take(trimZeros(this.buf.subarray(at[at.length - 1] + 3)), out);
    this.buf = new Uint8Array(0);
    this.finish(out);
    return out;
  }

  private take(nal: Uint8Array, out: Picture[]): void {
    if (nal.length < 1) return;
    const type = nal[0] & 0x1f;
    if (type === 1 || type === 5) {
      const topOfPicture = nal.length > 1 && (nal[1] & 0x80) !== 0;
      if (this.vcl && topOfPicture) this.finish(out);
      this.vcl = true;
      if (type === 5) this.key = true;
    } else if (type === 6 || type === 7 || type === 8 || type === 9) {
      if (this.vcl) this.finish(out);
      if (type === 7) this.sps = nal.slice();
    } else {
      return; // not needed to show a picture
    }
    this.nals.push(nal);
  }

  private finish(out: Picture[]): void {
    if (this.vcl) {
      let size = 0;
      for (const n of this.nals) size += START.length + n.length;
      const data = new Uint8Array(size);
      let pos = 0;
      for (const n of this.nals) {
        data.set(START, pos);
        data.set(n, pos + START.length);
        pos += START.length + n.length;
      }
      out.push({ data, key: this.key, sps: this.sps });
    }
    this.nals = [];
    this.vcl = false;
    this.key = false;
    this.sps = null;
  }
}
