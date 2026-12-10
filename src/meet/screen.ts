// Sharing a window into the main card: the person picks a window (or a browser tab) in Chrome's own picker, and its live picture
// goes on the card beside them, in the video that is sent. Nothing is recorded or uploaded; the picture only passes through a
// hidden video element and is drawn onto the frame (deck.ts) while the card shows it.
//
// getDisplayMedia needs a click, so it is started from a button on the panel. The picker is asked to leave out this very tab and
// whole screens: sharing the Meet tab, or a screen with Meet on it, would show the video back to itself, one copy inside the
// last (it can still happen by choosing the browser window that holds Meet; the panel warns). Chrome's own "Stop sharing" bar
// ends the share too, and the card then leaves the video. Whether Meet's page lets an injected script ask for a screen is not
// known until it is tried on a real call: if it does not, the panel says so.

import type { Rect } from '../sheet/types.ts';
import { fitRect, zoomOf } from './shape.ts';

export interface ScreenInfo {
  /** idle: nothing shared; asking: Chrome's picker is open (nothing shared yet); live: a picture is coming in; error: it could not start. */
  state: 'idle' | 'asking' | 'live' | 'error';
  /** Chrome's picker is open to choose a window (while one is already shared, it stays shared and in the video until a new one is chosen). */
  asking: boolean;
  /** Why it could not start, or a note after it was cancelled. */
  error: string;
  /** What is shared, as Chrome names it (a window or tab title). */
  name: string;
  /** The shared picture's size, and the part of it shown in the video (its pixels). */
  width: number;
  height: number;
  crop: Rect | null;
  zoom: number;
  /** The live picture, for the panel's small preview; null when nothing is shared. */
  video: HTMLVideoElement | null;
}

export class ScreenShare {
  state: ScreenInfo['state'] = 'idle';
  asking = false;
  error = '';
  name = '';
  /** Where the zoom is going, and where the easing has got to (the shared picture's pixels). */
  target: Rect = { x: 0, y: 0, w: 1, h: 1 };
  crop: Rect = { x: 0, y: 0, w: 1, h: 1 };
  /** The card's shape (width over height), set by the deck; null: the window's own. */
  shape: number | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private gen = 0;
  private seen = { w: 0, h: 0 };
  private onChange: () => void;
  private onEnded: () => void;

  constructor(onChange: () => void, onEnded: () => void) {
    this.onChange = onChange;
    this.onEnded = onEnded;
  }

  /** Whether a picture is coming in that can be drawn now. */
  ready(): boolean {
    const v = this.video;
    return this.state === 'live' && !!v && v.videoWidth > 0 && v.readyState >= 2;
  }

  get source(): HTMLVideoElement | null {
    return this.video;
  }

  get width(): number {
    return this.video?.videoWidth ?? 0;
  }

  get height(): number {
    return this.video?.videoHeight ?? 0;
  }

  /**
   * Asks Chrome which window to share. Must be called from a click. While a window is already shared this is "share something
   * else": the shared window stays in the video until the new one has a picture, and if the picker is closed it stays shared.
   */
  async start(): Promise<void> {
    if (this.asking) return;
    const media = navigator.mediaDevices as MediaDevices | undefined;
    if (!media?.getDisplayMedia) {
      this.state = 'error';
      this.error = 'This browser cannot share a window here. Use a current Chrome or Edge.';
      this.onChange();
      return;
    }
    const gen = ++this.gen;
    const switching = this.state === 'live';
    this.asking = true;
    if (!switching) this.state = 'asking';
    this.error = '';
    this.onChange();
    let stream: MediaStream;
    try {
      const options = { video: { frameRate: { ideal: 15, max: 30 } }, audio: false, selfBrowserSurface: 'exclude', monitorTypeSurfaces: 'exclude', surfaceSwitching: 'include' } as DisplayMediaStreamOptions;
      stream = await media.getDisplayMedia(options);
    } catch (error) {
      if (gen !== this.gen) return;
      const name = (error as Error)?.name;
      this.asking = false;
      this.state = this.video ? 'live' : 'idle';
      // closing the picker while something is already shared just keeps sharing it: nothing to explain
      this.error = switching && name === 'NotAllowedError' ? '' : name === 'NotAllowedError' ? 'Nothing was shared: the window picker was closed, or this page is not allowed to share a window. Meet’s own Present now still works.' : `Sharing did not start (${(error as Error)?.message ?? 'unknown reason'}).`;
      this.onChange();
      return;
    }
    if (gen !== this.gen) {
      for (const t of stream.getTracks()) t.stop(); // closed or stopped while the picker was open
      return;
    }
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    try {
      await video.play();
    } catch {
      // the first frame will start it
    }
    // the old window stays in the video until the new one has a picture to take its place
    await firstPicture(video);
    if (gen !== this.gen) {
      video.srcObject = null;
      for (const t of stream.getTracks()) t.stop(); // stopped meanwhile
      return;
    }
    this.release(); // a share already running is replaced
    this.video = video;
    this.stream = stream;
    const track = stream.getVideoTracks()[0];
    this.name = track?.label ?? '';
    track?.addEventListener('ended', () => {
      if (this.stream !== stream) return;
      this.stop(); // Chrome's "Stop sharing"
      this.onEnded();
    });
    video.addEventListener('resize', () => this.fit());
    this.fit();
    this.asking = false;
    this.state = 'live';
    this.onChange();
  }

  /** The shared picture has a new size (the first picture, or the window was resized): show all of it again. */
  fit(): void {
    const w = this.width;
    const h = this.height;
    if (!w || (w === this.seen.w && h === this.seen.h)) return;
    this.seen = { w, h };
    this.target = fitRect(this.shape ?? w / h, w, h);
    this.crop = { ...this.target };
  }

  /** Lets go of the share: Chrome's "sharing" bar goes away. */
  stop(): void {
    this.gen++;
    this.release();
    this.asking = false;
    this.state = 'idle';
    this.error = '';
    this.name = '';
    this.onChange();
  }

  private release(): void {
    const stream = this.stream;
    this.stream = null;
    for (const t of stream?.getTracks() ?? []) t.stop();
    if (this.video) {
      this.video.srcObject = null;
      this.video.remove();
    }
    this.video = null;
    this.seen = { w: 0, h: 0 };
    this.target = { x: 0, y: 0, w: 1, h: 1 };
    this.crop = { x: 0, y: 0, w: 1, h: 1 };
  }

  info(): ScreenInfo {
    const w = this.width;
    return {
      state: this.state,
      asking: this.asking,
      error: this.error,
      name: this.name,
      width: w,
      height: this.height,
      crop: w ? { ...this.target } : null,
      zoom: w ? zoomOf(this.target, w, this.height) : 1,
      video: this.video,
    };
  }
}

/** Resolves when the video has a picture to draw (or after a moment, so a slow start never hangs the share). */
function firstPicture(video: HTMLVideoElement): Promise<void> {
  if (video.videoWidth > 0 && video.readyState >= 2) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      window.clearTimeout(timer);
      video.removeEventListener('loadeddata', done);
      video.removeEventListener('resize', done);
      resolve();
    };
    const timer = window.setTimeout(done, 2500);
    video.addEventListener('loadeddata', done);
    video.addEventListener('resize', done);
  });
}
