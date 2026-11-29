import { createHash } from 'node:crypto';
import type { DB } from './db';

/**
 * The chronicle is Yogilib's append-only event log, borrowed from Urbit's idea that a
 * computer's state is a function of its event history. Every archive change is written
 * here in the same transaction as the change itself, and each entry commits to the
 * previous entry's hash. The log can be verified end to end and, later, replayed to
 * rebuild the archive on a different host (see docs/vision.md).
 *
 * Only archive-level facts are recorded. Private notes, highlights and reading positions
 * are never written to the chronicle.
 */
export type ChronicleKind =
  | 'document.create'
  | 'document.update'
  | 'document.restore'
  | 'document.delete'
  | 'archive.clear';

export type ChronicleEntry = {
  seq: number;
  kind: ChronicleKind;
  subject: string | null;
  actor: string | null;
  /** null once redacted; payload_hash still proves what was there. */
  payload: unknown;
  payload_hash: string;
  created_at: string;
  prev_hash: string;
  hash: string;
};

export const GENESIS = '0'.repeat(64);

/** Deterministic JSON: object keys sorted, so the same value always hashes the same way. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object')
    return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(obj[k]))
      .join(',') +
    '}'
  );
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const payloadHash = (payload: unknown) => sha256(canonical(payload));

/** The chain commits to the payload digest, not the payload, so content can be redacted later. */
export function entryHash(e: Omit<ChronicleEntry, 'hash' | 'payload'>) {
  return createHash('sha256')
    .update(
      canonical({
        seq: e.seq,
        kind: e.kind,
        subject: e.subject,
        actor: e.actor,
        payload_hash: e.payload_hash,
        created_at: e.created_at,
        prev_hash: e.prev_hash,
      }),
    )
    .digest('hex');
}

/** Appends one event. Must be called inside the transaction that performs the change. */
export async function record(
  tx: DB,
  kind: ChronicleKind,
  subject: string | null,
  actor: string | null,
  payload: unknown,
) {
  // Serialise writers so sequence numbers and the hash chain stay linear.
  await tx.query('LOCK TABLE chronicle IN EXCLUSIVE MODE');
  const last = await tx.query<{ seq: string; hash: string }>(
    'SELECT seq::text,hash FROM chronicle ORDER BY seq DESC LIMIT 1',
  );
  const entry = {
    seq: last.rows.length ? Number(last.rows[0].seq) + 1 : 1,
    kind,
    subject,
    actor,
    payload: JSON.parse(canonical(payload)),
    payload_hash: payloadHash(payload),
    created_at: new Date().toISOString(),
    prev_hash: last.rows[0]?.hash ?? GENESIS,
  };
  const hash = entryHash(entry);
  await tx.query(
    'INSERT INTO chronicle(seq,kind,subject,actor,payload,payload_hash,created_at,prev_hash,hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [
      entry.seq,
      kind,
      subject,
      actor,
      JSON.stringify(entry.payload),
      entry.payload_hash,
      entry.created_at,
      entry.prev_hash,
      hash,
    ],
  );
  return { ...entry, hash } as ChronicleEntry;
}

function row(r: Record<string, any>): ChronicleEntry {
  return {
    seq: Number(r.seq),
    kind: r.kind,
    subject: r.subject ?? null,
    actor: r.actor == null ? null : String(r.actor),
    payload: r.payload ?? null,
    payload_hash: r.payload_hash,
    created_at: r.created_at,
    prev_hash: r.prev_hash,
    hash: r.hash,
  };
}

export async function listChronicle(
  db: DB,
  { after = 0, limit = 50, subject = '' } = {},
) {
  const r = await db.query(
    `SELECT seq,kind,subject,actor,payload,payload_hash,created_at,prev_hash,hash FROM chronicle
     WHERE seq>$1 AND ($2='' OR subject=$2) ORDER BY seq LIMIT $3`,
    [after, subject, Math.min(Math.max(limit, 1), 500)],
  );
  return r.rows.map(row);
}

/** Walks the whole chain in pages and reports the first broken link, if any. */
export async function verifyChronicle(db: DB) {
  let prev = GENESIS;
  let expected = 1;
  let count = 0;
  for (;;) {
    const page = await listChronicle(db, { after: expected - 1, limit: 500 });
    if (!page.length) break;
    for (const e of page) {
      const { hash, payload, ...rest } = e;
      const contentOk =
        payload === null || payloadHash(payload) === e.payload_hash;
      if (
        e.seq !== expected ||
        e.prev_hash !== prev ||
        !contentOk ||
        entryHash(rest) !== hash
      )
        return { ok: false, count, brokenAt: e.seq, head: prev };
      prev = hash;
      expected++;
      count++;
    }
  }
  return { ok: true, count, brokenAt: null, head: prev };
}
