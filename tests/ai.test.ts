import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { database } from '../src/lib/server/db';
import { handleAPI } from '../src/lib/server/api';
import { setAIClient, AI_MODEL } from '../src/lib/server/ai';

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
    params: { path },
    cookies: {
      get: (k: string) => jar.get(k),
      set: (k: string, v: string) => jar.set(k, v),
      delete: (k: string) => jar.delete(k),
    },
    getClientAddress: () => who,
  } as any);
  return { status: result.status, data: await result.json() };
}

const requests: any[] = [];
let reply: any = null;
function fake() {
  setAIClient({
    beta: {
      messages: {
        create: async (body: any) => {
          requests.push(body);
          return (
            reply ?? {
              model: AI_MODEL,
              stop_reason: 'end_turn',
              content: [
                {
                  type: 'text',
                  text: 'A treaty between Nepal and Britain.',
                  citations: [
                    {
                      type: 'char_location',
                      cited_text: 'Treaty text',
                      document_index: 0,
                      document_title: 'x',
                      start_char_index: 0,
                      end_char_index: 11,
                    },
                  ],
                },
              ],
            }
          );
        },
      },
    },
  } as any);
}

let docId = '';
beforeAll(async () => {
  const temp = await mkdtemp(join(tmpdir(), 'yogilib-ai-'));
  process.env.YOGILIB_DATABASE = 'pglite';
  process.env.YOGILIB_LOCAL_DB = join(temp, 'db');
  process.env.YOGILIB_UPLOAD_DIR = join(temp, 'uploads');
  delete process.env.ANTHROPIC_API_KEY;
  await database();
  for (const role of ['viewer', 'admin'])
    expect((await call('demo', 'POST', { role }, role)).status).toBe(200);
  const made = await call(
    'documents',
    'POST',
    {
      title: 'Sugauli Treaty',
      title_np: 'सुगौली सन्धि',
      category: 'कागजात',
      body_html: '<p>Treaty text सुगौली सन्धि १८७२</p>',
      lang: 'ne',
      script: 'Devanagari',
    },
    'admin',
  );
  expect(made.status).toBe(201);
  docId = made.data.id;
});
afterAll(() => setAIClient(null));

describe('AI reading aids', () => {
  it('stay off and say so until the server is configured', async () => {
    expect((await call('ai')).data).toEqual({ available: false });
    const r = await call(
      `documents/${docId}/ai`,
      'POST',
      { mode: 'summary' },
      'viewer',
    );
    expect(r.status).toBe(503);
  });
  it('require a signed-in account', async () => {
    fake();
    expect((await call('ai')).data).toEqual({ available: true });
    expect(
      (await call(`documents/${docId}/ai`, 'POST', { mode: 'summary' })).status,
    ).toBe(401);
    expect((await call('ai/ask', 'POST', { question: 'treaty' })).status).toBe(
      401,
    );
  });
  it('summarise a document with citations, never changing it', async () => {
    fake();
    requests.length = 0;
    const before = (await call(`documents/${docId}`)).data;
    const r = await call(
      `documents/${docId}/ai`,
      'POST',
      { mode: 'summary', lang: 'ne' },
      'viewer',
    );
    expect(r.status).toBe(200);
    expect(r.data.text).toContain('treaty');
    expect(r.data.sources[0]).toMatchObject({
      id: docId,
      quote: 'Treaty text',
    });
    const sent = requests[0];
    expect(sent.model).toBe(AI_MODEL);
    expect(sent.messages[0].content[0].source.data).toContain(
      'सुगौली सन्धि १८७२',
    );
    expect(sent.messages[0].content.at(-1).text).toContain('Nepali');
    // Same version + mode + language is served from cache.
    const again = await call(
      `documents/${docId}/ai`,
      'POST',
      { mode: 'summary', lang: 'ne' },
      'viewer',
    );
    expect(again.data.cached).toBe(true);
    expect(requests.length).toBe(1);
    expect((await call(`documents/${docId}`)).data.version).toBe(
      before.version,
    );
  });
  it('rejects unknown modes and long questions', async () => {
    fake();
    expect(
      (
        await call(
          `documents/${docId}/ai`,
          'POST',
          { mode: 'rewrite' },
          'viewer',
        )
      ).status,
    ).toBe(400);
    expect(
      (await call('ai/ask', 'POST', { question: 'x'.repeat(1001) }, 'viewer'))
        .status,
    ).toBe(400);
  });
  it('answers archive questions from matching documents only', async () => {
    fake();
    requests.length = 0;
    const r = await call(
      'ai/ask',
      'POST',
      { question: 'What does the सुगौली treaty say?' },
      'viewer',
    );
    expect(r.status).toBe(200);
    expect(r.data.searched).toBeGreaterThan(0);
    expect(r.data.sources[0].id).toBeTruthy();
    const none = await call('ai/ask', 'POST', { question: 'zzqqxx' }, 'viewer');
    expect(none.data.searched).toBe(0);
    expect(requests.length).toBe(1);
  });
  it('reports refusals instead of empty answers', async () => {
    fake();
    reply = { model: AI_MODEL, stop_reason: 'refusal', content: [] };
    const r = await call(
      `documents/${docId}/ai`,
      'POST',
      { mode: 'explain' },
      'viewer',
    );
    expect(r.status).toBe(422);
    reply = null;
  });
});
