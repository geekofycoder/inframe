// An Android phone's screen as a live picture, for the Screen tab. The phone is reached over the USB cable (phone-usb.ts, loaded only
// when someone asks for a phone) and starts its own screen recorder, which writes H.264 video. This file takes that video,
// decodes it with the browser's video decoder (WebCodecs) and draws every picture onto a canvas. The canvas is turned into a
// MediaStream, which the Screen tab treats exactly like a shared window: zoom, shape, presentation mode, Show and Hide all work the
// same, and nothing is in the video until the person presses Show.
//
// The recorder stops by itself after three minutes and sends nothing while the screen does not change, so the loop opens it again
// when it ends, and a still screen simply keeps its last picture.

import { BRAND } from '../brand.ts';
import { AnnexBReader, codecOf, sameBytes } from './phone-h264.ts';
import type { Picture } from './phone-h264.ts';
import { resyncReason, RESYNC_GAP_MS, shouldDraw } from './phone-pace.ts';
import { phoneWords, stoppedMessage } from './phone-recorder.ts';

/** What the USB side gives (phone-usb.ts). */
export interface PhoneLink {
  /** What the phone calls itself, for the panel. */
  name: string;
  /** The phone and its Android version, for the message when the recorder will not start. */
  info?: string;
  /**
   * Starts the phone's screen recorder and returns what it writes (H.264). Called again when the recorder stops. `attempt` is 0 at
   * first and goes up each time the recorder stopped at once with the one before, so a phone that cannot take the first size is tried smaller.
   */
  open(attempt: number): Promise<ReadableStream<Uint8Array>>;
  /** Settles when the phone goes away (the cable is pulled). */
  disconnected: Promise<void>;
  /** Lets go of the phone: stops the recorder and closes the USB link. */
  close(): Promise<void>;
}

/** What the Screen tab holds on to (see ScreenShare.startWith). */
export interface PhoneHandle {
  stream: MediaStream;
  name: string;
  /** Lets go of the phone. */
  stop(): void;
  /** How many pictures have been drawn so far (for the checks and for a bug report). */
  frames(): number;
  /** Calls back, once, when the phone's picture ends by itself (unplugged, or the recorder keeps failing), with the reason in plain words. */
  whenEnded(cb: (reason: string) => void): void;
}

/** An error with a short code, so the panel can say what to do. Errors from the USB side carry the same two fields. */
export class PhoneError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PhoneError';
    this.code = code;
  }
}

/** How long to wait for the first picture before saying the phone sent none. */
const FIRST_PICTURE_MS = 12_000;
/** A recorder that stops sooner than this after it started has failed (it stops by itself only after three minutes). */
const QUICK_MS = 3000;
/** Tries (each smaller than the one before) before giving up on a recorder that stops at once. */
const MAX_QUICK = 4;
/** A pause before trying again, so the phone can let go of its video encoder. */
const RETRY_PAUSE_MS = 500;
/** How much of the start of what the recorder sent is kept, to read its own words if it will not start. */
const HEAD_BYTES = 400;

export class PhoneVideo {
  readonly stream: MediaStream;
  frames = 0;
  private link: PhoneLink;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private decoder: VideoDecoder | null = null;
  private reader = new AnnexBReader();
  private head: Uint8Array = new Uint8Array(0);
  private sps: Uint8Array | null = null;
  private needKey = true;
  /** When pictures started being skipped to wait for a key picture (null: none is being skipped). */
  private waitingSince: number | null = null;
  /** The reader of the recorder's stream, so a fresh start can end the stream. */
  private current: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private resyncing = false;
  private lastResync = -Infinity;
  private lastDraw = 0;
  private stopped = false;
  private firstOk: (() => void) | null = null;
  private firstFail: ((e: Error) => void) | null = null;
  private ended: ((reason: string) => void)[] = [];
  /** Why the picture ended by itself (set when it did), so a listener that arrives late still hears it. */
  private endReason: string | null = null;

  constructor(link: PhoneLink) {
    this.link = link;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 16;
    this.canvas.height = 16;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new PhoneError('failed', 'This browser could not make a picture to draw the phone on.');
    this.ctx = ctx;
    this.stream = this.canvas.captureStream(30);
  }

