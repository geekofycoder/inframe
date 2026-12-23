// The phone remote's messages, in one place: what the phone page sends to the tab, and what the tab sends back. Plain JSON text
// (the slide's picture goes as one binary message after a `pic` header). Pure, so the offline checks can run it
// (scripts/check-remote.mts). Everything that comes from the phone is untrusted: any app on the phone can reach the port, so
// `parseFromPhone` checks the shape of every message and clamps every number before the tab acts on it.

import type { Rect } from '../sheet/types.ts';

/** Longest message the phone may send (they are all tiny). */
export const MAX_FROM_PHONE = 512;

export type FromPhone =
  | { t: 'hello' }
  | { t: 'next' }
  | { t: 'prev' }
  | { t: 'home' }
  /** A pinch: `f` times bigger (or smaller) around the point (u, v) of what the phone shows (0 to 1 across and down). */
  | { t: 'zoom'; f: number; u: number; v: number }
  /** Two fingers dragged: the picture moves with them, by this share of what the phone shows. */
  | { t: 'pan'; du: number; dv: number }
  /** A finger held to point: where (0 to 1 across and down what the phone shows), and whether it is still down. */
  | { t: 'laser'; u: number; v: number; down: boolean };

/** What the phone shows: the slide's part that is in the video. `crop` is in slide pixels. */
export interface RemoteView {
  /** Changes when the picture the phone needs changes (another file or slide). The crop moving does not change it. */
  key: string;
  index: number;
  count: number;
  name: string;
  /** The slide's size in pixels. */
  w: number;
  h: number;
  crop: Rect;
  /** Pinch and two-finger drag work (whole slides, not a saved part). */
  canZoom: boolean;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

/** Reads one message from the phone. Returns null for anything that is not exactly one of the messages above. */
export function parseFromPhone(text: unknown): FromPhone | null {
  if (typeof text !== 'string' || text.length > MAX_FROM_PHONE) return null;
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null || Array.isArray(m)) return null;
  const o = m as Record<string, unknown>;
  switch (o.t) {
    case 'hello':
    case 'next':
    case 'prev':
    case 'home':
      return { t: o.t };
    case 'zoom':
      if (!finite(o.f) || !finite(o.u) || !finite(o.v)) return null;
      return { t: 'zoom', f: clamp(o.f, 0.25, 4), u: clamp(o.u, 0, 1), v: clamp(o.v, 0, 1) };
    case 'pan':
      if (!finite(o.du) || !finite(o.dv)) return null;
      return { t: 'pan', du: clamp(o.du, -1, 1), dv: clamp(o.dv, -1, 1) };
    case 'laser':
      if (!finite(o.u) || !finite(o.v) || typeof o.down !== 'boolean') return null;
      return { t: 'laser', u: clamp(o.u, 0, 1), v: clamp(o.v, 0, 1), down: o.down };
    default:
      return null;
  }
}

/** The text for a `view` message. */
export function viewMessage(v: RemoteView): string {
  return JSON.stringify({ t: 'view', key: v.key, i: v.index, n: v.count, name: v.name, w: v.w, h: v.h, crop: v.crop, zoom: v.canZoom });
}

/** Says a picture follows (as the next binary message). */
export function picMessage(key: string): string {
  return JSON.stringify({ t: 'pic', key });
}

/** Nothing to control: the phone shows this sentence. */
export function noneMessage(say: string): string {
  return JSON.stringify({ t: 'none', say });
}
