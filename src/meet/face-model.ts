// The face model: where your face is in the camera picture, so the presenter bubble can keep your head in its middle when you
// lean or move (presenter.ts). MediaPipe's face detector, BlazeFace short range: a 230 KB download. Run on the CPU, so it takes no
// second WebGL context from Meet's page (Chrome allows 16, and the hand model already holds one).

/* eslint-disable @typescript-eslint/no-explicit-any */
import { makeTask } from './vision.ts';
import type { ModelState, Vision } from './vision.ts';

/** A face in the picture, as shares of its width and height. */
export interface FacePoint {
  x: number;
  y: number;
  /** The face's width as a share of the picture's width. */
  w: number;
}

export class FaceModel {
  state: ModelState = 'idle';
  error = '';
  private detector: any = null;
  private lastTimestamp = 0;
  /** Counts loads and closes: a load that was closed (or replaced) while it ran lets its model go when it finishes. */
  private generation = 0;

  get ready(): boolean {
    return this.state === 'ready';
  }

  async load(vision: Promise<Vision>, modelUrl: string): Promise<void> {
    if (this.state === 'loading' || this.state === 'ready') return;
    const mine = ++this.generation;
    this.state = 'loading';
    this.error = '';
    try {
      const v = await vision;
      const detector: any = await makeTask<any>(v, () =>
        v.tasks.FaceDetector.createFromOptions(v.fileset, {
          baseOptions: { modelAssetPath: modelUrl, delegate: 'CPU' },
          runningMode: 'VIDEO',
          minDetectionConfidence: 0.5,
        }),
      );
      if (mine !== this.generation) {
        detector.close(); // the tool was closed (or following was turned off) while the model loaded
        return;
      }
      this.detector = detector;
      this.state = 'ready';
    } catch (error) {
      if (mine !== this.generation) return;
      this.state = 'error';
      this.error = String((error as Error)?.message ?? error);
      console.error('[InFrame] The face model did not load.', error);
    }
  }

  /** The biggest face in this picture, or null. Throws if the model fails. */
  detect(bitmap: ImageBitmap, nowMs: number): FacePoint | null {
    if (!this.detector) return null;
    this.lastTimestamp = Math.max(this.lastTimestamp + 1, Math.round(nowMs)); // strictly increasing whole milliseconds
    const result = this.detector.detectForVideo(bitmap, this.lastTimestamp);
    let best: FacePoint | null = null;
    for (const d of result.detections ?? []) {
      const b = d.boundingBox;
      if (!b || !bitmap.width || !bitmap.height) continue;
      const face = { x: (b.originX + b.width / 2) / bitmap.width, y: (b.originY + b.height / 2) / bitmap.height, w: b.width / bitmap.width };
      if (!best || face.w > best.w) best = face;
    }
    return best;
  }

  /** Lets the model go (following turned off, or the tool closed). It can be loaded again. */
  close(): void {
    this.generation++;
    try {
      this.detector?.close();
    } catch {
      // already closed
    }
    this.detector = null;
    this.state = 'idle';
  }
}
