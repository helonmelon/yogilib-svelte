// The archive ledger: an append-only, hash-chained log of every change to a
// public archive document. Borrowed from Urbit's Arvo, where a ship's state is
// a pure function of its event log: here the documents table is a cache that
// can be replayed and checked from archive_events alone.
//
// Each event stores the document's complete state after the change (or its
// last state, for a deletion), so a deleted document is never truly lost.
// Private notes and reading positions are deliberately kept out of it.
import { createHash } from 'node:crypto';
import type { DB } from './db';
import { fields } from './archive';

export type EventKind =
  | 'document.create'
  | 'document.update'
  | 'document.restore'
  | 'document.delete'
  | 'document.import';
export type DocumentState = Record<string, string>;
export type LedgerEvent = {
  seq: string;
  kind: EventKind;
  document_id: string;
  actor_id: string;
  payload: DocumentState;
  at: string;
  prev_hash: string;
  hash: string;
};

export const GENESIS = '0'.repeat(64);

/** JSON with object keys sorted at every level, so hashes don't depend on key order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value as object)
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

export function documentState(row: Record<string, any>): DocumentState {
  const state: DocumentState = {};
  // archive.ts imports this module, so read `fields` at call time, not load time.
  for (const k of [...fields, 'file_path', 'uploaded_by', 'created_at'])
    state[k] = String(row[k] ?? '');
  return state;
}

export function eventHash(
  prev: string,
  e: Pick<LedgerEvent, 'kind' | 'document_id' | 'actor_id' | 'payload' | 'at'>,
) {
  return createHash('sha256')
    .update(prev)
    .update('\n')
    .update(
      canonical({
        kind: e.kind,
        document_id: String(e.document_id),
        actor_id: String(e.actor_id ?? ''),
        payload: e.payload,
        at: e.at,
      }),
    )
    .digest('hex');
}

/**
 * Append one event. Must run inside the same transaction as the change it
 * records, so the change and its event commit or roll back together.
 */
export async function appendEvent(
  tx: DB,
  kind: EventKind,
  row: Record<string, any>,
  actorId: string | null,
) {
  // Serialize appends so two writers can't both chain onto the same head.
  await tx.query('LOCK TABLE archive_events IN EXCLUSIVE MODE');
  const head = await tx.query<{ hash: string }>(
    'SELECT hash FROM archive_events ORDER BY seq DESC LIMIT 1',
  );
  const prev = head.rows[0]?.hash ?? GENESIS;
  const event = {
    kind,
    document_id: String(row.id),
    actor_id: actorId ? String(actorId) : '',
    payload: documentState(row),
    at: new Date().toISOString(),
  };
  const hash = eventHash(prev, event);
  await tx.query(
    'INSERT INTO archive_events(kind,document_id,actor_id,payload,at,prev_hash,hash) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [
      kind,
      event.document_id,
      event.actor_id || null,
      JSON.stringify(event.payload),
      event.at,
      prev,
      hash,
    ],
  );
  return hash;
}

function eventRow(r: Record<string, any>): LedgerEvent {
  return {
    seq: String(r.seq),
    kind: r.kind,
    document_id: String(r.document_id),
    actor_id: r.actor_id == null ? '' : String(r.actor_id),
    payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
    at: r.at,
    prev_hash: r.prev_hash,
    hash: r.hash,
  };
}

/** Walk the whole log in order, a page at a time, without loading it all at once. */
export async function* events(db: DB, pageSize = 200) {
  let after = '0';
  while (true) {
    const { rows } = await db.query(
      'SELECT * FROM archive_events WHERE seq > $1 ORDER BY seq LIMIT $2',
      [after, pageSize],
    );
    if (!rows.length) return;
    for (const r of rows) yield eventRow(r);
    after = String(rows[rows.length - 1].seq);
  }
}

export async function recentEvents(db: DB, limit = 50) {
  const { rows } = await db.query(
    "SELECT seq,kind,document_id,actor_id,at,hash,payload->>'title' AS title FROM archive_events ORDER BY seq DESC LIMIT $1",
    [limit],
  );
  return rows.map((r) => ({
    seq: String(r.seq),
    kind: r.kind as EventKind,
    document_id: String(r.document_id),
    actor_id: r.actor_id == null ? '' : String(r.actor_id),
    at: r.at as string,
    hash: r.hash as string,
    title: (r.title as string) ?? '',
  }));
}

/** The latest recorded state of each document, replayed from the log. */
export async function replay(db: DB) {
  const state = new Map<string, DocumentState | null>();
  for await (const e of events(db))
    state.set(e.document_id, e.kind === 'document.delete' ? null : e.payload);
  return state;
}

export type Verification = {
  ok: boolean;
  events: number;
  head: string;
  documents: number;
  unsealed: number;
  problems: string[];
};

/**
 * Check the log end to end: every hash links to the one before it, and the
 * documents table matches what replaying the log produces. Documents created
 * before the ledger existed are counted as unsealed until imported.
 */
export async function verifyLedger(db: DB): Promise<Verification> {
  const problems: string[] = [];
  const note = (p: string) => problems.length < 20 && problems.push(p);
  const state = new Map<string, DocumentState | null>();
  let prev = GENESIS;
  let count = 0;
  for await (const e of events(db)) {
    count++;
    if (e.prev_hash !== prev)
      note(`Event ${e.seq} does not link to the event before it.`);
    if (eventHash(e.prev_hash, e) !== e.hash)
      note(`Event ${e.seq} was altered after it was written.`);
    prev = e.hash;
    state.set(e.document_id, e.kind === 'document.delete' ? null : e.payload);
  }
  const live = new Set<string>();
  let unsealed = 0;
  let after = '0';
  while (true) {
    const { rows } = await db.query(
      'SELECT * FROM documents WHERE id > $1 ORDER BY id LIMIT 200',
      [after],
    );
    if (!rows.length) break;
    for (const row of rows) {
      const id = String(row.id);
      live.add(id);
      if (!state.has(id)) {
        unsealed++;
        continue;
      }
      const recorded = state.get(id);
      if (!recorded)
        note(`Document ${id} exists but the ledger records it as deleted.`);
      else if (canonical(recorded) !== canonical(documentState(row)))
        note(`Document ${id} differs from its last recorded state.`);
    }
    after = String(rows[rows.length - 1].id);
  }
  for (const [id, recorded] of state)
    if (recorded && !live.has(id))
      note(`Document ${id} is missing but the ledger has no deletion for it.`);
  return {
    ok: problems.length === 0,
    events: count,
    head: prev,
    documents: live.size,
    unsealed,
    problems,
  };
}

/** Record an import event for every document that has no ledger history yet. */
export async function sealExisting(db: DB, actorId: string) {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query(
      'SELECT d.* FROM documents d WHERE NOT EXISTS (SELECT 1 FROM archive_events e WHERE e.document_id=d.id) ORDER BY d.id',
    );
    for (const row of rows)
      await appendEvent(tx, 'document.import', row, actorId);
    return rows.length;
  });
}

/** The whole log as newline-delimited JSON, streamed a page at a time. */
export function exportLedger(db: DB) {
  const iterator = events(db);
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else
        controller.enqueue(encoder.encode(JSON.stringify(next.value) + '\n'));
    },
    async cancel() {
      await iterator.return(undefined);
    },
  });
}
