/**
 * Browser runner for sanoOCR. Everything runs on the device with
 * onnxruntime-web (WebAssembly); images are never sent to a server.
 * Model files are fetched once per page load from a pinned Hugging Face
 * revision and checked against the SHA-256 sums published with the model.
 */
import type { InferenceSession, Tensor } from 'onnxruntime-web';
import { grayFromRgba, type Gray } from './image';
import {
  MODES,
  recognize,
  type OcrMode,
  type OcrModels,
  type OcrResult,
} from './pipeline';

/** sanoOCR v0.2 at commit de8bb9e (27 Nov 2026). Override with VITE_SANOOCR_MODEL_URL to self-host. */
export const MODEL_URL: string =
  import.meta.env.VITE_SANOOCR_MODEL_URL ||
  'https://huggingface.co/ampixa/sanoOCR/resolve/de8bb9e0bb35d82fc7fedd76bcad464ca15d9203/v0.2/models/';

const SHA256: Record<string, string> = {
  'meta.json':
    'aac1dc51e7d9537913f4074ebb155bfb53aec61eb9176de6efb57fae1883cf4f',
  'rec_fp32.onnx':
    '2a1460a263dfea295476fb17d85c95d2cd9c5a35d8b610cb5954815a35950b08',
  'det_fp32.onnx':
    '980d204e218cd5c839bf7abab2c3dfb131320cf95e780a50ecc3dc3bf4b26006',
  'det_hw_fp32.onnx':
    '75b33af5f1594119704cffa09de05fbf9938113c857aaa52ba84c9b8f8113ae5',
};

/** Largest page we decode, in pixels (iOS Safari's canvas limit is about 16.7M). */
const MAX_PIXELS = 16_000_000;

type Ort = typeof import('onnxruntime-web');
let ortPromise: Promise<Ort> | undefined;
const sessions = new Map<string, Promise<InferenceSession>>();
let metaPromise: Promise<{ chars: string[]; H: number }> | undefined;

async function fetchChecked(name: string): Promise<ArrayBuffer> {
  const res = await fetch(MODEL_URL + name);
  if (!res.ok) throw new Error('OCR model download failed');
  const buf = await res.arrayBuffer();
  if (globalThis.crypto?.subtle && SHA256[name]) {
    const hex = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', buf)),
      (b) => b.toString(16).padStart(2, '0'),
    ).join('');
    if (hex !== SHA256[name])
      throw new Error('OCR model file failed its integrity check');
  }
  return buf;
}

function loadOrt(): Promise<Ort> {
  return (ortPromise ??= import('onnxruntime-web/wasm').then((ort) => {
    ort.env.wasm.numThreads = globalThis.crossOriginIsolated
      ? Math.min(4, navigator.hardwareConcurrency || 1)
      : 1;
    return ort as unknown as Ort;
  }));
}

function session(name: string): Promise<InferenceSession> {
  let s = sessions.get(name);
  if (!s) {
    s = Promise.all([loadOrt(), fetchChecked(name)]).then(([ort, buf]) =>
      ort.InferenceSession.create(new Uint8Array(buf), {
        executionProviders: ['wasm'],
      }),
    );
    s.catch(() => sessions.delete(name));
    sessions.set(name, s);
  }
  return s;
}

function runner(ort: Ort, s: InferenceSession) {
  return async (input: Float32Array, h: number, w: number) => {
    const out = await s.run({
      x: new ort.Tensor('float32', input, [1, 1, h, w]),
    });
    const t = out[s.outputNames[0]] as Tensor;
    return { data: t.data as Float32Array, dims: t.dims };
  };
}

/** Download (once) and prepare the models for a mode. */
export async function loadModels(mode: OcrMode): Promise<OcrModels> {
  metaPromise ??= fetchChecked('meta.json').then((b) =>
    JSON.parse(new TextDecoder().decode(b)),
  );
  metaPromise.catch(() => (metaPromise = undefined));
  const [ort, meta, det, rec] = await Promise.all([
    loadOrt(),
    metaPromise,
    session(MODES[mode].det),
    session('rec_fp32.onnx'),
  ]);
  return {
    det: runner(ort, det),
    rec: runner(ort, rec),
    chars: meta.chars,
    H: meta.H,
  };
}

/** Decode an image file to grayscale, upright per its EXIF orientation. */
export async function decodeImage(file: Blob): Promise<Gray> {
  const bmp = await createImageBitmap(file);
  try {
    const s = Math.min(1, Math.sqrt(MAX_PIXELS / (bmp.width * bmp.height)));
    const w = Math.max(1, Math.round(bmp.width * s)),
      h = Math.max(1, Math.round(bmp.height * s));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('This browser cannot read images');
    ctx.drawImage(bmp, 0, 0, w, h);
    return grayFromRgba(ctx.getImageData(0, 0, w, h).data, w, h);
  } finally {
    bmp.close();
  }
}

export async function ocrImage(
  file: Blob,
  mode: OcrMode,
  onProgress?: (done: number, total: number) => void,
): Promise<OcrResult> {
  const [models, gray] = await Promise.all([
    loadModels(mode),
    decodeImage(file),
  ]);
  return recognize(gray, models, mode, onProgress);
}
