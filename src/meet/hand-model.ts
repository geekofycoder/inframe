// The hand model, run on the page's own thread (see vision.ts for how MediaPipe is loaded under Meet's page rules).

/* eslint-disable @typescript-eslint/no-explicit-any */
import type { RawHandLike } from '../common/hand-input.ts';
import { makeTask } from './vision.ts';
import type { ModelState, Vision } from './vision.ts';

export type { ModelState } from './vision.ts';

export class HandModel {
  state: ModelState = 'idle';
  error = '';
  /** 'GPU' or 'CPU' once loaded. */
  delegate = '';
  private landmarker: any = null;
  private lastTimestamp = 0;
  /** Set by close(): a load still under way lets its model go when it finishes. */
  private closed = false;

  get ready(): boolean {
    return this.state === 'ready';
  }

  /** `vision` is MediaPipe's code (vision.ts), and `modelUrl` the hand model. */
  async load(vision: Promise<Vision>, modelUrl: string): Promise<void> {
    if (this.closed || this.state === 'loading' || this.state === 'ready') return;
    this.state = 'loading';
    try {
      const v = await vision;
      for (const delegate of ['GPU', 'CPU']) {
        try {
          this.landmarker = await makeTask(v, () =>
            v.tasks.HandLandmarker.createFromOptions(v.fileset, {
              baseOptions: { modelAssetPath: modelUrl, delegate },
              runningMode: 'VIDEO',
              numHands: 2,
              minHandDetectionConfidence: 0.6,
              minHandPresenceConfidence: 0.6,
              minTrackingConfidence: 0.6,
            }),
          );
          this.delegate = delegate;
          if (this.closed) {
            this.landmarker.close(); // the tool was closed while the model loaded
            this.landmarker = null;
            this.state = 'idle';
            return;
          }
          break;
        } catch (error) {
          if (delegate === 'CPU') throw error;
          console.warn('[InFrame] The GPU hand model did not start; trying the CPU.', error);
        }
      }
      this.state = 'ready';
    } catch (error) {
      this.state = 'error';
      this.error = String((error as Error)?.message ?? error);
      console.error('[InFrame] The hand model did not load.', error);
    }
  }

  /** The hands in this picture, in the shape the rest of the code reads. Throws if the model fails; the caller drops to the CPU or gives up. */
  detect(bitmap: ImageBitmap, nowMs: number): RawHandLike[] {
    if (!this.landmarker) return [];
    this.lastTimestamp = Math.max(this.lastTimestamp + 1, Math.round(nowMs)); // strictly increasing whole milliseconds
    const result = this.landmarker.detectForVideo(bitmap, this.lastTimestamp);
    const handed = result.handedness || result.handednesses || [];
    const hands: RawHandLike[] = [];
    (result.landmarks || []).forEach((points: { x: number; y: number; z: number }[], i: number) => {
      const top = handed[i]?.[0];
      const label = top && (top.categoryName === 'Left' || top.categoryName === 'Right') ? top.categoryName : null;
      if (!label) return;
      const lm: number[] = [];
      for (const q of points) lm.push(Math.round(q.x * 1e4) / 1e4, Math.round(q.y * 1e4) / 1e4, Math.round(q.z * 1e4) / 1e4);
      hands.push({ label, score: Math.round(top.score * 1e4) / 1e4, lm });
    });
    return hands;
  }

  close(): void {
    this.closed = true;
    try {
      this.landmarker?.close();
    } catch {
      // already closed
    }
    this.landmarker = null;
    this.state = 'idle';
  }
}
