/**
 * sanoOCR v0.2 image pipeline (https://huggingface.co/ampixa/sanoOCR), ported
 * from its `ocr.py`: line detector → reading order → per-line straightening
 * → line reader → confidence filter → greedy CTC → one digit script per number.
 * The ONNX runtime is injected, so this file runs in browsers and in tests.
 */
import { crop, resize, roundEven, shearLevel, type Gray } from './image';
import { xycutShear, type Box } from './order';
import { greedy, logSoftmax, runScripts, unifyDigits } from './decode';

export type OcrMode = 'print' | 'handwriting';

export const MODES = {
  print: { det: 'det_fp32.onnx', detScale: 1, minConf: 0.5, order: 'xycut' },
  handwriting: {
    det: 'det_hw_fp32.onnx',
    detScale: 0.35,
    minConf: 0,
    order: 'y',
  },
} as const;

/** Runs one ONNX model on a single-channel float32 input [1, 1, h, w]. */
export type RunModel = (
  input: Float32Array,
  h: number,
  w: number,
) => Promise<{ data: Float32Array; dims: readonly number[] }>;

export interface OcrModels {
  det: RunModel;
  rec: RunModel;
  /** Character classes from meta.json; class 0 is the CTC blank. */
  chars: string[];
  /** Line height the reader expects (meta.json H). */
  H: number;
}

export interface OcrLine {
  box: [number, number, number, number];
  text: string;
  conf: number;
}

export interface OcrResult {
  text: string;
  lines: OcrLine[];
  ms: { detect: number; read: number };
}

const CORE = 0.4; // the detector marks the middle 40% of each line's height
const now = () => globalThis.performance?.now() ?? Date.now();

/** 4-connected components of a binary map, numbered in raster order of first pixel. */
export function components(mask: Uint8Array, w: number, h: number) {
  const parent: number[] = [0];
  const find = (a: number) => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  const lab = new Int32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      const up = y ? lab[i - w] : 0,
        left = x ? lab[i - 1] : 0;
      if (!up && !left) {
        lab[i] = parent.length;
        parent.push(parent.length);
      } else if (up && left) {
        const a = find(up),
          b = find(left);
        lab[i] = Math.min(a, b);
        parent[Math.max(a, b)] = Math.min(a, b);
      } else lab[i] = up || left;
    }
  const id = new Int32Array(parent.length);
  const stats: {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    area: number;
    sx: number;
    sy: number;
    sxx: number;
    sxy: number;
  }[] = [];
  for (let i = 0; i < lab.length; i++) {
    if (!lab[i]) continue;
    const r = find(lab[i]);
    if (!id[r]) {
      id[r] = stats.length + 1;
      stats.push({
        x0: Infinity,
        y0: Infinity,
        x1: -1,
        y1: -1,
        area: 0,
        sx: 0,
        sy: 0,
        sxx: 0,
        sxy: 0,
      });
    }
    const s = stats[id[r] - 1],
      x = i % w,
      y = (i - x) / w;
    s.x0 = Math.min(s.x0, x);
    s.x1 = Math.max(s.x1, x);
    s.y0 = Math.min(s.y0, y);
    s.y1 = Math.max(s.y1, y);
    s.area++;
    s.sx += x;
    s.sy += y;
    s.sxx += x * x;
    s.sxy += x * y;
  }
  return stats;
}

/** Line boxes [x0, y0, x1, y1, slope] in input pixels from the detector's core probability map. */
export function boxesFrom(
  prob: Float32Array,
  w: number,
  h: number,
  scale = 1,
  stride = 2,
  th = 0.5,
  minArea = 3,
): Box[] {
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = prob[i] >= th ? 1 : 0;
  const out: Box[] = [];
  for (const s of components(mask, w, h)) {
    if (s.area < minArea) continue;
    const x = s.x0,
      y = s.y0,
      bw = s.x1 - s.x0 + 1,
      bh = s.y1 - s.y0 + 1;
    const ch = bh * stride,
      cy = (y + bh / 2) * stride,
      t = Math.min(ch, (s.area / bw) * stride);
    const H = ch - t + t / CORE,
      m = (0.25 * t) / CORE;
    let k = 0;
    if (bw >= 8 && s.area > 10) {
      const n = s.area,
        vx = s.sxx - (s.sx * s.sx) / n;
      if (vx > 0) k = (s.sxy - (s.sx * s.sy) / n) / vx;
    }
    out.push([
      (x * stride - m) / scale,
      (cy - H / 2) / scale,
      ((x + bw) * stride + m) / scale,
      (cy + H / 2) / scale,
      k,
    ]);
  }
  return out;
}

