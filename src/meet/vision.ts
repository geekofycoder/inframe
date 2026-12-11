// MediaPipe's vision code, loaded once per session and shared by the hand model (hand-model.ts) and the face model
// (face-model.ts). Meet's page rules refuse a worker made from a downloaded script, so this does what the Gesture Reactions for
// Meet bookmark does: it downloads MediaPipe's modules as text and runs them from blob: addresses, and tells MediaPipe to use
// the WebAssembly glue loaded that way instead of adding a <script> tag, which Meet refuses. The models and the WebAssembly
// file are plain downloads, which Meet allows.

/* eslint-disable @typescript-eslint/no-explicit-any */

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

export interface Vision {
  /** The WebAssembly glue's factory. */
  factory: unknown;
  /** MediaPipe's tasks (HandLandmarker, FaceDetector, ...). */
  tasks: any;
  fileset: { wasmLoaderPath: string; wasmBinaryPath: string };
}

/** `vendorUrl` is the address of the site's vendor/ folder, ending in "/". */
export async function loadVision(vendorUrl: string, importModule: (url: string) => Promise<any> = importViaBlob): Promise<Vision> {
  const factory = (await importModule(vendorUrl + 'mediapipe-module/vision_wasm_module_internal.js')).default;
  const tasks = await importModule(vendorUrl + 'mediapipe-module/vision_bundle.mjs');
  return { factory, tasks, fileset: { wasmLoaderPath: '', wasmBinaryPath: vendorUrl + 'mediapipe-module/vision_wasm_module_internal.wasm' } };
}

let chain: Promise<unknown> = Promise.resolve();

/**
 * Makes one task (a hand or face model), one at a time. MediaPipe takes its WebAssembly factory from a global and clears it after
 * each use, so two models starting together would take it from each other.
 */
export function makeTask<T>(vision: Vision, make: () => Promise<T>): Promise<T> {
  const run = chain.then(() => {
    (globalThis as any).ModuleFactory = vision.factory;
    return make();
  });
  chain = run.catch(() => {});
  return run;
}
