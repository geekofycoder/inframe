// How the phone's picture keeps up. Pure (no browser calls), so the offline checks run it (scripts/check-phone.mts). Erasable TypeScript only.
//
// The phone's recorder sends a picture for every frame of the phone's screen (90 or 120 a second on many phones) and a key picture, the
// only one the decoder can start from, once every 10 seconds, and it cannot be asked for one early. So the picture must never be thrown
// away to "catch up": that freezes it until the next key picture. A burst after a stall is decoded whole (the decoder takes it) and only
// the drawing is thinned. When something really does go wrong, the recorder is started again, which begins with a key picture at once.

/** More decoded pictures than this waiting means the decoder is about a second behind: it will not catch up, so start again. */
export const HOPELESS_QUEUE = 90;
/** Waiting this long for a key picture (pictures are being skipped until one comes) is too long: start again instead of waiting up to 10 seconds. */
export const KEY_WAIT_MS = 1500;
/** At least this long between two fresh starts of the recorder, so a machine that cannot keep up does not restart it over and over. */
export const RESYNC_GAP_MS = 3000;
/** In a burst, draw at most once in this many milliseconds (about 60 a second). */
export const MIN_DRAW_GAP_MS = 16;

/**
 * Draw a decoded picture now? Always when none is waiting behind it, so the newest picture is always the one on screen; otherwise at most
 * once per `minGapMs`, so the pictures of a burst after a stall are not all drawn.
 */
export function shouldDraw(queued: number, sinceLastDrawMs: number, minGapMs: number = MIN_DRAW_GAP_MS): boolean {
  return queued <= 0 || sinceLastDrawMs >= minGapMs;
}

export interface PaceState {
  /** Pictures given to the decoder and not yet taken by it. */
  queued: number;
  /** When pictures started being skipped to wait for a key picture, or null when none is being skipped. */
  waitingForKeySince: number | null;
  now: number;
  /** When the recorder was last started again (-Infinity if never). */
  lastResync: number;
}

/** Why to start the recorder again, or null to carry on. */
export function resyncReason(s: PaceState): string | null {
  if (s.now - s.lastResync < RESYNC_GAP_MS) return null;
  if (s.queued > HOPELESS_QUEUE) return 'the decoder is about a second behind';
  if (s.waitingForKeySince !== null && s.now - s.waitingForKeySince > KEY_WAIT_MS) return 'no key picture came for a second and a half';
  return null;
}
