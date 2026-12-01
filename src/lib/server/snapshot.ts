import { createHash } from 'node:crypto';
import type { DB } from './db';
import { fields } from './archive';

// A portable, self-verifying copy of the shared archive.
// Like an Urbit pier, the snapshot should be enough to stand the archive up
// again on another machine: every record carries a content hash and the
// bundle carries a root hash over all of them, so silent corruption is
// detectable without trusting the server that produced it.
//
// Deliberately excluded: accounts, password hashes, sessions, private notes
// and reading positions. Those belong to people, not to the archive.
// Original attachments are referenced by path, not embedded.

export const SNAPSHOT_FORMAT = 'yogilib-snapshot';
export const SNAPSHOT_VERSION = 1;

const documentKeys = [
  'id',
  ...fields,
  'file_path',
  'uploaded_by',
  'created_at',
] as const;

export type SnapshotDocument = Record<(typeof documentKeys)[number], string> & {
  hash: string;
};
export interface SnapshotRevision {
  id: string;
  document_id: string;
  created_at: string;
  snapshot: Record<string, unknown>;
  hash: string;
}
export interface Snapshot {
  format: typeof SNAPSHOT_FORMAT;
  version: typeof SNAPSHOT_VERSION;
  created_at: string;
  counts: { documents: number; revisions: number };
  root: string;
  documents: SnapshotDocument[];
  revisions: SnapshotRevision[];
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

// Stable serialization: object keys sorted so the same data always hashes
// the same, regardless of the order PostgreSQL returned columns in.
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const o = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(o[k]))
      .join(',') +
    '}'
  );
}

const withoutHash = <T extends { hash: string }>({ hash: _, ...rest }: T) =>
  rest;
export const recordHash = (record: Record<string, unknown>) =>
  sha256(canonical(record));
export const rootHash = (docs: { hash: string }[], revs: { hash: string }[]) =>
  sha256(
    ['d', ...docs.map((d) => d.hash), 'r', ...revs.map((r) => r.hash)].join(
      '\n',
    ),
  );

const text = (v: unknown) =>
  v instanceof Date ? v.toISOString() : String(v ?? '');

export async function exportSnapshot(
  db: DB,
  now = new Date(),
): Promise<Snapshot> {
  // Read both tables in one transaction so the copy is internally consistent.
  const { docs, revs } = await db.transaction(async (tx) => ({
    docs: (await tx.query('SELECT * FROM documents ORDER BY id')).rows,
    revs: (
      await tx.query(
        'SELECT id,document_id,created_at,snapshot FROM document_revisions ORDER BY id',
      )
    ).rows,
  }));
  // Stored HTML is exported exactly as saved (not sanitized) so the archive
  // material is preserved byte-for-byte.
  const documents = docs.map((row) => {
    const d = Object.fromEntries(documentKeys.map((k) => [k, text(row[k])]));
    return { ...d, hash: recordHash(d) } as SnapshotDocument;
  });
  const revisions = revs.map((row) => {
    const snapshot =
      typeof row.snapshot === 'string'
        ? JSON.parse(row.snapshot)
        : row.snapshot;
    const r = {
      id: text(row.id),
      document_id: text(row.document_id),
      created_at: text(row.created_at),
      snapshot,
    };
    return { ...r, hash: recordHash(r) };
  });
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    created_at: now.toISOString(),
    counts: { documents: documents.length, revisions: revisions.length },
    root: rootHash(documents, revisions),
    documents,
    revisions,
  };
}

export function verifySnapshot(input: unknown): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const s = input as Partial<Snapshot> | null;
  if (!s || typeof s !== 'object')
    return { ok: false, errors: ['Not a snapshot object'] };
  if (s.format !== SNAPSHOT_FORMAT) errors.push('Unknown format');
  if (s.version !== SNAPSHOT_VERSION)
    errors.push(`Unsupported version ${String(s.version)}`);
  if (!Array.isArray(s.documents) || !Array.isArray(s.revisions))
    return { ok: false, errors: [...errors, 'Missing documents or revisions'] };
  const ids = new Set<string>();
  for (const d of s.documents) {
    if (!d || typeof d !== 'object') {
      errors.push('Malformed document record');
      continue;
    }
    if (ids.has(d.id)) errors.push(`Duplicate document ${d.id}`);
    ids.add(d.id);
    if (recordHash(withoutHash(d)) !== d.hash)
      errors.push(`Document ${d.id} does not match its hash`);
  }
  for (const r of s.revisions) {
    if (!r || typeof r !== 'object') {
      errors.push('Malformed revision record');
      continue;
    }
    if (recordHash(withoutHash(r)) !== r.hash)
      errors.push(`Revision ${r.id} does not match its hash`);
  }
  if (
    s.counts?.documents !== s.documents.length ||
    s.counts?.revisions !== s.revisions.length
  )
    errors.push('Record counts do not match');
  if (rootHash(s.documents, s.revisions) !== s.root)
    errors.push('Root hash does not match');
  return { ok: errors.length === 0, errors };
}
