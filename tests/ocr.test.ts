import { describe, it, expect } from 'vitest';
import {
  crop,
  grayFromRgba,
  resize,
  roundEven,
  shearLevel,
  type Gray,
} from '../src/lib/ocr/image';
import { rows, xycut, xycutShear } from '../src/lib/ocr/order';
import {
  greedy,
  logSoftmax,
  runScripts,
  unifyDigits,
} from '../src/lib/ocr/decode';
import {
  boxesFrom,
  components,
  cropLine,
  prepLine,
  recognize,
  type OcrModels,
} from '../src/lib/ocr/pipeline';

const gray = (
  width: number,
  height: number,
  fill: (x: number, y: number) => number,
): Gray => {
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data[y * width + x] = fill(x, y);
  return { width, height, data };
};

/** Logits [T, C] whose argmax follows `path` (class ids; 0 is blank). */
const logits = (path: number[], C: number, peak = 10) => {
  const out = new Float32Array(path.length * C);
  path.forEach((id, t) => (out[t * C + id] = peak));
  return out;
};

describe('sanoOCR image operations', () => {
  it('rounds half to even like Python and OpenCV', () => {
    expect([0.5, 1.5, 2.5, -0.5, -1.5, 2.4, 2.6].map(roundEven)).toEqual([
      0, 2, 2, -0, -2, 2, 3,
    ]);
  });

  it('converts RGBA to gray with OpenCV weights and white behind transparency', () => {
    const g = grayFromRgba(
      new Uint8Array([255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255]),
      3,
      1,
    );
    expect(Array.from(g.data)).toEqual([76, 255, 0]);
  });

  it('crops with numpy-style clamping', () => {
    const g = gray(4, 3, (x, y) => y * 4 + x);
    expect(Array.from(crop(g, 1, 1, 9, 9).data)).toEqual([5, 6, 7, 9, 10, 11]);
    expect(crop(g, 3, 2, 1, 1)).toMatchObject({ width: 0, height: 0 });
  });

  it('averages blocks when shrinking and keeps flat images flat when enlarging', () => {
    const g = gray(4, 2, (x) => (x < 2 ? 10 : 30));
    expect(Array.from(resize(g, 2, 1, 'area').data)).toEqual([10, 30]);
    const thirds = resize(
      gray(6, 3, (x) => x * 10),
      2,
      1,
      'area',
    );
    expect(Array.from(thirds.data)).toEqual([10, 40]);
    const big = resize(
      gray(5, 4, () => 77),
      23,
      48,
      'linear',
    );
    expect(big).toMatchObject({ width: 23, height: 48 });
    expect(big.data.every((v) => v === 77)).toBe(true);
  });

  it('levels a rising line', () => {
    // A one-pixel line rising 1 px every 10 px; after shearing it should lie on one row.
    const g = gray(40, 12, (x, y) => (y === 8 - Math.round(x / 10) ? 0 : 255));
    const level = shearLevel(g, -0.1);
    const darkRows = new Set<number>();
    for (let y = 0; y < 12; y++)
      for (let x = 5; x < 35; x++)
        if (level.data[y * 40 + x] < 128) darkRows.add(y);
    expect(darkRows.size).toBeLessThanOrEqual(2);
  });
});

describe('sanoOCR reading order', () => {
  const line = (x0: number, y0: number, x1: number) => [x0, y0, x1, y0 + 20, 0];

  it('reads a two-column page column by column', () => {
    const left = [0, 30, 60, 90].map((y) => line(0, y, 300));
    const right = [0, 30, 60, 90].map((y) => line(400, y, 700));
    const order = xycutShear([...right, ...left].reverse());
    expect(order).toEqual([...left, ...right]);
  });

  it('keeps a full-width heading above its columns', () => {
    const heading = line(0, 0, 700);
    const left = [40, 70].map((y) => line(0, y, 300));
    const right = [40, 70].map((y) => line(400, y, 700));
    expect(xycut([...right, ...left, heading])).toEqual([
      heading,
      ...left,
      ...right,
    ]);
  });

  it('reads a loosely spaced table row by row', () => {
    const a = [0, 50, 100].map((y) => line(0, y, 100));
    const b = [0, 50, 100].map((y) => line(300, y, 400));
    expect(xycut([...b, ...a], 0, true)).toEqual([
      a[0],
      b[0],
      a[1],
      b[1],
      a[2],
      b[2],
    ]);
  });

  it('groups boxes on the same row left to right', () => {
    expect(rows([line(200, 2, 300), line(0, 0, 100)])).toEqual([
      line(0, 0, 100),
      line(200, 2, 300),
    ]);
  });
});

