/**
 * CTC decoding for sanoOCR, ported from `decode.py` (greedy path and its
 * confidence) and `digits.py` (one digit script per number). The optional
 * 7-gram language model and its beam search are not ported; this matches
 * the reference program run with `--no-lm`.
 */

/** Row-wise log-softmax of logits [T, C] (blank is class 0). */
export function logSoftmax(
  logits: Float32Array,
  T: number,
  C: number,
): Float64Array {
  const out = new Float64Array(T * C);
  for (let t = 0; t < T; t++) {
    const o = t * C;
    let max = -Infinity,
      sum = 0;
    for (let c = 0; c < C; c++) max = Math.max(max, logits[o + c]);
    for (let c = 0; c < C; c++) sum += Math.exp(logits[o + c] - max);
    const lse = max + Math.log(sum);
    for (let c = 0; c < C; c++) out[o + c] = logits[o + c] - lse;
  }
  return out;
}

export interface Greedy {
  text: string;
  /** Mean peak probability of the emitted characters (0 when nothing is emitted). */
  conf: number;
  /** For each character of text, the frame it was emitted at. */
  frames: number[];
}

export function greedy(
  lp: Float64Array,
  T: number,
  C: number,
  chars: string[],
): Greedy {
  let text = '',
    sum = 0,
    prev = -1;
  const frames: number[] = [];
  for (let t = 0; t < T; t++) {
    let id = 0,
      best = -Infinity;
    for (let c = 0; c < C; c++)
      if (lp[t * C + c] > best) ((best = lp[t * C + c]), (id = c));
    if (id !== 0 && id !== prev) {
      text += chars[id - 1];
      frames.push(t);
      sum += Math.exp(best);
    }
    prev = id;
  }
  return { text, conf: frames.length ? sum / frames.length : 0, frames };
}

const LAT = '0123456789',
  DEV = '०१२३४५६७८९';
const RUN = /[0-9०-९](?:[-/.,:]?[0-9०-९])*/g;
const isDigit = (c: string) => LAT.includes(c) || DEV.includes(c);
const toScript = (s: string, sc: 'lat' | 'dev') =>
  [...s]
    .map((c) =>
      sc === 'lat' && DEV.includes(c)
        ? LAT[DEV.indexOf(c)]
        : sc === 'dev' && LAT.includes(c)
          ? DEV[LAT.indexOf(c)]
          : c,
    )
    .join('');

/** For each digit run on the greedy path, the script whose digit classes carry more probability. */
export function runScripts(
  lp: Float64Array,
  C: number,
  chars: string[],
  g: Greedy,
): ('lat' | 'dev')[] {
  const li = [...LAT]
    .filter((c) => chars.includes(c))
    .map((c) => chars.indexOf(c) + 1);
  const di = [...DEV]
    .filter((c) => chars.includes(c))
    .map((c) => chars.indexOf(c) + 1);
  if (!li.length || !di.length) return [];
  const mass = (ts: number[], cls: number[]) =>
    ts.reduce(
      (s, t) => s + cls.reduce((a, c) => a + Math.exp(lp[t * C + c]), 0),
      0,
    );
  const out: ('lat' | 'dev')[] = [];
  for (const m of g.text.matchAll(RUN)) {
    const ts: number[] = [];
    for (let k = m.index; k < m.index + m[0].length; k++)
      if (isDigit(g.text[k])) ts.push(g.frames[k]);
    out.push(mass(ts, li) >= mass(ts, di) ? 'lat' : 'dev');
  }
  return out;
}

/** Rewrite each digit run of text in its script; extra runs use their own majority. */
export function unifyDigits(text: string, scripts: ('lat' | 'dev')[]): string {
  let i = 0;
  return text.replace(RUN, (s) => {
    const sc =
      i < scripts.length
        ? scripts[i]
        : [...s].filter((c) => LAT.includes(c)).length >=
            [...s].filter((c) => DEV.includes(c)).length
          ? 'lat'
          : 'dev';
    i++;
    return toScript(s, sc);
  });
}
