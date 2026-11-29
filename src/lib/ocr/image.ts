/**
 * Grayscale image operations for the sanoOCR pipeline, written to match the
 * OpenCV calls in the reference `ocr.py` / `lines.py` (cv2.resize with
 * INTER_AREA and INTER_LINEAR, cv2.warpAffine with WARP_INVERSE_MAP and a
 * white constant border, and cv2's RGB-to-gray weights).
 */

/** An 8-bit grayscale image, row-major. */
export interface Gray {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Round half to even, like Python's round() and OpenCV's cvRound. */
export function roundEven(v: number): number {
  const r = Math.round(v);
  return Math.abs(v % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

const clamp8 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** RGBA pixels (as from a canvas) to gray, compositing transparency on white. */
export function grayFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): Gray {
  const data = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < data.length; i++, j += 4) {
    const a = rgba[j + 3];
    let y =
      (rgba[j] * 4899 + rgba[j + 1] * 9617 + rgba[j + 2] * 1868 + 8192) >> 14;
    if (a < 255) y = Math.round((y * a + 255 * (255 - a)) / 255);
    data[i] = y;
  }
  return { width, height, data };
}

/** Sub-image [x0, x1) × [y0, y1); bounds are clamped like numpy slicing. */
export function crop(
  g: Gray,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Gray {
  x0 = Math.max(0, Math.min(g.width, x0));
  x1 = Math.max(x0, Math.min(g.width, x1));
  y0 = Math.max(0, Math.min(g.height, y0));
  y1 = Math.max(y0, Math.min(g.height, y1));
  const width = x1 - x0,
    height = y1 - y0,
    data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    data.set(
      g.data.subarray((y0 + y) * g.width + x0, (y0 + y) * g.width + x1),
      y * width,
    );
  return { width, height, data };
}

/** Per-axis weights for an area (box-filter) shrink, as cv2's computeResizeAreaTab. */
function areaTab(ssize: number, dsize: number) {
  const scale = ssize / dsize;
  const tab: { d: number; s: number; w: number }[] = [];
  for (let dx = 0; dx < dsize; dx++) {
    const fsx1 = dx * scale,
      fsx2 = fsx1 + scale,
      cell = Math.min(scale, ssize - fsx1);
    const sx2 = Math.min(Math.floor(fsx2), ssize - 1),
      sx1 = Math.min(Math.ceil(fsx1), sx2);
    const f = Math.fround;
    if (sx1 - fsx1 > 1e-3)
      tab.push({ d: dx, s: sx1 - 1, w: f((sx1 - fsx1) / cell) });
    for (let sx = sx1; sx < sx2; sx++)
      tab.push({ d: dx, s: sx, w: f(1 / cell) });
    if (fsx2 - sx2 > 1e-3)
      tab.push({
        d: dx,
        s: sx2,
        w: f(Math.min(Math.min(fsx2 - sx2, 1), cell) / cell),
      });
  }
  return tab;
}

function resizeArea(g: Gray, width: number, height: number): Gray {
  if (g.width === width * 2 && g.height === height * 2) {
    // cv2's exact 2× path rounds half up.
    const data = new Uint8Array(width * height),
      W = g.width;
    for (let y = 0; y < height; y++)
      for (let x = 0, o = 2 * y * W; x < width; x++) {
        const i = o + 2 * x;
        data[y * width + x] =
          (g.data[i] + g.data[i + 1] + g.data[i + W] + g.data[i + W + 1] + 2) >>
          2;
      }
    return { width, height, data };
  }
  const xt = areaTab(g.width, width),
    yt = areaTab(g.height, height);
  // Float32 accumulation, in cv2's order.
  const f = Math.fround;
  const rows = new Float32Array(height * width);
  const line = new Float32Array(width);
  for (const { d: dy, s: sy, w: wy } of yt) {
    line.fill(0);
    const row = sy * g.width;
    for (const { d, s, w } of xt) line[d] = f(line[d] + f(g.data[row + s] * w));
    for (let x = 0, o = dy * width; x < width; x++)
      rows[o + x] = f(rows[o + x] + f(line[x] * wy));
  }
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = clamp8(roundEven(rows[i]));
  return { width, height, data };
}

/** Source index and 11-bit fixed-point weights per output position (cv2 INTER_LINEAR on 8-bit). */
function linearTab(ssize: number, dsize: number, clampEdges: boolean) {
  const scale = 1 / (dsize / ssize),
    idx = new Int32Array(dsize),
    w0 = new Int32Array(dsize),
    w1 = new Int32Array(dsize);
  for (let d = 0; d < dsize; d++) {
    let f = Math.fround((d + 0.5) * scale - 0.5),
      s = Math.floor(f);
    f = Math.fround(f - s);
    if (clampEdges && s < 0) ((s = 0), (f = 0));
    if (clampEdges && s >= ssize - 1) ((s = ssize - 1), (f = 0));
    idx[d] = s;
    w0[d] = roundEven(Math.fround(1 - f) * 2048);
    w1[d] = roundEven(f * 2048);
  }
  return { idx, w0, w1 };
}

function resizeLinear(g: Gray, width: number, height: number): Gray {
  // Horizontal weights are clamped at the edges; vertical ones are not (rows are clamped instead).
  const X = linearTab(g.width, width, true),
    Y = linearTab(g.height, height, false);
  const data = new Uint8Array(width * height),
    W = g.width,
    last = W - 1;
  const r0 = new Int32Array(width),
    r1 = new Int32Array(width);
  const hline = (out: Int32Array, row: number) => {
    for (let x = 0; x < width; x++) {
      const s = X.idx[x];
      out[x] =
        g.data[row + s] * X.w0[x] +
        g.data[row + Math.min(s + 1, last)] * X.w1[x];
    }
  };
  for (let y = 0; y < height; y++) {
    const sy = Y.idx[y],
      top = g.height - 1;
    hline(r0, Math.min(Math.max(sy, 0), top) * W);
    hline(r1, Math.min(Math.max(sy + 1, 0), top) * W);
    const b0 = Y.w0[y],
      b1 = Y.w1[y];
    for (let x = 0; x < width; x++) {
      // OpenCV's vector rounding: drop 4 bits, take the high half of each product, round off 2 bits.
      const v =
        ((((r0[x] >> 4) * b0) >> 16) + (((r1[x] >> 4) * b1) >> 16) + 2) >> 2;
      data[y * width + x] = clamp8(v);
    }
  }
  return { width, height, data };
}

/**
 * cv2.resize(g, (width, height), interpolation). `area` is the antialiased
 * shrink; enlarging falls back to bilinear, as OpenCV effectively does.
 */
export function resize(
  g: Gray,
  width: number,
  height: number,
  interpolation: 'area' | 'linear',
): Gray {
  if (width === g.width && height === g.height)
    return { width, height, data: g.data.slice() };
  if (interpolation === 'area' && width <= g.width && height <= g.height)
    return resizeArea(g, width, height);
  return resizeLinear(g, width, height);
}

/**
 * Level a line that rises by `slope` px per px: cv2.warpAffine with the
 * inverse map [[1, 0, 0], [slope, 1, -slope * w / 2]] (a float32 matrix),
 * bilinear, white border. OpenCV 4.11+ samples at float32 coordinates and
 * interpolates in float32; this reproduces it.
 */
export function shearLevel(g: Gray, slope: number): Gray {
  const f = Math.fround,
    { width: w, height: h } = g,
    data = new Uint8Array(w * h);
  const m3 = f(slope),
    m5 = f((-slope * w) / 2);
  const at = (x: number, y: number) =>
    x >= 0 && x < w && y >= 0 && y < h ? g.data[y * w + x] : 255;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sy = f(x * m3 + y + m5),
        iy = Math.floor(sy),
        b = f(sy - iy);
      const top = at(x, iy),
        bottom = at(x, iy + 1);
      data[y * w + x] = clamp8(roundEven(f(top + f(b * (bottom - top)))));
    }
  return { width: w, height: h, data };
}
