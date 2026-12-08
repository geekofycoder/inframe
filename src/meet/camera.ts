// Puts this code between the camera and Google Meet. Meet asks the browser for the camera with getUserMedia; this wraps that call
// so Meet is handed a stand-in track instead, whose frames go through `hooks.frame` on their way. Drawing on a frame there
// puts the drawing in the video everyone in the call sees. Adapted from page/camera.js of the Gesture Reactions for Meet
// project, which is by the same author and does the same job for emoji.
//
// It works only for a camera Meet asks for after this runs, so the camera has to be turned off and on once in Meet.

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as any;

export interface Pipeline {
  source: MediaStreamTrack;
  generator: any;
  alive: boolean;
  refs: number;
  canvas: OffscreenCanvas | null;
  ctx: OffscreenCanvasRenderingContext2D | null;
  width: number;
  height: number;
}

export interface CameraHooks {
  /** Every camera frame passes through here. Return the frame to send on: the same one, or a new one (then close this one). */
  frame(p: Pipeline, frame: VideoFrame): VideoFrame;
  /** The camera came on, went off, or changed size. */
  changed(): void;
}

export interface Camera {
  readonly supported: boolean;
  /** The newest camera that is on, or null. */
  newest(): Pipeline | null;
}

export function installCamera(hooks: CameraHooks): Camera {
  const supported =
    typeof g.MediaStreamTrackProcessor === 'function' && typeof g.MediaStreamTrackGenerator === 'function' && typeof g.VideoFrame === 'function' && typeof g.OffscreenCanvas === 'function';
  const pipelines: Pipeline[] = [];
  const original = MediaDevices.prototype.getUserMedia;

  const newest = (): Pipeline | null => {
    for (let i = pipelines.length - 1; i >= 0; i--) if (pipelines[i].alive && pipelines[i].source.enabled) return pipelines[i];
    return null;
  };

  function endPipeline(p: Pipeline): void {
    if (!p.alive) return;
    p.alive = false;
    p.source.stop();
    const i = pipelines.indexOf(p);
    if (i >= 0) pipelines.splice(i, 1);
    hooks.changed();
  }

  // Meet sees a MediaStreamTrackGenerator. Make it answer like the camera it stands in for, and let the camera go when Meet
  // stops it (or every copy of it), so the camera light goes off.
  function patchTrack(track: any, p: Pipeline): any {
    p.refs += 1;
    const nativeStop = track.stop.bind(track);
    const nativeClone = track.clone.bind(track);
    const enabled = Object.getOwnPropertyDescriptor(MediaStreamTrack.prototype, 'enabled')!;
    let stopped = false;
    const define = (name: string, value: unknown): void => {
      Object.defineProperty(track, name, { value, configurable: true, writable: true });
    };
    define('getSettings', () => ({ ...p.source.getSettings(), width: p.width, height: p.height }));
    define('getCapabilities', () => p.source.getCapabilities());
    define('getConstraints', () => p.source.getConstraints());
    define('applyConstraints', (c: MediaTrackConstraints) => p.source.applyConstraints(c));
    Object.defineProperty(track, 'label', { get: () => p.source.label, configurable: true });
    // Meet may pause the camera by disabling the track. Pause the real camera too, so no hand is read while the video is off.
    Object.defineProperty(track, 'enabled', {
      configurable: true,
      get: () => enabled.get!.call(track),
      set: (value: boolean) => {
        enabled.set!.call(track, value);
        p.source.enabled = !!value;
        hooks.changed();
      },
    });
    define('clone', () => patchTrack(nativeClone(), p));
    define('stop', () => {
      nativeStop();
      if (stopped) return;
      stopped = true;
      p.refs -= 1;
      if (p.refs <= 0) endPipeline(p);
    });
    return track;
  }

  function wrap(source: MediaStreamTrack): any {
    const processor = new g.MediaStreamTrackProcessor({ track: source });
    const generator = new g.MediaStreamTrackGenerator({ kind: 'video' });
    const now = source.getSettings();
    const p: Pipeline = { source, generator, alive: true, refs: 0, canvas: null, ctx: null, width: now.width || 0, height: now.height || 0 };
    pipelines.push(p);
    processor.readable
      .pipeThrough(
        new TransformStream({
          transform: (frame: VideoFrame, controller: TransformStreamDefaultController) => {
            const sizeChanged = p.width !== frame.displayWidth || p.height !== frame.displayHeight;
            p.width = frame.displayWidth;
            p.height = frame.displayHeight;
            if (sizeChanged) hooks.changed();
            let out = frame;
            try {
              out = hooks.frame(p, frame);
            } catch (error) {
              console.warn('[InFrame] A frame could not be drawn; the plain frame is sent.', error);
              out = frame;
            }
            controller.enqueue(out);
          },
        }),
      )
      .pipeTo(generator.writable)
      .catch(() => {}) // the track was stopped
      .finally(() => endPipeline(p));
    source.addEventListener('ended', () => endPipeline(p));
    patchTrack(generator, p);
    hooks.changed();
    return generator;
  }

  if (supported && original) {
    MediaDevices.prototype.getUserMedia = async function getUserMedia(this: MediaDevices, constraints?: MediaStreamConstraints) {
      const stream = await original.call(this, constraints);
      for (const track of stream.getVideoTracks()) {
        try {
          const wrapped = wrap(track);
          stream.removeTrack(track);
          stream.addTrack(wrapped);
        } catch (error) {
          console.warn('[InFrame] Could not wrap the camera; Meet gets the plain camera instead.', error);
        }
      }
      return stream;
    };
  }
  return { supported, newest };
}
