import { beforeAll, describe, it, expect } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { database } from '../src/lib/server/db';
import { handleAPI } from '../src/lib/server/api';
import { canonical, eventHash, GENESIS } from '../src/lib/server/ledger';

const jars: Record<string, Map<string, string>> = {};
async function call(path: string, method = 'GET', body?: any, who = 'public') {
  const jar = (jars[who] ??= new Map());
  const request = new Request('http://localhost/api/' + path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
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
  const text = await result.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return {
    status: result.status,
    data,
    type: result.headers.get('content-type'),
  };
}
const doc = (title: string) => ({
  title,
  title_np: 'नेपाली शीर्षक',
  category: 'कागजात',
  body_html: '<p>मूल पाठ</p>',
});

beforeAll(async () => {
  const temp = await mkdtemp(join(tmpdir(), 'yogilib-ledger-'));
  process.env.YOGILIB_DATABASE = 'pglite';
  process.env.YOGILIB_LOCAL_DB = join(temp, 'db');
  process.env.YOGILIB_UPLOAD_DIR = join(temp, 'uploads');
  await database();
  for (const role of ['viewer', 'uploader', 'admin'])
    expect((await call('demo', 'POST', { role }, role)).status).toBe(200);
});

describe('canonical hashing', () => {
  it('ignores object key order and chains on the previous hash', () => {
    expect(canonical({ b: 1, a: { d: 2, c: [3] } })).toBe(
      canonical({ a: { c: [3], d: 2 }, b: 1 }),
    );
    const e = {
      kind: 'document.create' as const,
      document_id: '1',
      actor_id: '2',
      payload: { title: 'क' },
      at: '2026-12-05T00:00:00.000Z',
    };
    expect(eventHash(GENESIS, e)).not.toBe(eventHash('1'.repeat(64), e));
    expect(eventHash(GENESIS, e)).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('Archive ledger', () => {
  it('is admin-only', async () => {
    expect((await call('ledger')).status).toBe(401);
    expect((await call('ledger', 'GET', undefined, 'viewer')).status).toBe(403);
    expect(
      (await call('ledger/verify', 'GET', undefined, 'uploader')).status,
    ).toBe(403);
    expect(
      (await call('ledger/export', 'GET', undefined, 'viewer')).status,
    ).toBe(403);
  });

  it('seals documents that existed before the ledger', async () => {
    const before = await call('ledger/verify', 'GET', undefined, 'admin');
    expect(before.data.ok).toBe(true);
    expect(before.data.unsealed).toBeGreaterThan(0);
    const sealed = await call('ledger/seal', 'POST', {}, 'admin');
    expect(sealed.data.sealed).toBe(before.data.unsealed);
    const after = await call('ledger/verify', 'GET', undefined, 'admin');
    expect(after.data).toMatchObject({ ok: true, unsealed: 0 });
    expect((await call('ledger/seal', 'POST', {}, 'admin')).data.sealed).toBe(
      0,
    );
  });

  it('records create, edit, restore and delete with full state', async () => {
    const created = await call(
      'documents',
      'POST',
      doc('Ledger test'),
      'uploader',
    );
    expect(created.status).toBe(201);
    const id = created.data.id;
    const edited = await call(
      `documents/${id}`,
      'PUT',
      { ...doc('Ledger test, edited'), version: created.data.version },
      'admin',
    );
    expect(edited.status).toBe(200);
    const revisions = await call(
      `documents/${id}/revisions`,
      'GET',
      undefined,
      'admin',
    );
    const restored = await call(
      `documents/${id}/revisions/${revisions.data[0].id}`,
      'POST',
      { version: edited.data.version },
      'admin',
    );
    expect(restored.data.title).toBe('Ledger test');
    expect(
      (await call(`documents/${id}`, 'DELETE', undefined, 'uploader')).status,
    ).toBe(200);

    const recent = (await call('ledger', 'GET', undefined, 'admin')).data;
    const mine = recent
      .filter((e: any) => e.document_id === id)
      .map((e: any) => e.kind);
    expect(mine).toEqual([
      'document.delete',
      'document.restore',
      'document.update',
      'document.create',
    ]);
    // The deleted document's original text survives in the ledger.
    const exported = await call('ledger/export', 'GET', undefined, 'admin');
    expect(exported.type).toContain('application/x-ndjson');
    const lines = String(exported.data)
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const tombstone = lines.filter((e) => e.document_id === id).at(-1);
    expect(tombstone.kind).toBe('document.delete');
    expect(tombstone.payload.title_np).toBe('नेपाली शीर्षक');
    expect(tombstone.payload.body_html).toBe('<p>मूल पाठ</p>');
    for (let i = 1; i < lines.length; i++)
      expect(lines[i].prev_hash).toBe(lines[i - 1].hash);
    expect(
      (await call('ledger/verify', 'GET', undefined, 'admin')).data.ok,
    ).toBe(true);
  });

  it('does not record rejected changes', async () => {
    const count = (await call('ledger/verify', 'GET', undefined, 'admin')).data
      .events;
    expect((await call('documents', 'POST', doc(''), 'uploader')).status).toBe(
      400,
    );
    expect((await call('documents', 'POST', doc('x'), 'viewer')).status).toBe(
      403,
    );
    expect(
      (await call('ledger/verify', 'GET', undefined, 'admin')).data.events,
    ).toBe(count);
  });

  it('refuses in-place edits and detects tampering', async () => {
    const db = await database();
    await db.query("UPDATE archive_events SET kind='document.forged'");
    await db.query('DELETE FROM archive_events');
    expect(
      (await call('ledger/verify', 'GET', undefined, 'admin')).data.ok,
    ).toBe(true);
    // Change a document behind the ledger's back.
    const { rows } = await db.query(
      'SELECT id FROM documents ORDER BY id LIMIT 1',
    );
    await db.query(
      "UPDATE documents SET title='changed outside the app' WHERE id=$1",
      [rows[0].id],
    );
    const result = (await call('ledger/verify', 'GET', undefined, 'admin'))
      .data;
    expect(result.ok).toBe(false);
    expect(result.problems.join(' ')).toContain(
      `Document ${rows[0].id} differs`,
    );
  });

  it('keeps deleted documents in the ledger after deleting everything', async () => {
    const before = (await call('ledger/verify', 'GET', undefined, 'admin'))
      .data;
    const db = await database();
    await db.query(
      "UPDATE documents SET title='restored by hand' WHERE title='changed outside the app'",
    );
    const removed = await call('documents/all', 'DELETE', undefined, 'admin');
    expect(removed.data.deleted).toBe(before.documents);
    const after = (await call('ledger/verify', 'GET', undefined, 'admin')).data;
    expect(after).toMatchObject({ ok: true, documents: 0 });
    expect(after.events).toBe(before.events + before.documents);
  });
});