  /** Starts reading the phone. Resolves when the first picture has been drawn; rejects (and lets go of the phone) if none comes. */
  async start(): Promise<void> {
    if (typeof VideoDecoder === 'undefined') {
      await this.stop();
      throw new PhoneError('failed', 'This browser cannot play the phone’s video here. Use a current Chrome or Edge.');
    }
    const first = new Promise<void>((resolve, reject) => {
      this.firstOk = resolve;
      this.firstFail = reject;
    });
    const timer = window.setTimeout(() => this.fail(new PhoneError('no-picture', 'The phone is connected but sent no picture. Unlock it, touch its screen, and try again.')), FIRST_PICTURE_MS);
    void this.link.disconnected.then(() => this.fail(new PhoneError('unplugged', 'The phone was unplugged.')));
    void this.run();
    try {
      await first;
    } catch (error) {
      await this.stop();
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  handle(): PhoneHandle {
    return {
      stream: this.stream,
      name: this.link.name,
      stop: () => void this.stop(),
      frames: () => this.frames,
      whenEnded: (cb) => {
        if (this.endReason !== null) cb(this.endReason);
        else this.ended.push(cb);
      },
    };
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.firstOk = null;
    try {
      this.decoder?.close();
    } catch {
      // already closed
    }
    this.decoder = null;
    for (const t of this.stream.getTracks()) t.stop();
    try {
      await this.link.close();
    } catch {
      // the phone is already gone
    }
  }

  /** Ends the phone's picture because something went wrong. Before the first picture it fails the start; after it, the Screen tab is told. */
  private fail(error: Error): void {
    if (this.stopped) return;
    if (this.firstFail) {
      const f = this.firstFail;
      this.firstFail = null;
      this.firstOk = null;
      f(error);
      return;
    }
    this.endReason = error.message;
    void this.stop();
    for (const cb of this.ended.splice(0)) cb(error.message);
  }

  private async run(): Promise<void> {
    let quick = 0;
    let attempt = 0;
    while (!this.stopped) {
      const began = performance.now();
      let stream: ReadableStream<Uint8Array>;
      try {
        stream = await this.link.open(attempt);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      this.reader = new AnnexBReader();
      this.head = new Uint8Array(0);
      await this.pump(stream);
      if (this.stopped) return;
      if (this.resyncing) {
        // ended on purpose to get a fresh key picture: open it again at once, with the same settings, and do not count it as a failure
        this.resyncing = false;
        this.needKey = true;
        this.waitingSince = null;
        continue;
      }
      // the recorder ended: open it again (it stops by itself after three minutes). If it ends at once, try smaller; if that keeps
      // happening, give up and say what the phone said.
      if (performance.now() - began < QUICK_MS) {
        const words = phoneWords(this.head);
        console.warn(`[${BRAND.name}] The phone's screen recorder stopped at once (try ${attempt + 1} of ${MAX_QUICK}).`, { phone: this.link.info ?? this.link.name, said: words });
        if (++quick >= MAX_QUICK) {
          this.fail(new PhoneError('failed', stoppedMessage(words, this.link.info ?? this.link.name)));
          return;
        }
        attempt++;
        await new Promise<void>((resolve) => window.setTimeout(resolve, RETRY_PAUSE_MS));
      } else {
        quick = 0; // it ran: keep the settings that worked
      }
    }
  }

  private async pump(stream: ReadableStream<Uint8Array>): Promise<void> {
    const rd = stream.getReader();
    this.current = rd;
    let idle = 0;
    const tail = (): void => {
      for (const pic of this.reader.flush()) this.decode(pic);
    };
    try {
      for (;;) {
        const { done, value } = await rd.read();
        if (done || this.stopped) break;
        window.clearTimeout(idle);
        if (this.head.length < HEAD_BYTES) {
          // keep the start of what it sent: if it is the phone's own error and not video, it is what to show
          const piece = value.subarray(0, HEAD_BYTES - this.head.length);
          const next = new Uint8Array(this.head.length + piece.length);
          next.set(this.head);
          next.set(piece, this.head.length);
          this.head = next;
        }
        for (const pic of this.reader.push(value)) this.decode(pic);
        // the recorder sends nothing while the screen is still: the last picture is whole, so show it now instead of waiting for the next
        idle = window.setTimeout(tail, 40);
      }
    } catch {
      // the stream ended with an error: the loop opens it again, or gives up
    } finally {
      window.clearTimeout(idle);
      this.current = null;
      try {
        rd.releaseLock();
      } catch {
        // already released
      }
    }
    if (!this.stopped) tail();
  }

  private decode(pic: Picture): void {
    if (this.stopped) return;
    if (pic.sps && !sameBytes(pic.sps, this.sps)) {
      this.sps = pic.sps; // the first picture, or the phone turned round: the decoder starts again from this key picture
      this.configure(codecOf(pic.sps));
      this.needKey = true;
    }
    const decoder = this.decoder;
    const usable = !!decoder && decoder.state === 'configured' && (!this.needKey || pic.key);
    const now = performance.now();
    // A picture that cannot be used (no decoder yet, or the decoder is waiting for a key picture) is skipped. Note since when, and do not
    // wait for long: the phone's next key picture may be 10 seconds away. This runs even without a decoder, so a restart that was held
    // back for a moment is tried again as soon as it is allowed.
    if (!usable) this.waitingSince ??= now;
    const reason = resyncReason({ queued: decoder?.decodeQueueSize ?? 0, waitingForKeySince: this.waitingSince, now, lastResync: this.lastResync });
    if (reason) this.resync(reason);
    if (!usable || this.decoder !== decoder) return; // (a restart has just closed this decoder)
    this.needKey = false;
    this.waitingSince = null;
    // Every picture is given to the decoder, however many are waiting: it takes a burst after a stall in its stride, and throwing pictures
    // away would freeze the card until the next key picture, which the phone sends only every 10 seconds.
    try {
      decoder.decode(new EncodedVideoChunk({ type: pic.key ? 'key' : 'delta', timestamp: Math.round(performance.now() * 1000), data: pic.data }));
    } catch {
      this.needKey = true;
      this.resync('a picture could not be decoded');
    }
  }

  /** Starts the phone's recorder again: a new recorder begins with a key picture at once, instead of one that may be 10 seconds away. */
  private resync(reason: string): void {
    const now = performance.now();
    if (this.stopped || this.resyncing || !this.current || now - this.lastResync < RESYNC_GAP_MS) return;
    this.lastResync = now;
    this.resyncing = true;
    // Let go of the decoder and the pictures waiting in it: the new recorder starts with a key picture, which sets up a fresh, empty decoder.
    // Kept, the decoder would hold that picture behind the old backlog, and on a computer that cannot keep up the lag would grow.
    const old = this.decoder;
    this.decoder = null;
    this.sps = null;
    this.needKey = true;
    this.waitingSince = null;
    try {
      old?.close();
    } catch {
      // already closed
    }
    console.warn(`[${BRAND.name}] The phone's picture lost its place (${reason}): starting its screen recorder again to get a fresh picture.`);
    void this.current.cancel().catch(() => {});
  }

  private configure(codec: string): void {
    try {
      this.decoder?.close();
    } catch {
      // already closed
    }
    try {
      const decoder = new VideoDecoder({
        output: (frame) => this.draw(frame),
        error: () => {
          // a picture it could not read: start again at a key picture, and ask for one now (the next may be 10 seconds away)
          if (this.decoder === decoder) {
            this.decoder = null;
            this.sps = null;
            this.needKey = true;
            this.resync('the decoder could not read a picture');
          }
        },
      });
      decoder.configure({ codec, optimizeForLatency: true });
      this.decoder = decoder;
    } catch {
      this.decoder = null;
      this.fail(new PhoneError('failed', 'This browser cannot play the phone’s video here. Use a current Chrome or Edge.'));
    }
  }

  private draw(frame: VideoFrame): void {
    try {
      if (this.stopped) return;
      // after a stall many pictures come out together: draw only some of them (the last one, with none behind it, always is)
      const now = performance.now();
      if (!shouldDraw(this.decoder?.decodeQueueSize ?? 0, now - this.lastDraw)) return;
      this.lastDraw = now;
      const w = frame.displayWidth;
      const h = frame.displayHeight;
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w; // a new size (the phone turned round) clears the picture, and the next one fills it
        this.canvas.height = h;
      }
      this.ctx.drawImage(frame, 0, 0, w, h);
      this.frames++;
      const ok = this.firstOk;
      this.firstOk = null;
      this.firstFail = null;
      ok?.();
    } finally {
      frame.close();
    }
  }
}
