// The phone remote, tab side. While it is on, the phone shows the slide that is going into the video and its fingers drive it: a flick
// changes the slide, a pinch or two-finger drag zooms and moves it, a finger pressed and held is the laser dot. The phone page is
// served over the USB cable (phone-usb.ts, remote-server.ts, remote-page.ts); this file is what the tab does with it:
//   - turns the page's messages (remote-protocol.ts) into the same calls the panel's buttons make (`RemoteTarget`),
//   - sends the phone what to show: the slide's name and number and the part in the video whenever they change, and the slide's
//     picture (as a JPEG) once for each slide.
// It holds no timers: main.ts calls `sync()` whenever the deck changes and on the panel's own timer. Nothing here uses the page's DOM,
// so the offline checks run it with fakes (scripts/check-remote.mts).

import { noneMessage, parseFromPhone, picMessage, viewMessage } from './remote-protocol.ts';
import type { RemoteView } from './remote-protocol.ts';

/** What the USB side gives (phone-usb.ts), or a stand-in in the browser suite. */
export interface RemoteLink {
  /** What the phone calls itself, for the panel. */
  name: string;
  /** Starts hearing the phone page: its messages (text), and whether a page is connected. */
  listen(handlers: { message(text: string): void; page(connected: boolean): void }): void;
  send(text: string): void;
  sendPicture(bytes: Uint8Array): void;
  /** Settles when the phone goes away (the cable is pulled). */
  disconnected: Promise<void>;
  /** Lets go of the phone: turns the page off and closes the USB link. */
  close(): Promise<void>;
}

/** What the remote drives (main.ts wires these to the deck and the laser). */
export interface RemoteTarget {
  view(): RemoteView | null;
  bitmap(index: number): Promise<ImageBitmap | null>;
  next(): void;
  prev(): void;
  home(): void;
  zoomBy(factor: number, at: { x: number; y: number }): void;
  panBy(dx: number, dy: number): void;
  /** The finger: at this place of what the phone shows (0 to 1 across and down), pressed or lifted. */
  point(u: number, v: number, down: boolean): void;
}

export type RemoteState = 'off' | 'connecting' | 'on' | 'error';

export interface RemoteInfo {
  state: RemoteState;
  /** While connecting: what to do or wait for. When it failed: why. Empty otherwise. */
  say: string;
  /** The phone's name while it is on. */
  name: string;
  /** A phone page is open and connected. */
  page: boolean;
}

export interface RemoteDeps {
  target: RemoteTarget;
  /** Something the panel shows changed. */
  changed(): void;
  /** Makes the picture the phone gets (a JPEG). Replaceable for the offline checks. */
  encode?(bitmap: ImageBitmap): Promise<Uint8Array | null>;
}

/** The widest picture sent to the phone (pixels): the phone's own screen is about this wide, and a zoomed part still reads. */
export const PHONE_PICTURE_WIDTH = 1600;

export async function encodeJpeg(bitmap: ImageBitmap): Promise<Uint8Array | null> {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#ffffff'; // a JPEG has no see-through: a slide that has some would go black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
  return new Uint8Array(await blob.arrayBuffer());
}

const NOTHING = 'Nothing to control yet. Open a slide file in InFrame and press Show in my video.';

export class PhoneRemote {
  private target: RemoteTarget;
  private changed: () => void;
  private encode: (bitmap: ImageBitmap) => Promise<Uint8Array | null>;
  private state: RemoteState = 'off';
  private say = '';
  private name = '';
  private page = false;
  private link: RemoteLink | null = null;
  /** Counts starts and stops, so an answer that arrives after Disconnect is let go. */
  private gen = 0;
  private picGen = 0;
  private lastView = '';
  private lastKey = '';
  private lastNone = '';

  constructor(deps: RemoteDeps) {
    this.target = deps.target;
    this.changed = deps.changed;
    this.encode = deps.encode ?? encodeJpeg;
  }

  info(): RemoteInfo {
    return { state: this.state, say: this.say, name: this.name, page: this.page };
  }

  /** The phone is being connected or is in use (so nothing else may take it). */
  active(): boolean {
    return this.state === 'connecting' || this.state === 'on';
  }

