import { beforeAll, describe, it, expect } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { database, migrate, wrapPglite } from '../src/lib/server/db';
import { handleAPI } from '../src/lib/server/api';
import { canonical, appendEvent, verifyLedger } from '../src/lib/server/ledger';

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
  return {
    status: result.status,
    data: await result.json(),
    headers: result.headers,
  };
}
const doc = {
  title: 'हिमवत्खण्ड',
  title_np: 'हिमवत्खण्ड',
  category: 'किताब',
  description: 'Ledger test',
  body_html: '<p>ॐ नमः शिवाय — original text</p>',
  lang: 'sa',
  script: 'Devanagari',
};

beforeAll(async () => {
  const temp = await mkdtemp(join(tmpdir(), 'yogilib-ledger-'));
  process.env.YOGILIB_DATABASE = 'pglite';
  process.env.YOGILIB_LOCAL_DB = join(temp, 'db');
  process.env.YOGILIB_UPLOAD_DIR = join(temp, 'uploads');
  await database();
  for (const role of ['viewer', 'uploader', 'admin'])
    expect((await call('demo', 'POST', { role }, role)).status).toBe(200);
});

describe('Archive ledger', () => {
  it('canonicalises key order', () => {
    expect(canonical({ b: 1, a: { d: 'ॐ', c: [2, null] } })).toBe(
      canonical({ a: { c: [2, null], d: 'ॐ' }, b: 1 }),
    );
  });

  it('is admin-only', async () => {
    for (const who of ['public', 'viewer', 'uploader'])
      expect((await call('ledger/verify', 'GET', undefined, who)).status).toBe(
        who === 'public' ? 401 : 403,
      );
  });

  it('adopts pre-existing documents, then logs every change and replays to the live archive', async () => {
    let v = (await call('ledger/verify', 'GET', undefined, 'admin')).data;
    expect(v.enabled).toBe(true);
    expect(v.unlogged).toEqual(['1']); // seeded sample predates the ledger
    expect((await call('ledger/adopt', 'POST', {}, 'admin')).data.adopted).toBe(
      1,
    );

    const created = await call('documents', 'POST', doc, 'uploader');
    expect(created.status).toBe(201);
    const id = created.data.id;
    const edited = await call(
      'documents/' + id,
      'PUT',
      { ...doc, description: 'Edited', version: created.data.version },
      'admin',
    );
    expect(edited.status).toBe(200);
    const revs = await call(
      `documents/${id}/revisions`,
      'GET',
      undefined,
      'admin',
    );
    const restored = await call(
      `documents/${id}/revisions/${revs.data[0].id}`,
      'POST',
      { version: edited.data.version },
      'admin',
    );
    expect(restored.status).toBe(200);

    v = (await call('ledger/verify', 'GET', undefined, 'admin')).data;
    expect(v).toMatchObject({
      ok: true,
      count: 4,
      broken_at: null,
      unlogged: [],
      mismatched: [],
    });

    const list = await call('ledger', 'GET', undefined, 'admin');
    expect(list.data.events.map((e: any) => e.kind)).toEqual([
      'adopt',
      'create',
      'edit',
      'restore',
    ]);
    expect(list.data.events[1].title).toBe('हिमवत्खण्ड');
    expect(list.data.events[1].prev_hash).toBe(list.data.events[0].hash);

    expect(
      (await call('documents/' + id, 'DELETE', undefined, 'uploader')).status,
    ).toBe(200);
    v = (await call('ledger/verify', 'GET', undefined, 'admin')).data;
    expect(v.ok).toBe(true);
    expect(v.count).toBe(5);
  });

  it('exports a capsule without private data and keeps deleted text as a tombstone', async () => {
    const r = await call('ledger/export', 'GET', undefined, 'admin');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-disposition')).toContain('yogilib-capsule-');
    expect(r.data.format).toBe('yogilib-capsule/1');
    expect(r.data.ledger.head).toBe(r.data.events.at(-1).hash);
    const text = JSON.stringify(r.data);
    expect(text).not.toContain('password');
    expect(text).not.toContain('@demo.yogilib.invalid');
    const tomb = r.data.events.find((e: any) => e.kind === 'delete');
    expect(tomb.payload.doc.body_html).toContain('ॐ नमः शिवाय');
    expect(
      (await call('ledger/export', 'GET', undefined, 'viewer')).status,
    ).toBe(403);
  });

  it('detects tampering with history or with the live table', async () => {
    const db = await database();
    await db.query("UPDATE documents SET title='altered' WHERE id=1");
    let v = await verifyLedger(db);
    expect(v.enabled && v.mismatched).toEqual(['1']);
    await db.query(
      "UPDATE archive_events SET payload=jsonb_set(payload,'{doc,title}','\"altered\"') WHERE seq=1",
    );
    v = await verifyLedger(db);
    expect(v.enabled && v.broken_at).toBe('1');
    expect(v.enabled && v.ok).toBe(false);
  });

  it('stays out of the way on databases without the ledger migration', async () => {
    const raw = new PGlite();
    const db = wrapPglite(raw);
    await db
      .transaction((tx) => appendEvent(tx, 'create', { id: 1 }, null, db))
      .then((h) => expect(h).toBeNull());
    expect(await verifyLedger(db)).toEqual({ enabled: false });
    await migrate(db);
    await migrate(db);
    await db.transaction((tx) =>
      appendEvent(tx, 'create', { id: 1, title: 'x' }, null, db),
    );
    const v = await verifyLedger(db);
    expect(v.enabled && v.count).toBe(1);
    await raw.close();
  });
});
