import { beforeAll, describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { database, openHome } from '../src/lib/server/db';
import { exportCapsule, exportPier } from '../src/lib/server/pier';
import { pinnedDocument, verifyJournal } from '../src/lib/server/journal';
import {
  deleteDocument,
  saveDocument,
  version,
} from '../src/lib/server/archive';
import {
  BootError,
  bootArchive,
  readCapsule,
  readSource,
} from '../src/lib/server/boot';
import { readMedia, removeMedia } from '../src/lib/server/storage';
import type { User } from '../src/lib/types';

const admin: User = { id: '1', email: 'admin@test.invalid', role: 'admin' };
const pdf = Buffer.from('%PDF-1.4\n% boot test\n%%EOF');
let temp = '';
let pier = '';
let capsule: any;
let sourceHead = '';
let keptId = '';

beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), 'yogilib-boot-'));
  process.env.YOGILIB_DATABASE = 'pglite';
  process.env.YOGILIB_LOCAL_DB = join(temp, 'source');
  process.env.YOGILIB_UPLOAD_DIR = join(temp, 'source-uploads');
  const db = await database();
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(process.env.YOGILIB_UPLOAD_DIR, { recursive: true });
  await writeFile(join(process.env.YOGILIB_UPLOAD_DIR, 'scan.pdf'), pdf);
  const kept = await saveDocument(
    db,
    {
      title: 'Boot original',
      title_np: 'बुट मूल प्रति',
      category: 'कागजात',
      body_html: '<p>नेपाली पाठ — original text</p>',
      file_path: '/api/files/scan.pdf',
    },
    admin,
  );
  keptId = kept.id;
  await saveDocument(
    db,
    { ...kept, title: 'Boot original, edited' },
    admin,
    kept.id,
  );
  const gone = await saveDocument(
    db,
    {
      title: 'Deleted before export',
      category: 'कागजात',
      body_html: '<p>x</p>',
    },
    admin,
  );
  await deleteDocument(db, gone.id, admin);
  pier = join(temp, 'pier');
  await exportPier(db, pier);
  capsule = await exportCapsule(db);
  sourceHead = (await verifyJournal(db)).head;
});

describe('Booting from a pier', () => {
  it('reproduces the archive, its history and its originals', async () => {
    process.env.YOGILIB_UPLOAD_DIR = join(temp, 'home', 'originals');
    const db = await openHome(join(temp, 'home', 'pg'));
    const r = await bootArchive(db, await readSource(pier));
    expect(r.kind).toBe('pier');
    expect(r.originals).toBe(1);
    expect(r.journal_head).toBe(sourceHead);

    const v = await verifyJournal(db);
    expect(v.ok).toBe(true);
    expect(v.head).toBe(sourceHead);

    const row = (
      await db.query('SELECT * FROM documents WHERE id=$1', [keptId])
    ).rows[0];
    expect(row.title).toBe('Boot original, edited');
    expect(row.title_np).toBe('बुट मूल प्रति');
    expect(row.body_html).toContain('नेपाली पाठ');
    expect(row.uploaded_by).toBeNull();
    const sha = createHash('sha256').update(pdf).digest('hex');
    expect(row.file_path).toBe(`/api/files/${sha}.pdf`);
    expect((await readMedia(`${sha}.pdf`)).equals(pdf)).toBe(true);
    expect(
      (await db.query('SELECT 1 FROM document_revisions')).rows.length,
    ).toBe(r.revisions);

    // The deleted document stays recoverable from the imported journal.
    const deleted = await db.query(
      "SELECT 1 FROM archive_journal WHERE action='delete'",
    );
    expect(deleted.rows.length).toBe(1);

    // New work continues the same chain and gets fresh IDs.
    const next = await saveDocument(
      db,
      { title: 'After boot', category: 'कागजात', body_html: '<p>नयाँ</p>' },
      admin,
    );
    expect(BigInt(next.id)).toBeGreaterThan(BigInt(keptId));
    const after = await verifyJournal(db);
    expect(after.ok).toBe(true);
    expect(after.count).toBe(v.count + 1);

    // Content-addressed originals are shared and never removed on delete.
    await removeMedia(row.file_path);
    expect(await readdir(join(temp, 'home', 'originals'))).toContain(
      `${sha}.pdf`,
    );
  });

  it('refuses to import into an archive that is not empty', async () => {
    const db = await openHome(join(temp, 'home', 'pg'));
    await expect(bootArchive(db, await readSource(pier))).rejects.toThrow(
      /not empty/,
    );
  });

  it('refuses a damaged pier before touching the database', async () => {
    const { writeFile } = await import('node:fs/promises');
    const path = join(pier, 'documents.jsonl');
    const text = await readFile(path, 'utf8');
    await writeFile(path, text.replace('Boot original', 'Forged original'));
    await expect(readSource(pier)).rejects.toBeInstanceOf(BootError);
    await writeFile(path, text);
  });
});

