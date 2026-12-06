// Append-only, hash-chained archive event log.
//
// Borrowed from Urbit's design: the archive's state should be a pure function
// of its event log. Every change is appended as an immutable event whose hash
// commits to the previous event, so the history is tamper-evident and the
// document table can be rebuilt (replayed) from the log alone. See
// docs/vision.md.
import { createHash } from 'node:crypto';
import type { DB } from './db';
import { fields, version } from './archive';

export type EventKind = 'create' | 'edit' | 'restore' | 'delete' | 'adopt';
export type DocState = Record<string, string>;
export type LedgerEvent = {
  seq: string;
  at: string;
  kind: EventKind;
  document_id: string | null;
  actor_id: string | null;
  payload: { doc: DocState };
  prev_hash: string;
  hash: string;
};

export const GENESIS = '0'.repeat(64);
const LOCK = 7340117; // advisory lock id serialising appends
// A function, not a constant: archive.ts and this module import each other.
const keys = () => [...fields, 'file_path', 'created_at', 'uploaded_by'];

/** JSON with recursively sorted keys, so hashes survive JSONB round trips. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical((value as any)[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value ?? null);
}

const id = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function docState(row: Record<string, any>): DocState {
  const d: DocState = {};
  for (const k of keys()) d[k] = String(row[k] ?? '');
  return d;
}

export function eventHash(
  prev: string,
  e: Pick<LedgerEvent, 'at' | 'kind' | 'document_id' | 'actor_id' | 'payload'>,
) {
  return createHash('sha256')
    .update(
      prev +
        '\n' +
        canonical({
          at: e.at,
          kind: e.kind,
          document_id: id(e.document_id),
          actor_id: id(e.actor_id),
          payload: e.payload,
        }),
    )
    .digest('hex');
}

// External databases may not have migration 002 yet. Saving must keep
// working there, so the ledger switches itself off until it is migrated.
const enabledCache = new WeakMap<object, Promise<boolean>>();
export function ledgerEnabled(db: DB, key: object = db) {
  let p = enabledCache.get(key);
  if (!p) {
    p = db
      .query<{ t: string | null }>(
        "SELECT to_regclass('archive_events')::text AS t",
      )
      .then((r) => Boolean(r.rows[0]?.t))
      .catch(() => false);
    enabledCache.set(key, p);
    // Re-check after a migration instead of caching "disabled" forever.
    p.then((on) => on || enabledCache.delete(key));
  }
  return p;
}

/** Append one event inside the caller's transaction. */
export async function appendEvent(
  tx: DB,
  kind: EventKind,
  row: Record<string, any>,
  actorId: string | null,
  root: DB = tx,
) {
  if (!(await ledgerEnabled(tx, root))) return null;
  await tx.query('SELECT pg_advisory_xact_lock($1)', [LOCK]);
  const last = await tx.query<{ hash: string }>(
    'SELECT hash FROM archive_events ORDER BY seq DESC LIMIT 1',
  );
  const prev = last.rows[0]?.hash ?? GENESIS;
  const e = {
    at: new Date().toISOString(),
    kind,
    document_id: id(row.id),
    actor_id: id(actorId),
    payload: { doc: docState(row) },
  };
  const hash = eventHash(prev, e);
  await tx.query(
    'INSERT INTO archive_events(at,kind,document_id,actor_id,payload,prev_hash,hash) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [
      e.at,
      kind,
      e.document_id,
      e.actor_id,
      JSON.stringify(e.payload),
      prev,
      hash,
    ],
  );
  return hash;
}

async function* allEvents(db: DB) {
  let after = '0';
  while (true) {
    const { rows } = await db.query<LedgerEvent>(
      'SELECT seq::text,at,kind,document_id::text,actor_id::text,payload,prev_hash,hash FROM archive_events WHERE seq>$1 ORDER BY seq LIMIT 500',
      [after],
    );
    if (!rows.length) return;
    for (const r of rows) yield r;
    after = rows[rows.length - 1].seq;
  }
}

