// Booting an empty archive from a pier or capsule (vision stage 6).
import { beforeAll, describe, it, expect } from 'vitest';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { database, migrate, wrapPglite, type DB } from '../src/lib/server/db';
import { handleAPI } from '../src/lib/server/api';
import {
  exportCapsule,
  exportPier,
  importCapsule,
  importPier,
} from '../src/lib/server/pier';
import { verifyJournal } from '../src/lib/server/journal';
import { readMedia } from '../src/lib/server/storage';
import { createAccount, login } from '../src/lib/server/auth';
const jars: Record<string, Map<string, string>> = {};
async function call(path: string, method = 'GET', body?: any, who = 'public') {
  const jar = (jars[who] ??= new Map());
  const request = new Request('http://localhost/api/' + path, {
    method,
    body:
      body === undefined
        ? undefined
        : body instanceof FormData
          ? body
          : JSON.stringify(body),
    headers:
      body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
  });
  const result = await handleAPI({
    request,
    url: new URL(request.url),
    params: { path: path.split('?')[0] },
    cookies: {
      get: (k: string) => jar.get(k),
      set: (k: string, v: string) => jar.set(k, v),
      delete: (k: string) => jar.delete(k),
    },
    getClientAddress: () => who,
  } as any);
  return {
    status: result.status,
    data: await result.json().catch(() => undefined),
  };
}
const PDF = '%PDF-1.4\nboot test\n%%EOF';
let temp = '';
let pier = '';
let sourceHead = '';
let deletedId = '';
async function emptyArchive(name: string): Promise<DB> {
  const db = wrapPglite(new PGlite(join(temp, name)));
  await migrate(db);
  return db;
}
beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), 'yogilib-boot-'));
  process.env.YOGILIB_DATABASE = 'pglite';
  process.env.YOGILIB_LOCAL_DB = join(temp, 'source-db');
  process.env.YOGILIB_UPLOAD_DIR = join(temp, 'source-uploads');
  const db = await database();
  for (const role of ['uploader', 'admin'])
    expect((await call('demo', 'POST', { role }, role)).status).toBe(200);
  const form = new FormData();
  form.set('title', 'Boot original');
  form.set('title_np', 'बुट प्रति');
  form.set('category', 'कागजात');
  form.set('body_html', '<p>श्री गोरखनाथ</p>');
  form.set('file', new File([PDF], 'scan.pdf'));
  const created = await call('documents', 'POST', form, 'uploader');
  expect(created.status).toBe(201);
  expect(
    (
      await call(
        'documents/' + created.data.id,
        'PUT',
        { ...created.data, title: 'Boot original, edited' },
        'admin',
      )
    ).status,
  ).toBe(200);
  const gone = new FormData();
  gone.set('title', 'Deleted before backup');
  gone.set('category', 'कागजात');
  gone.set('body_html', '<p>temporary</p>');
  const g = await call('documents', 'POST', gone, 'uploader');
  deletedId = String(g.data.id);
  expect(
    (await call('documents/' + deletedId, 'DELETE', undefined, 'admin')).status,
  ).toBe(200);
  expect((await call('journal/adopt', 'POST', {}, 'admin')).status).toBe(200);
  pier = join(temp, 'pier');
  sourceHead = (await exportPier(db, pier)).journal_head;
  expect((await verifyJournal(db)).ok).toBe(true);
});
describe('Boot from a pier', () => {
  it('rebuilds an empty archive with the same journal head', async () => {
    process.env.YOGILIB_UPLOAD_DIR = join(temp, 'mirror-uploads');
    const mirror = await emptyArchive('mirror-db');
    const r = await importPier(mirror, pier);
    expect(r.verified).toBe(true);
    expect(r.journal_head).toBe(sourceHead);
    expect(r.originals).toBe(1);
    expect(r.missing_originals).toBe(0);

    const source = await database();
    const cols =
      'id::text AS id,title,title_np,category,body_html,body_text,created_at';
    const before = await source.query(
      `SELECT ${cols} FROM documents ORDER BY id`,
    );
    const after = await mirror.query(
      `SELECT ${cols} FROM documents ORDER BY id`,
    );
    expect(after.rows).toEqual(before.rows);
    const revisions = (db: DB) =>
      db.query(
        'SELECT id::text AS id,document_id::text AS d,snapshot FROM document_revisions ORDER BY id',
      );
    expect((await revisions(mirror)).rows).toEqual(
      (await revisions(source)).rows,
    );

    const doc = (
      await mirror.query(
        "SELECT file_path,uploaded_by FROM documents WHERE title='Boot original, edited'",
      )
    ).rows[0];
    // No account survives a backup, so no uploader rights carry over.
    expect(doc.uploaded_by).toBeNull();
    expect(doc.file_path).toMatch(/^\/api\/files\/[a-f0-9]{64}\.pdf$/);
    expect((await readMedia(doc.file_path.slice(11))).toString()).toBe(PDF);

    // A deleted document stays recoverable on the mirror.
    const del = await mirror.query(
      "SELECT 1 FROM archive_journal WHERE action='delete' AND document_id=$1",
      [deletedId],
    );
    expect(del.rows.length).toBe(1);

    // New rows continue after the imported IDs.
    const max = (
      await mirror.query<{ m: string }>(
        'SELECT max(id)::text AS m FROM documents',
      )
    ).rows[0].m;
    const next = await mirror.query<{ id: string }>(
      "INSERT INTO documents(title,created_at) VALUES('after import','2026-12-08') RETURNING id::text AS id",
    );
    expect(BigInt(next.rows[0].id)).toBeGreaterThan(BigInt(max));
    await mirror.query("DELETE FROM documents WHERE title='after import'");

    // Import never touches an archive that already has content.
    await expect(importPier(mirror, pier)).rejects.toThrow(/Refusing/);
    await expect(importPier(source, pier)).rejects.toThrow(/Refusing/);
  });
  it('refuses a pier that does not verify', async () => {
    const path = join(pier, 'journal.jsonl');
    const journal = await readFile(path, 'utf8');
    await writeFile(path, journal.replace('Boot original', 'Forged'));
    const target = await emptyArchive('tampered-db');
    await expect(importPier(target, pier)).rejects.toThrow(/does not verify/);
    await writeFile(path, journal);
    expect(
      (await target.query('SELECT count(*)::int AS n FROM documents')).rows[0]
        .n,
    ).toBe(0);
  });
  it('boots from a capsule download, without originals', async () => {
    const capsule = JSON.parse(
      JSON.stringify(await exportCapsule(await database())),
    );
    const target = await emptyArchive('capsule-db');
    const r = await importCapsule(target, capsule);
    expect(r.verified).toBe(true);
    expect(r.journal_head).toBe(sourceHead);
    expect(r.originals).toBe(0);
    expect(r.missing_originals).toBe(1);
    capsule.journal[0].entry = capsule.journal[0].entry.replace(
      'create',
      'edit',
    );
    await expect(
      importCapsule(await emptyArchive('bad-capsule-db'), capsule),
    ).rejects.toThrow(/does not verify/);
    expect(await readdir(join(temp, 'mirror-uploads'))).toHaveLength(1);
  });
});
describe('Console accounts', () => {
  it('creates an account with a one-time password', async () => {
    const db = await emptyArchive('accounts-db');
    const password = await createAccount(db, 'keeper@example.org', 'admin');
    expect(password.length).toBeGreaterThanOrEqual(20);
    expect((await login(db, 'keeper@example.org', password))?.role).toBe(
      'admin',
    );
    await expect(
      createAccount(db, 'keeper@example.org', 'admin'),
    ).rejects.toThrow(/already exists/);
    await expect(createAccount(db, 'x@example.org', 'owner')).rejects.toThrow(
      /Role/,
    );
    await expect(createAccount(db, 'not-an-email', 'viewer')).rejects.toThrow(
      /e-mail/,
    );
  });
});
