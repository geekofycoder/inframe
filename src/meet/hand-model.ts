// The hand model, run on the page's own thread. Meet's page rules refuse a worker made from a downloaded script, so this does
// what the Gesture Reactions for Meet bookmark does: it downloads MediaPipe's modules as text and runs them from blob:
// addresses, and tells MediaPipe to use the WebAssembly glue loaded that way instead of adding a <script> tag, which Meet
// refuses. The model and the WebAssembly file are plain downloads, which Meet allows.

/* eslint-disable @typescript-eslint/no-explicit-any */
import type { RawHandLike } from '../common/hand-input.ts';

export type ModelState = 'idle' | 'loading' | 'ready' | 'error';

/** Downloads a module as text and imports it from a blob: address. */
export async function importViaBlob(url: string): Promise<any> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download ${url} (HTTP ${response.status})`);
  const blobUrl = URL.createObjectURL(new Blob([await response.text()], { type: 'text/javascript' }));
  try {
    return await import(/* @vite-ignore */ blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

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

  /** `vendorUrl` is the address of the site's vendor/ folder, ending in "/", and `modelUrl` the hand model. */
  async load(vendorUrl: string, modelUrl: string, importModule: (url: string) => Promise<any> = importViaBlob): Promise<void> {
    if (this.closed || this.state === 'loading' || this.state === 'ready') return;
    this.state = 'loading';
    try {
      const factory = (await importModule(vendorUrl + 'mediapipe-module/vision_wasm_module_internal.js')).default;
      const tasks = await importModule(vendorUrl + 'mediapipe-module/vision_bundle.mjs');
      const fileset = { wasmLoaderPath: '', wasmBinaryPath: vendorUrl + 'mediapipe-module/vision_wasm_module_internal.wasm' };
      for (const delegate of ['GPU', 'CPU']) {
        (globalThis as any).ModuleFactory = factory; // MediaPipe clears it after each use
        try {
          this.landmarker = await tasks.HandLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: modelUrl, delegate },
            runningMode: 'VIDEO',
            numHands: 2,
            minHandDetectionConfidence: 0.6,
            minHandPresenceConfidence: 0.6,
            minTrackingConfidence: 0.6,
          });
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
