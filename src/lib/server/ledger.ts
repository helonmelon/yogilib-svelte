// Append-only archive ledger.
//
// Borrowed from Urbit's Arvo: the archive's history is an ordered event log,
// and each event commits to the one before it by hash. Rows are only ever
// inserted, inside the same transaction as the change they record, so the
// ledger and the documents table cannot drift apart. Deletions keep a full
// snapshot here, which is what makes the archive a time capsule rather than
// a mutable table.
import { createHash } from 'node:crypto';
import type { DB } from './db';
import { fields, Failure } from './archive';

export const GENESIS = '0'.repeat(64);
export type EventKind =
  | 'document.created'
  | 'document.edited'
  | 'document.restored'
  | 'document.deleted';
export type LedgerEvent = {
  seq: string;
  kind: EventKind;
  document_id: string;
  actor_id: string;
  payload: Record<string, unknown>;
  prev_hash: string;
  hash: string;
  created_at: string;
};

/** JSON with sorted keys, so the same value always hashes the same way. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map(
          (k) =>
            JSON.stringify(k) +
            ':' +
            canonical((value as Record<string, unknown>)[k]),
        )
        .join(',') +
      '}'
    );
  return JSON.stringify(value ?? null);
}

export function eventHash(
  e: Omit<LedgerEvent, 'hash' | 'prev_hash'>,
  prev: string,
) {
  return createHash('sha256')
    .update(prev)
    .update('\n')
    .update(
      canonical({
        seq: String(e.seq),
        kind: e.kind,
        document_id: String(e.document_id ?? ''),
        actor_id: String(e.actor_id ?? ''),
        payload: e.payload,
        created_at: e.created_at,
      }),
    )
    .digest('hex');
}

/** A stable, string-only snapshot of a stored document row. */
export function snapshot(row: Record<string, any>) {
  const s: Record<string, string> = { id: String(row.id) };
  for (const k of [
    ...fields,
    'file_path',
    'uploaded_by',
    'created_at',
  ])
    s[k] = String(row[k] ?? '');
  return s;
}

/** Append one event. Must run inside the transaction that made the change. */
export async function record(
  tx: DB,
  kind: EventKind,
  documentId: string,
  actorId: string | null,
  payload: Record<string, unknown>,
) {
  // Serialise writers so sequence numbers and the hash chain stay linear.
  await tx.query('SELECT pg_advisory_xact_lock(7347011)');
  let last: { rows: { seq: string; hash: string }[] };
  try {
    last = await tx.query<{ seq: string; hash: string }>(
      'SELECT seq::text,hash FROM archive_events ORDER BY seq DESC LIMIT 1',
    );
  } catch (e) {
    // Refuse the change rather than make it without a history record.
    if ((e as { code?: string }).code === '42P01')
      throw new Failure(
        503,
        'Archive changes are paused until migration 002-ledger is applied.',
      );
    throw e;
  }
  const prev = last.rows[0]?.hash ?? GENESIS;
  const event = {
    seq: String(Number(last.rows[0]?.seq ?? 0) + 1),
    kind,
    document_id: String(documentId),
    actor_id: actorId ? String(actorId) : '',
    payload,
    created_at: new Date().toISOString(),
  };
  const hash = eventHash(event, prev);
  await tx.query(
    'INSERT INTO archive_events(seq,kind,document_id,actor_id,payload,prev_hash,hash,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [
      event.seq,
      kind,
      event.document_id || null,
      event.actor_id || null,
      JSON.stringify(payload),
      prev,
      hash,
      event.created_at,
    ],
  );
  return { ...event, prev_hash: prev, hash } as LedgerEvent;
}

function eventRow(r: Record<string, any>): LedgerEvent {
  return {
    seq: String(r.seq),
    kind: r.kind,
    document_id: r.document_id == null ? '' : String(r.document_id),
    actor_id: r.actor_id == null ? '' : String(r.actor_id),
    payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
    prev_hash: r.prev_hash,
    hash: r.hash,
    created_at: r.created_at,
  };
}

/** Recent events, newest first, without the bulky document bodies. */
export async function recentEvents(db: DB, limit = 50, documentId?: string) {
  const params: any[] = [Math.min(Math.max(limit, 1), 200)];
  let where = '';
  if (documentId) {
    params.push(documentId);
    where = ' WHERE document_id=$2';
  }
  const { rows } = await db.query(
    `SELECT seq,kind,document_id,actor_id,payload->'document'->>'title' AS title,payload->'document'->>'title_np' AS title_np,prev_hash,hash,created_at FROM archive_events${where} ORDER BY seq DESC LIMIT $1`,
    params,
  );
  return rows.map((r) => ({
    seq: String(r.seq),
    kind: r.kind as EventKind,
    document_id: r.document_id == null ? '' : String(r.document_id),
    actor_id: r.actor_id == null ? '' : String(r.actor_id),
    title: r.title_np || r.title || '',
    hash: r.hash as string,
    created_at: r.created_at as string,
  }));
}

/**
 * Walk the whole chain and recompute every hash. Reads in pages so a large
 * archive does not have to fit in memory at once.
 */
export async function verifyLedger(db: DB) {
  let prev = GENESIS;
  let expectedSeq = 1;
  let count = 0;
  for (;;) {
    const { rows } = await db.query(
      'SELECT * FROM archive_events WHERE seq>=$1 ORDER BY seq LIMIT 500',
      [expectedSeq],
    );
    for (const r of rows) {
      const e = eventRow(r);
      if (Number(e.seq) !== expectedSeq)
        return { ok: false, count, head: prev, brokenAt: String(expectedSeq), reason: 'missing event' };
      if (e.prev_hash !== prev || eventHash(e, prev) !== e.hash)
        return { ok: false, count, head: prev, brokenAt: e.seq, reason: 'hash mismatch' };
      prev = e.hash;
      expectedSeq++;
      count++;
    }
    if (rows.length < 500) break;
  }
  return { ok: true, count, head: prev, brokenAt: null, reason: null };
}

/** The last recorded state of a deleted document, for recovery. */
export async function deletedSnapshot(db: DB, documentId: string) {
  const { rows } = await db.query(
    "SELECT payload FROM archive_events WHERE document_id=$1 AND kind='document.deleted' ORDER BY seq DESC LIMIT 1",
    [documentId],
  );
  if (!rows.length) return null;
  const p = eventRow({ ...rows[0], seq: 0 }).payload;
  return (p.document as Record<string, string>) ?? null;
}
