// Helpers for showing where a search query matched: a short excerpt around
// the first hit in a document's text, and text split into highlighted parts.

function terms(query: string) {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/).filter((w) => w.length > 1);
  return [...new Set([q, ...words])];
}

/** About `radius` characters either side of the first match, trimmed to word edges. */
export function matchSnippet(text: string, query: string, radius = 90) {
  if (!text) return '';
  const lower = text.toLocaleLowerCase();
  let at = -1,
    len = 0;
  for (const term of terms(query)) {
    at = lower.indexOf(term);
    if (at >= 0) {
      len = term.length;
      break;
    }
  }
  if (at < 0) return '';
  let start = Math.max(0, at - radius);
  let end = Math.min(text.length, at + len + radius);
  if (start > 0) {
    const space = text.indexOf(' ', start);
    if (space >= 0 && space < at) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end);
    if (space > at + len) end = space;
  }
  const middle = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '… ' : '') + middle + (end < text.length ? ' …' : '');
}

export type Part = { text: string; hit: boolean };

/** Split `text` into plain and matching parts, case-insensitively. */
export function markParts(text: string, query: string): Part[] {
  const list = terms(query).sort((a, b) => b.length - a.length);
  if (!text || !list.length) return [{ text: text || '', hit: false }];
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${list.map(escape).join('|')})`, 'giu');
  return text
    .split(re)
    .filter(Boolean)
    .map((piece) => ({ text: piece, hit: list.includes(piece.toLocaleLowerCase()) }));
}