describe('sanoOCR decoding', () => {
  const chars = ['a', 'b', '1', '१'];

  it('collapses repeats and blanks on the greedy path', () => {
    const lp = logSoftmax(logits([1, 1, 0, 1, 2, 2, 0], 5), 7, 5);
    const g = greedy(lp, 7, 5, chars);
    expect(g.text).toBe('aab');
    expect(g.frames).toEqual([0, 3, 4]);
    expect(g.conf).toBeGreaterThan(0.99);
  });

  it('writes each number in a single digit script', () => {
    expect(unifyDigits('2075/१0/१3 and ४5', ['dev', 'lat'])).toBe(
      '२०७५/१०/१३ and 45',
    );
    expect(unifyDigits('१2', [])).toBe('12');
    // Latin "1" twice with strong peaks outweighs a Devanagari digit.
    const lp = logSoftmax(logits([3, 0, 4, 0, 3], 5), 5, 5);
    const g = greedy(lp, 5, 5, chars);
    expect(g.text).toBe('1१1');
    expect(runScripts(lp, 5, chars, g)).toEqual(['lat']);
  });
});

describe('sanoOCR pipeline', () => {
  it('finds connected regions and turns them into line boxes', () => {
    const w = 40,
      h = 10,
      prob = new Float32Array(w * h);
    for (let y = 4; y < 6; y++)
      for (let x = 5; x < 35; x++) prob[y * w + x] = 0.9;
    prob[0] = 0.9; // too small to count
    expect(
      components(
        Uint8Array.from(prob, (p) => (p >= 0.5 ? 1 : 0)),
        w,
        h,
      ),
    ).toHaveLength(2);
    const boxes = boxesFrom(prob, w, h);
    expect(boxes).toHaveLength(1);
    const [x0, y0, x1, y1, slope] = boxes[0];
    // Core band at stride 2, widened by a quarter of the line height on each side.
    expect(x0).toBeCloseTo(7.5, 5);
    expect(x1).toBeCloseTo(72.5, 5);
    expect((y0 + y1) / 2).toBeCloseTo(10, 5);
    expect(y1 - y0).toBeCloseTo(10, 5);
    expect(slope).toBe(0);
  });

  it('crops a line and scales it to the reader height', () => {
    const page = gray(200, 100, (x, y) =>
      y >= 40 && y < 60 && x >= 20 && x < 180 ? 0 : 255,
    );
    const k = cropLine(page, [20, 40, 180, 60, 0]);
    expect(k).toMatchObject({ width: 160, height: 20 });
    const { x, w } = prepLine(k, 48);
    expect(w).toBe(384);
    expect(x.every((v) => v === 1)).toBe(true);
  });

  it('runs end to end with injected models and drops unsure lines in print mode', async () => {
    const page = gray(256, 128, () => 255);
    const chars = ['न', 'े', 'प', 'ा', 'ल'];
    let call = 0;
    const models: OcrModels = {
      chars,
      H: 48,
      async det(input, h, w) {
        expect(input.length).toBe(h * w);
        const h2 = h / 2,
          w2 = w / 2,
          data = new Float32Array(2 * h2 * w2).fill(-10);
        for (const cy of [10, 40])
          for (let x = 10; x < 100; x++)
            data[cy * w2 + x] = data[(cy + 1) * w2 + x] = 10;
        return { data, dims: [1, 2, h2, w2] };
      },
      async rec(_input, _h, w) {
        const C = chars.length + 1,
          T = Math.floor(w / 4);
        // First line: confident "नेपाल"; second line: nearly flat, so unsure.
        const path = [1, 0, 2, 0, 3, 4, 0, 5]
          .concat(Array(Math.max(0, T - 8)).fill(0))
          .slice(0, T);
        const data = call++ === 0 ? logits(path, C) : logits(path, C, 0.1);
        return { data, dims: [1, T, C] };
      },
    };
    const r = await recognize(page, models, 'print');
    expect(r.lines.map((l) => l.text)).toEqual(['नेपाल', '']);
    expect(r.text).toBe('नेपाल');
  });
});
