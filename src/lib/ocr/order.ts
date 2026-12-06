/**
 * Reading order for line boxes [x0, y0, x1, y1, ...], ported from sanoOCR's
 * `reading_order.py`: recursive XY-cut (columns left to right, then rows),
 * table detection, and a small shear search for slightly rotated pages.
 */
import { roundEven } from './image';

export type Box = number[];

const cy = (b: Box) => (b[1] + b[3]) / 2;
const sortBy = <T>(xs: T[], key: (x: T) => number) =>
  xs
    .map((x, i) => [key(x), i, x] as const)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .map((e) => e[2]);

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function rows(bs: Box[]): Box[] {
  const R: [number, number, Box[]][] = [];
  for (const b of sortBy(bs, cy)) {
    const c = cy(b),
      h = b[3] - b[1],
      last = R[R.length - 1];
    if (last && Math.abs(c - last[0]) < 0.5 * Math.min(h, last[1]))
      last[2].push(b);
    else R.push([c, h, [b]]);
  }
  return R.flatMap((r) => sortBy(r[2], (b) => b[0]));
}

/** Gap centres inside [lo, hi] not covered by any interval and at least minGap long. */
function gaps(iv: [number, number][], lo: number, minGap: number): number[] {
  iv = [...iv].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const cuts: number[] = [];
  let end = lo;
  for (const [a, b] of iv) {
    if (a - end >= minGap && end > lo) cuts.push((end + a) / 2);
    end = Math.max(end, b);
  }
  return cuts;
}

function split(bs: Box[], cuts: number[], axis: 0 | 1): Box[][] {
  const parts: Box[][] = cuts.map(() => []).concat([[]]);
  for (const b of bs) {
    const c = (b[axis] + b[axis + 2]) / 2;
    parts[cuts.filter((x) => x < c).length].push(b);
  }
  return parts.filter((p) => p.length);
}

const bigOnes = (bs: Box[], mh: number) => {
  const big = bs.filter(
    (b) => b[3] - b[1] >= 0.4 * mh && b[2] - b[0] >= 0.6 * mh,
  );
  return big.length ? big : [...bs];
};

/** Columns that are really a table or form: lines pair up across parts and rows are loosely spaced. */
function isTable(ps: Box[][], mh: number): boolean {
  ps = ps.filter((p) => p.length >= 2);
  if (ps.length < 2) return false;
  const ys = ps.map((p) => p.map(cy).sort((a, b) => a - b));
  for (let i = 0; i + 1 < ys.length; i++) {
    const [small, big] =
      ys[i].length <= ys[i + 1].length
        ? [ys[i], ys[i + 1]]
        : [ys[i + 1], ys[i]];
    const paired = small.filter((y) =>
      big.some((z) => Math.abs(y - z) < 0.3 * mh),
    ).length;
    if (paired < 0.8 * small.length) return false;
  }
  const g: number[] = [];
  for (const p of ps) {
    const tops = p.map((q) => q[1]).sort((a, b) => a - b);
    for (let i = 1; i < tops.length; i++) g.push(tops[i] - tops[i - 1] - mh);
  }
  return median(g) >= 0.5 * mh;
}

function hasColumnGap(bs: Box[], mh: number): boolean {
  const big = bigOnes(bs, mh);
  if (new Set(big.map((b) => roundEven(cy(b) / Math.max(mh, 1)))).size < 2)
    return false;
  const x0 = Math.min(...big.map((b) => b[0]));
  return (
    gaps(
      big.map((b) => [b[0], b[2]]),
      x0,
      0.3 * mh,
    ).length > 0
  );
}

export function xycut(bs: Box[], depth = 0, tables = false): Box[] {
  if (bs.length <= 1 || depth > 30) return [...bs];
  const mh = median(bs.map((b) => b[3] - b[1]));
  const big = bigOnes(bs, mh);
  const x0 = Math.min(...big.map((b) => b[0])),
    y0 = Math.min(...big.map((b) => b[1]));
  const vc = gaps(
    big.map((b) => [b[0], b[2]]),
    x0,
    0.3 * mh,
  );
  if (vc.length) {
    const ps = split(bs, vc, 0);
    if (tables && isTable(ps, mh)) return rows(bs);
    if (ps.length > 1) return ps.flatMap((p) => xycut(p, depth + 1, tables));
  }
  const hc = gaps(
    big.map((b) => [b[1], b[3]]),
    y0,
    1e-6,
  );
  if (hc.length) {
    const ps = split(bs, hc, 1);
    if (ps.length > 1) {
      // Merge horizontal slices back together while they still share a column gutter.
      const M = [ps[0]];
      for (const p of ps.slice(1)) {
        const merged = M[M.length - 1].concat(p);
        if (hasColumnGap(merged, mh)) M[M.length - 1] = merged;
        else M.push(p);
      }
      return (M.length > 1 ? M : ps).flatMap((p) =>
        xycut(p, depth + 1, tables),
      );
    }
  }
  return rows(bs);
}

/** XY-cut after shearing by the angle (within ±3°) that opens the widest column gutter. */
export function xycutShear(
  bs: Box[],
  tables = false,
  maxDeg = 3,
  step = 0.25,
): Box[] {
  if (bs.length < 4) return xycut(bs, 0, tables);
  const mh = median(bs.map((b) => b[3] - b[1]));
  const widest = (t: number) => {
    const iv = bs
      .filter((b) => b[3] - b[1] >= 0.4 * mh)
      .map((b) => [b[0] - t * cy(b), b[2] - t * cy(b)] as const)
      .sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    let end: number | null = null,
      g = 0;
    for (const [a, b] of iv) {
      if (end !== null) g = Math.max(g, a - end);
      end = end === null ? b : Math.max(end, b);
    }
    return g;
  };
  let best = 0,
    bestScore = -Infinity;
  const n = Math.floor((2 * maxDeg) / step + 1e-9);
  for (let i = 0; i <= n; i++) {
    const d = -maxDeg + i * step;
    const score = widest(Math.tan((d * Math.PI) / 180)) - 1e-3 * Math.abs(d);
    if (score > bestScore || (score === bestScore && d > best))
      ((bestScore = score), (best = d));
  }
  if (best === 0) return xycut(bs, 0, tables);
  const t = Math.tan((best * Math.PI) / 180);
  const sheared = bs.map((b, i) => [
    b[0] - t * cy(b),
    b[1],
    b[2] - t * cy(b),
    b[3],
    i,
  ]);
  return xycut(sheared, 0, tables).map((b) => bs[b[4]]);
}