export async function listEvents(db: DB, after = 0, limit = 100) {
  if (!(await ledgerEnabled(db))) return { enabled: false, events: [] };
  const { rows } = await db.query<LedgerEvent>(
    'SELECT seq::text,at,kind,document_id::text,actor_id::text,payload,prev_hash,hash FROM archive_events WHERE seq>$1 ORDER BY seq LIMIT $2',
    [after, Math.min(Math.max(limit, 1), 500)],
  );
  return {
    enabled: true,
    events: rows.map(({ payload, ...e }) => ({
      ...e,
      title: payload?.doc?.title ?? '',
      version: payload?.doc ? version(payload.doc) : '',
    })),
  };
}

/**
 * Walk the chain from genesis, recompute every hash, and replay the log into
 * document states. Then compare the replayed archive with the live table.
 */
export async function verifyLedger(db: DB) {
  if (!(await ledgerEnabled(db))) return { enabled: false as const };
  let prev = GENESIS;
  let count = 0;
  let broken: string | null = null;
  const state = new Map<string, DocState>();
  for await (const e of allEvents(db)) {
    count++;
    if (!broken && (e.prev_hash !== prev || eventHash(prev, e) !== e.hash))
      broken = e.seq;
    prev = e.hash;
    if (!e.document_id) continue;
    if (e.kind === 'delete') state.delete(e.document_id);
    else state.set(e.document_id, e.payload.doc);
  }
  const live = await db.query(
    `SELECT id::text AS id,${keys().join(',')} FROM documents ORDER BY id`,
  );
  const mismatched: string[] = [];
  const unlogged: string[] = [];
  let matched = 0;
  for (const row of live.rows) {
    const logged = state.get(row.id);
    state.delete(row.id);
    if (!logged) unlogged.push(row.id);
    else if (
      version(logged) !== version(row) ||
      logged.file_path !== String(row.file_path ?? '')
    )
      mismatched.push(row.id);
    else matched++;
  }
  return {
    enabled: true as const,
    ok: !broken && !mismatched.length && state.size === 0,
    count,
    head: prev,
    broken_at: broken,
    matched,
    mismatched,
    unlogged,
    // Present in the log but missing from the table without a delete event.
    missing: [...state.keys()],
  };
}

/** Record existing, never-logged documents so the log covers the archive. */
export async function adoptUnlogged(db: DB, actorId: string) {
  if (!(await ledgerEnabled(db))) return { enabled: false, adopted: 0 };
  return db.transaction(async (tx) => {
    const { rows } = await tx.query(
      'SELECT * FROM documents d WHERE NOT EXISTS (SELECT 1 FROM archive_events e WHERE e.document_id=d.id) ORDER BY id',
    );
    for (const row of rows) await appendEvent(tx, 'adopt', row, actorId, db);
    return { enabled: true, adopted: rows.length };
  });
}

/**
 * A portable, self-describing snapshot of the public archive ("capsule").
 * Private data (accounts, password hashes, sessions, notes, reading progress)
 * is deliberately excluded. Original files are referenced by path only.
 */
export async function exportCapsule(db: DB) {
  const documents = await db.query(
    `SELECT id::text AS id,${keys().join(',')} FROM documents ORDER BY id`,
  );
  const revisions = await db.query(
    'SELECT id::text,document_id::text,snapshot,created_at::text FROM document_revisions ORDER BY id',
  );
  const enabled = await ledgerEnabled(db);
  const events: LedgerEvent[] = [];
  if (enabled) for await (const e of allEvents(db)) events.push(e);
  return {
    format: 'yogilib-capsule/1',
    exported_at: new Date().toISOString(),
    ledger: {
      enabled,
      genesis: GENESIS,
      head: events.at(-1)?.hash ?? GENESIS,
      count: events.length,
    },
    documents: documents.rows.map((r) => ({
      id: r.id,
      version: version(r),
      ...docState(r),
    })),
    revisions: revisions.rows,
    events,
  };
}
