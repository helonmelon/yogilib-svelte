import type { DB } from './db';
import { documentRow } from './archive';
import { verifyChronicle } from './chronicle';

/**
 * A self-describing snapshot of the public archive: documents, their revision history
 * and the chronicle head that proves which history the snapshot belongs to.
 *
 * Accounts, password hashes, sessions, private notes and reading positions are never
 * exported. Original files are listed by path only; copy them from storage separately.
 */
export async function exportArchive(db: DB) {
  const documents = await db.query('SELECT * FROM documents ORDER BY id');
  const revisions = await db.query(
    'SELECT id::text,document_id::text,created_at,snapshot FROM document_revisions ORDER BY id',
  );
  const chronicle = await verifyChronicle(db);
  return {
    format: 'yogilib-archive',
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    chronicle: {
      head: chronicle.head,
      count: chronicle.count,
      ok: chronicle.ok,
    },
    documents: documents.rows.map(documentRow),
    revisions: revisions.rows.map((r) => ({
      ...r,
      snapshot: documentRow(r.snapshot),
    })),
    originals: documents.rows.map((d) => d.file_path as string).filter(Boolean),
  };
}