describe('Booting from a capsule', () => {
  it('imports documents and journal without originals', async () => {
    process.env.YOGILIB_UPLOAD_DIR = join(temp, 'capsule-home', 'originals');
    const db = await openHome(join(temp, 'capsule-home', 'pg'));
    const r = await bootArchive(db, readCapsule(capsule));
    expect(r.originals).toBe(0);
    expect(r.without_original).toBe(1);
    expect((await verifyJournal(db)).head).toBe(sourceHead);
    const row = (
      await db.query('SELECT * FROM documents WHERE id=$1', [keptId])
    ).rows[0];
    expect(row.file_path).toBe('');
    expect(version(row)).toBe(
      version(capsule.documents.find((d: any) => d.id === keptId)),
    );
  });

  it('refuses a capsule whose documents differ from its journal', async () => {
    const forged = structuredClone(capsule);
    forged.documents.find((d: any) => d.id === keptId).body_html =
      '<p>rewritten</p>';
    expect(() => readCapsule(forged)).toThrow(/differs from its journal/);
  });

  it('rolls back when replay does not match, leaving the target empty', async () => {
    const db = await openHome(join(temp, 'rollback', 'pg'));
    // Bypass the capsule check to reach the replay inside the transaction.
    const forged = structuredClone(capsule);
    forged.documents.find((d: any) => d.id === keptId).title = 'Forged';
    await expect(
      bootArchive(db, {
        kind: 'capsule',
        documents: forged.documents,
        revisions: forged.revisions,
        journal: forged.journal,
        journal_head: forged.journal_head,
      }),
    ).rejects.toThrow(/does not reproduce/);
    expect((await db.query('SELECT 1 FROM documents')).rows.length).toBe(0);
    expect((await db.query('SELECT 1 FROM archive_journal')).rows.length).toBe(
      0,
    );
  });
});

describe('Citations pinned to a version', () => {
  it('serves the exact earlier text from the journal', async () => {
    const db = await openHome(join(temp, 'capsule-home', 'pg'));
    const created = capsule.journal.find(
      (x: any) => x.action === 'create' && x.document_id === keptId,
    );
    const first = JSON.parse(created.entry).summary.version;
    const old = await pinnedDocument(db, keptId, first);
    expect(old.pinned.current).toBe(false);
    expect(old.doc.title).toBe('Boot original');
    expect(old.doc.title_np).toBe('बुट मूल प्रति');
    expect(old.doc.version).toBe(first);
    expect(old.pinned.at).toBe(JSON.parse(created.entry).at);

    const live = (
      await db.query('SELECT * FROM documents WHERE id=$1', [keptId])
    ).rows[0];
    const now = await pinnedDocument(db, keptId, version(live));
    expect(now.pinned.current).toBe(true);
    expect(now.doc.title).toBe('Boot original, edited');

    await expect(pinnedDocument(db, keptId, 'f'.repeat(24))).rejects.toThrow(
      /not in the archive journal/,
    );
    await expect(pinnedDocument(db, keptId, 'nope')).rejects.toThrow(
      /Version not found/,
    );
    // Deleted works are not served at any version.
    const deleted = capsule.journal.find((x: any) => x.action === 'delete');
    const lastVersion = JSON.parse(deleted.entry).summary.version;
    await expect(
      pinnedDocument(db, deleted.document_id, lastVersion),
    ).rejects.toThrow(/not found/);
  });
});
