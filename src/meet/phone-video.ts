// An Android phone's screen as a live picture, for the Screen tab. The phone is reached over the USB cable (phone-usb.ts, loaded only
// when someone asks for a phone) and starts its own screen recorder, which writes H.264 video. This file takes that video,
// decodes it with the browser's video decoder (WebCodecs) and draws every picture onto a canvas. The canvas is turned into a
// MediaStream, which the Screen tab treats exactly like a shared window: zoom, shape, presentation mode, Show and Hide all work the
// same, and nothing is in the video until the person presses Show.
//
// The recorder stops by itself after three minutes and sends nothing while the screen does not change, so the loop opens it again
// when it ends, and a still screen simply keeps its last picture.

import { AnnexBReader, codecOf, sameBytes } from './phone-h264.ts';
import type { Picture } from './phone-h264.ts';

/** What the USB side gives (phone-usb.ts). */
export interface PhoneLink {
  /** What the phone calls itself, for the panel. */
  name: string;
  /** Starts the phone's screen recorder and returns the H.264 video it writes. Called again when the recorder stops. */
  open(): Promise<ReadableStream<Uint8Array>>;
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
/** Pictures waiting to be decoded beyond this are dropped until the next key picture: the video falls behind, so catch up. */
const MAX_QUEUE = 8;

export class PhoneVideo {
  readonly stream: MediaStream;
  frames = 0;
  private link: PhoneLink;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private decoder: VideoDecoder | null = null;
  private reader = new AnnexBReader();
  private sps: Uint8Array | null = null;
  private needKey = true;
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
    while (!this.stopped) {
      const began = performance.now();
      let stream: ReadableStream<Uint8Array>;
      try {
        stream = await this.link.open();
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      this.reader = new AnnexBReader();
      await this.pump(stream);
      if (this.stopped) return;
      // the recorder ended (it stops after three minutes): open it again. If it ends at once every time, say so.
      if (performance.now() - began < 3000) {
        if (++quick >= 3) {
          this.fail(new PhoneError('failed', 'The phone keeps stopping its screen recorder. Unlock the phone, check that no other app is recording its screen, and try again.'));
          return;
        }
      } else {
        quick = 0;
      }
    }
  }

  private async pump(stream: ReadableStream<Uint8Array>): Promise<void> {
    const rd = stream.getReader();
    let idle = 0;
    const tail = (): void => {
      for (const pic of this.reader.flush()) this.decode(pic);
    };
    try {
      for (;;) {
        const { done, value } = await rd.read();
        if (done || this.stopped) break;
        window.clearTimeout(idle);
        for (const pic of this.reader.push(value)) this.decode(pic);
        // the recorder sends nothing while the screen is still: the last picture is whole, so show it now instead of waiting for the next
        idle = window.setTimeout(tail, 40);
      }
    } catch {
      // the stream ended with an error: the loop opens it again, or gives up
    } finally {
      window.clearTimeout(idle);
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
    if (!decoder || decoder.state !== 'configured') return;
    if (this.needKey && !pic.key) return;
    if (decoder.decodeQueueSize > MAX_QUEUE) {
      this.needKey = true;
      return;
    }
    this.needKey = false;
    try {
      decoder.decode(new EncodedVideoChunk({ type: pic.key ? 'key' : 'delta', timestamp: Math.round(performance.now() * 1000), data: pic.data }));
    } catch {
      this.needKey = true;
    }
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
          // a picture it could not read: start again at the next key picture
          if (this.decoder === decoder) {
            this.decoder = null;
            this.sps = null;
            this.needKey = true;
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