  /**
   * Connects the phone. `open` must be called right away (it asks Chrome's USB box, which needs the click that started this), so
   * nothing before it waits.
   */
  async start(open: (say: (text: string) => void) => Promise<RemoteLink>): Promise<void> {
    if (this.active()) return;
    const gen = ++this.gen;
    this.state = 'connecting';
    this.say = '';
    this.name = '';
    this.page = false;
    this.changed();
    let link: RemoteLink;
    try {
      link = await open((text) => {
        if (gen !== this.gen) return;
        this.say = text;
        this.changed();
      });
    } catch (error) {
      if (gen !== this.gen) return;
      this.fail((error as Error)?.message || 'The phone could not be reached.');
      return;
    }
    if (gen !== this.gen) {
      void link.close().catch(() => {}); // Disconnect was pressed while it was connecting
      return;
    }
    this.link = link;
    this.state = 'on';
    this.say = '';
    this.name = link.name;
    this.resetSent();
    link.listen({ message: (text) => this.onMessage(gen, text), page: (connected) => this.onPage(gen, connected) });
    void link.disconnected.then(() => {
      if (gen !== this.gen || this.link !== link) return;
      this.release();
      this.fail('The phone was unplugged. Plug it in and press Phone remote again.');
    });
    this.changed();
  }

  /** Turns the remote off and lets the phone go. */
  stop(): void {
    this.gen++;
    this.release();
    this.state = 'off';
    this.say = '';
    this.changed();
  }

  /** Sends the phone what it should show now, if that changed. Cheap enough to call often. */
  sync(): void {
    const link = this.link;
    if (!link || !this.page) return;
    const view = this.target.view();
    if (!view) {
      if (this.lastNone !== NOTHING) {
        this.lastNone = NOTHING;
        this.lastView = '';
        this.lastKey = '';
        link.send(noneMessage(NOTHING));
      }
      return;
    }
    this.lastNone = '';
    const text = viewMessage(view);
    if (text === this.lastView) return;
    this.lastView = text;
    link.send(text);
    if (view.key !== this.lastKey) {
      this.lastKey = view.key;
      void this.sendPicture(view);
    }
  }

  private async sendPicture(view: RemoteView): Promise<void> {
    const gen = this.gen;
    const mine = ++this.picGen;
    const stale = (): boolean => gen !== this.gen || mine !== this.picGen || !this.link;
    let bytes: Uint8Array | null = null;
    try {
      const bitmap = await this.target.bitmap(view.index);
      if (stale()) return;
      bytes = bitmap ? await this.encode(bitmap) : null;
    } catch {
      bytes = null; // a picture that was let go while it was being read
    }
    if (stale()) return;
    if (!bytes) {
      this.lastKey = ''; // try again at the next sync
      this.lastView = '';
      return;
    }
    this.link?.send(picMessage(view.key));
    this.link?.sendPicture(bytes);
  }

  private onPage(gen: number, connected: boolean): void {
    if (gen !== this.gen) return;
    this.page = connected;
    if (connected) {
      this.resetSent();
      this.sync();
    } else {
      this.target.point(0, 0, false); // the page went away with a finger down: the dot goes
    }
    this.changed();
  }

  private onMessage(gen: number, text: string): void {
    if (gen !== this.gen) return;
    const m = parseFromPhone(text);
    if (!m) return;
    const view = this.target.view();
    switch (m.t) {
      case 'hello':
        break; // the page announces itself: it was already sent everything when its socket opened (onPage), so there is nothing more to send
      case 'next':
        if (view) this.target.next();
        break;
      case 'prev':
        if (view) this.target.prev();
        break;
      case 'home':
        if (view?.canZoom) this.target.home(); // in Specific mode the part shown is the snapshot: "the whole slide" would leave the panel saying snapshot N
        break;
      case 'zoom':
        if (view?.canZoom) this.target.zoomBy(m.f, { x: view.crop.x + m.u * view.crop.w, y: view.crop.y + m.v * view.crop.h });
        break;
      case 'pan':
        if (view?.canZoom) this.target.panBy(-m.du * view.crop.w, -m.dv * view.crop.h); // the picture goes with the fingers
        break;
      case 'laser':
        this.target.point(m.u, m.v, m.down && !!view); // with no slide as the card the phone says "nothing to control": a held finger must not put a dot on a picture, a window or the terminal. A lift always goes through.
        break;
    }
    this.sync();
  }

  private resetSent(): void {
    this.lastView = '';
    this.lastKey = '';
    this.lastNone = '';
  }

  private fail(why: string): void {
    this.state = 'error';
    this.say = why;
    this.name = '';
    this.page = false;
    this.changed();
  }

  /** Lets go of the phone link and the finger. */
  private release(): void {
    const link = this.link;
    this.link = null;
    this.page = false;
    this.name = '';
    this.picGen++;
    this.resetSent();
    this.target.point(0, 0, false);
    if (link) void link.close().catch(() => {});
  }
}
