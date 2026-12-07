import { beforeAll, describe, it, expect } from 'vitest';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { database, migrate, wrapPglite } from '../src/lib/server/db';
import { handleAPI } from '../src/lib/server/api';
import {
  bootFromCapsule,
  bootFromPier,
  exportCapsule,
  exportPier,
} from '../src/lib/server/pier';
import { verifyJournal } from '../src/lib/server/journal';
import { putAddressed, removeMedia } from '../src/lib/server/storage';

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
const emptyArchive = async () => {
  const db = wrapPglite(new PGlite());
  await migrate(db);
  return db;
};

let temp = '';
let pier = '';
beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), 'yogilib-boot-'));
  process.env.YOGILIB_DATABASE = 'pglite';
  process.env.YOGILIB_LOCAL_DB = join(temp, 'db');
  process.env.YOGILIB_UPLOAD_DIR = join(temp, 'uploads');
  await database();
  for (const role of ['uploader', 'admin'])
    expect((await call('demo', 'POST', { role }, role)).status).toBe(200);
  expect((await call('journal/adopt', 'POST', {}, 'admin')).status).toBe(200);
  const form = new FormData();
  form.set('title', 'Boot original');
  form.set('title_np', 'पुरानो पत्र');
  form.set('category', 'कागजात');
  form.set('body_html', '<p>देवनागरी पाठ</p>');
  form.set('file', new File(['%PDF-1.4\n%%EOF'], 'scan.pdf'));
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
  const doomed = await call(
    'documents',
    'POST',
    { title: 'Deleted later', category: 'कागजात', body_html: '<p>x</p>' },
    'uploader',
  );
  expect(
    (await call('documents/' + doomed.data.id, 'DELETE', undefined, 'admin'))
      .status,
  ).toBe(200);
  pier = join(temp, 'pier');
  await exportPier(await database(), pier);
});

describe('Booting an archive from a pier', () => {
  it('reproduces documents, history and the journal head exactly', async () => {
    const source = await verifyJournal(await database());
    const target = await emptyArchive();
    const stored = new Map<string, Buffer>();
    const r = await bootFromPier(target, pier, {
      put: async (sha, ext, bytes) => {
        stored.set(sha + ext, bytes);
        return '/api/files/' + sha + ext;
      },
    });
    expect(r.head).toBe(source.head);
    expect(r.originals).toBe(1);
    const v = await verifyJournal(target);
    expect(v.ok).toBe(true);
    expect(v.head).toBe(source.head);
    expect(v.count).toBe(source.count);
    const doc = (
      await target.query(
        "SELECT * FROM documents WHERE title='Boot original, edited'",
      )
    ).rows[0];
    expect(doc.title_np).toBe('पुरानो पत्र');
    expect(doc.body_html).toContain('देवनागरी पाठ');
    expect(doc.uploaded_by).toBeNull();
    // The original is now content-addressed.
    expect(doc.file_path).toMatch(/^\/api\/files\/[a-f0-9]{64}\.pdf$/);
    expect(stored.get(doc.file_path.slice(11))?.toString()).toContain('%PDF');
    // Permanent IDs are kept, and new IDs continue after them.
    const ids = (await target.query('SELECT id::text FROM documents')).rows;
    const live = (
      await (await database()).query('SELECT id::text FROM documents')
    ).rows;
    expect(ids.map((x) => x.id).sort()).toEqual(live.map((x) => x.id).sort());
    const next = await target.query(
      "INSERT INTO documents(title,created_at) VALUES('new','2026-12-07') RETURNING id::text",
    );
    expect(Number(next.rows[0].id)).toBeGreaterThan(
      Math.max(...ids.map((x) => Number(x.id))),
    );
    // The deleted document is still recoverable from the imported journal.
    const recoverable = await target.query(
      "SELECT 1 FROM archive_journal WHERE action='delete' AND entry LIKE '%Deleted later%'",
    );
    expect(recoverable.rows.length).toBe(1);
    // No accounts are carried over.
    expect((await target.query('SELECT 1 FROM users')).rows.length).toBe(0);
  });

  it('refuses to overwrite an archive that already holds data', async () => {
    await expect(
      bootFromPier(await database(), pier, { put: async () => '' }),
    ).rejects.toThrow(/already holds archive data/);
  });

  it('refuses a pier that does not verify and leaves the target empty', async () => {
    const path = join(pier, 'journal.jsonl');
    const journal = await readFile(path, 'utf8');
    await writeFile(path, journal.replace('Boot original', 'Forged'));
    const target = await emptyArchive();
    await expect(
      bootFromPier(target, pier, { put: async () => '' }),
    ).rejects.toThrow(/does not verify/);
    await writeFile(path, journal);
    expect((await target.query('SELECT 1 FROM documents')).rows.length).toBe(0);
  });

  it('boots from a capsule download as well', async () => {
    const capsule = JSON.parse(
      JSON.stringify(await exportCapsule(await database())),
    );
    const target = await emptyArchive();
    const r = await bootFromCapsule(target, capsule);
    expect(r.head).toBe(capsule.journal_head);
    expect((await verifyJournal(target)).ok).toBe(true);
    capsule.documents[0].title = 'Tampered';
    await expect(
      bootFromCapsule(await emptyArchive(), capsule),
    ).rejects.toThrow(/does not verify/);
  });
});

describe('Content-addressed originals', () => {
  it('stores bytes under their hash and never deletes them', async () => {
    const bytes = Buffer.from('%PDF-1.4\n%%EOF');
    const sha = (await import('node:crypto'))
      .createHash('sha256')
      .update(bytes)
      .digest('hex');
    const path = await putAddressed(sha, '.pdf', bytes);
    expect(path).toBe(`/api/files/${sha}.pdf`);
    expect(await putAddressed(sha, '.pdf', bytes)).toBe(path);
    await expect(putAddressed('0'.repeat(64), '.pdf', bytes)).resolves.toBe(
      `/api/files/${'0'.repeat(64)}.pdf`,
    );
    await expect(
      putAddressed('0'.repeat(64), '.pdf', Buffer.from('other')),
    ).rejects.toThrow(/does not match/);
    await expect(putAddressed('../x', '', bytes)).rejects.toThrow();
    await removeMedia(path);
    expect(await readdir(join(temp, 'uploads'))).toContain(`${sha}.pdf`);
  });
});
