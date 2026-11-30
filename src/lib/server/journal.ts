// The archive journal: an append-only record of every change to the archive.
//
// Borrowed from Urbit's event log: the current `documents` table is a cache that
// could be rebuilt from history, and history is never rewritten. Deletes keep a
// full snapshot here, so a deleted document's text and metadata can be recovered.
import type { DB } from './db';
import type { User } from '../types';
import { Failure, fields, documentRow } from './archive';

export type EventKind = 'create' | 'edit' | 'restore' | 'delete' | 'recover';
export type ArchiveEvent = {
  id: string;
  at: string;
  actor_id: string;
  actor_email: string;
  kind: EventKind;
  document_id: string;
  title: string;
  recovered: boolean;
};

export async function record(
  tx: DB,
  kind: EventKind,
  user: User | null,
  documentId: string | number,
  snapshot: Record<string, any> | null,
) {
  await tx.query(
    'INSERT INTO archive_events(actor_id,kind,document_id,snapshot) VALUES($1,$2,$3,$4)',
    [
      user?.id ?? null,
      kind,
      documentId,
      snapshot ? JSON.stringify(snapshot) : null,
    ],
  );
}

/** Newest first, 50 at a time. Snapshots are omitted; titles are shown instead. */
export async function listEvents(db: DB, before?: string) {
  if (before !== undefined && !/^\d+$/.test(before))
    throw new Failure(400, 'Invalid page');
  const { rows } = await db.query(
    `SELECT e.id::text, e.at, COALESCE(e.actor_id::text,'') AS actor_id,
            COALESCE(u.email,'') AS actor_email, e.kind,
            COALESCE(e.document_id::text,'') AS document_id,
            COALESCE(e.snapshot->>'title','') AS title,
            (e.kind='delete' AND EXISTS(SELECT 1 FROM documents d WHERE d.id=e.document_id)) AS recovered
       FROM archive_events e LEFT JOIN users u ON u.id=e.actor_id
      ${before ? 'WHERE e.id < $1' : ''}
      ORDER BY e.id DESC LIMIT 50`,
    before ? [before] : [],
  );
  return rows as ArchiveEvent[];
}

/**
 * Put a deleted document back under its original id, from the snapshot taken
 * when it was deleted. Original files are removed on delete, so the recovered
 * document has no attachment.
 */
export async function recoverDocument(db: DB, eventId: string, user: User) {
  if (user.role !== 'admin') throw new Failure(403, 'Forbidden');
  if (!/^\d+$/.test(eventId)) throw new Failure(404, 'Event not found');
  return db.transaction(async (tx) => {
    const r = await tx.query(
      "SELECT document_id, snapshot FROM archive_events WHERE id=$1 AND kind='delete'",
      [eventId],
    );
    if (!r.rows.length || !r.rows[0].snapshot)
      throw new Failure(404, 'Event not found');
    const { document_id: id, snapshot: s } = r.rows[0];
    const exists = await tx.query('SELECT 1 FROM documents WHERE id=$1', [id]);
    if (exists.rows.length)
      throw new Failure(409, 'This document already exists.');
    const keys = ['id', ...fields, 'uploaded_by', 'created_at', 'file_path'];
    const values = [
      id,
      ...fields.map((k) => s[k] ?? ''),
      s.uploaded_by || null,
      s.created_at || new Date().toISOString(),
      '',
    ];
    const inserted = await tx.query(
      `INSERT INTO documents(${keys.join(',')}) VALUES(${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`,
      values,
    );
    // Keep the id sequence ahead of any id we put back by hand.
    await tx.query(
      "SELECT setval(pg_get_serial_sequence('documents','id'), GREATEST((SELECT MAX(id) FROM documents), 1))",
    );
    await record(tx, 'recover', user, id, inserted.rows[0]);
    return documentRow(inserted.rows[0]);
  });
}

/**
 * A portable copy of the shared archive: documents and the full journal.
 * Excludes accounts, password hashes, sessions, private notes and reading
 * positions, which belong to readers rather than to the archive.
 */
export async function exportArchive(db: DB) {
  const documents = await db.query('SELECT * FROM documents ORDER BY id');
  const events = await db.query(
    'SELECT id::text, at, actor_id::text, kind, document_id::text, snapshot FROM archive_events ORDER BY id',
  );
  return {
    format: 'yogilib-archive',
    version: 1,
    exported_at: new Date().toISOString(),
    documents: documents.rows.map((d) => ({ ...d, id: String(d.id) })),
    events: events.rows,
  };
}