/** Find text lines on a page and return them in reading order. */
export async function detectLines(
  g: Gray,
  models: OcrModels,
  mode: OcrMode,
): Promise<Box[]> {
  const cfg = MODES[mode],
    { width: w, height: h } = g;
  const sc = Math.min(cfg.detScale, 2400 / Math.max(h, w));
  const gg =
    sc !== 1
      ? resize(
          g,
          Math.max(16, Math.trunc(w * sc)),
          Math.max(16, Math.trunc(h * sc)),
          sc < 1 ? 'area' : 'linear',
        )
      : g;
  const H = gg.height,
    W = gg.width,
    Hp = Math.ceil(H / 32) * 32,
    Wp = Math.ceil(W / 32) * 32;
  const z = new Float32Array(Hp * Wp);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      z[y * Wp + x] = 1 - Math.fround(gg.data[y * W + x] / 255);
  const { data, dims } = await models.det(z, Hp, Wp);
  const w2 = dims[3],
    ph = H >> 1,
    pw = W >> 1;
  const p = new Float32Array(ph * pw);
  for (let y = 0; y < ph; y++)
    for (let x = 0; x < pw; x++) {
      const lg = data[y * w2 + x]; // channel 0
      p[y * pw + x] = Math.fround(
        1 / Math.fround(1 + Math.fround(Math.exp(-lg))),
      );
    }
  const bx = boxesFrom(p, pw, ph, sc).map((b) => [
    Math.max(0, b[0]),
    Math.max(0, b[1]),
    Math.min(w, b[2]),
    Math.min(h, b[3]),
    b[4],
  ]);
  if (!bx.length) return [];
  if (cfg.order === 'y') {
    const c = (b: Box) => (b[1] + b[3]) / 2;
    return bx
      .map((b, i) => [b, i] as const)
      .sort((a, b) => c(a[0]) - c(b[0]) || a[1] - b[1])
      .map((e) => e[0]);
  }
  return xycutShear(bx, true);
}

/** Tight crop of a line box; a tilted line is sheared level and the rise trimmed. */
export function cropLine(g: Gray, b: Box): Gray {
  const [x0, y0, x1, y1] = b.slice(0, 4).map(roundEven);
  let k = crop(g, x0, y0, x1, y1);
  if (!k.width || !k.height) return crop(g, 0, 0, 8, 8);
  const sl = b[4];
  if (Math.abs(sl) > 0.004) {
    const im = shearLevel(k, sl),
      c = Math.trunc((Math.abs(sl) * k.width) / 2);
    k = k.height - 2 * c >= 8 ? crop(im, 0, c, im.width, im.height - c) : im;
  }
  return k;
}

/** Scale a line crop to the reader's height H and invert it to ink = 1. */
export function prepLine(k: Gray, H: number): { x: Float32Array; w: number } {
  const nw = Math.max(
    8,
    Math.min(4096, roundEven((k.width * H) / Math.max(1, k.height))),
  );
  const r = resize(k, nw, H, k.height > H ? 'area' : 'linear');
  const x = new Float32Array(nw * H);
  for (let i = 0; i < x.length; i++) x[i] = 1 - Math.fround(r.data[i] / 255);
  return { x, w: nw };
}

export async function readLine(k: Gray, models: OcrModels, minConf: number) {
  const { x, w } = prepLine(k, models.H);
  const { data, dims } = await models.rec(x, models.H, w);
  const T = dims[1],
    C = dims[2];
  const lp = logSoftmax(data, T, C);
  const g = greedy(lp, T, C, models.chars);
  if (g.conf < minConf) return { text: '', conf: g.conf };
  return {
    text: unifyDigits(g.text, runScripts(lp, C, models.chars, g)),
    conf: g.conf,
  };
}

/** OCR a grayscale page or block. Lines are joined with newlines; unsure lines are left out. */
export async function recognize(
  g: Gray,
  models: OcrModels,
  mode: OcrMode = 'print',
  onProgress?: (done: number, total: number) => void,
): Promise<OcrResult> {
  const t0 = now();
  const boxes = await detectLines(g, models, mode);
  const t1 = now(),
    lines: OcrLine[] = [];
  for (const b of boxes) {
    const r = await readLine(cropLine(g, b), models, MODES[mode].minConf);
    lines.push({ box: [b[0], b[1], b[2], b[3]], ...r });
    onProgress?.(lines.length, boxes.length);
  }
  return {
    text: lines
      .filter((l) => l.text)
      .map((l) => l.text)
      .join('\n'),
    lines,
    ms: { detect: Math.round(t1 - t0), read: Math.round(now() - t1) },
  };
}
