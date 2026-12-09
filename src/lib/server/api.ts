import { json } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { database, isDemo } from './db';
import { sessionUser, login, createSession, revokeSession } from './auth';
import {
  Failure,
  getDocument,
  documentRow,
  listDocuments,
  saveDocument,
  deleteDocument,
  deleteAllDocuments,
  restoreDocument,
} from './archive';
import { saveMedia, removeMedia, mediaResponse } from './storage';
import {
  recentChanges,
  verifyJournal,
  recoverDocument,
  adoptUnjournaled,
} from './journal';
import { exportCapsule } from './pier';
import { aiAvailable, askArchive, documentAid } from './ai';
import {
  providers,
  startContribution,
  completeReturn,
  stripeWebhook,
  recentContributions,
  reconcilePending,
} from './payments';
import type { User } from '../types';
async function input(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Failure(400, 'Invalid request');
  let size = 0;
  const parts: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 2_500_000) {
      await reader.cancel();
      throw new Failure(413, 'Request too large');
    }
    parts.push(value);
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString());
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error('Expected object');
    return value;
  } catch {
    throw new Failure(400, 'Invalid JSON');
  }
}
const limits = new Map<string, { count: number; until: number }>();
export function resetLoginLimits() {
  limits.clear();
}
export async function handleAPI(event: RequestEvent) {
  const { request, cookies, url } = event;
  const path = (event.params.path || '').split('/');
  const method = request.method;
  try {
    if (method === 'OPTIONS') return new Response(null, { status: 204 });
    if (path[0] === 'files' && method === 'GET')
      return mediaResponse(path.slice(1).join('/'), request);
    const db = await database();
    const user = await sessionUser(db, cookies.get('yogilib-session'));
    const requireUser = (role?: string): User => {
      if (!user) throw new Failure(401, 'Sign in to continue');
      if (
        (role === 'admin' && user.role !== 'admin') ||
        (role === 'uploader' && !['admin', 'uploader'].includes(user.role))
      )
        throw new Failure(403, 'Forbidden');
      return user;
    };
    const setSession = async (u: User) => {
      const token = await createSession(db, u);
      cookies.set('yogilib-session', token, {
        path: '/',
        httpOnly: true,
        secure: url.protocol === 'https:',
        sameSite:
          ['capacitor://localhost', 'https://localhost'].includes(
            request.headers.get('origin') || '',
          ) && url.protocol === 'https:'
            ? 'none'
            : 'lax',
        maxAge: 30 * 86400,
      });
      return json({ user: u, demo: isDemo() });
    };
    if (path[0] === 'session' && method === 'GET')
      return json({ user, demo: isDemo() });
    if (path[0] === 'login' && method === 'POST') {
      let address = 'unknown';
      try {
        address = event.getClientAddress();
      } catch {}
      const now = Date.now();
      const rate = limits.get(address);
      if (rate && rate.until > now && rate.count >= 12)
        throw new Failure(429, 'Too many attempts. Try again later.');
      if (limits.size > 10000)
        for (const [k, v] of limits) if (v.until < now) limits.delete(k);
      limits.set(address, {
        count: rate && rate.until > now ? rate.count + 1 : 1,
        until: rate && rate.until > now ? rate.until : now + 600000,
      });
      const b = await input(request);
      const u = await login(
        db,
        String(b.email || ''),
        String(b.password || ''),
      );
      if (!u) throw new Failure(401, 'Invalid email or password.');
      limits.delete(address);
      return setSession(u);
    }
    if (path[0] === 'demo' && method === 'POST') {
      if (!isDemo()) throw new Failure(404, 'Not found');
      const b = await input(request);
      if (!['viewer', 'uploader', 'admin'].includes(b.role))
        throw new Failure(400, 'Invalid role');
      const r = await db.query(
        'SELECT id,email,role FROM users WHERE email=$1',
        [`${b.role}@demo.yogilib.invalid`],
      );
      return setSession({ ...r.rows[0], id: String(r.rows[0].id) } as User);
    }
    if (path[0] === 'logout' && method === 'POST') {
      await revokeSession(db, cookies.get('yogilib-session'));
      cookies.delete('yogilib-session', { path: '/' });
      return json({ ok: true });
    }
    if (path[0] === 'journal') {
      if (!path[1] && method === 'GET')
        return json(
          await recentChanges(db, url.searchParams.get('before') ?? undefined),
        );
      if (path[1] === 'verify' && method === 'GET') {
        requireUser('admin');
        return json(await verifyJournal(db));
      }
      if (path[1] === 'adopt' && method === 'POST')
        return json(await adoptUnjournaled(db, requireUser('admin')));
      if (path[1] === 'export' && method === 'GET') {
        requireUser('admin');
        const day = new Date().toISOString().slice(0, 10);
        return json(await exportCapsule(db), {
          headers: {
            'Content-Disposition': `attachment; filename="yogilib-capsule-${day}.json"`,
          },
        });
      }
      if (/^\d+$/.test(path[1]) && path[2] === 'recover' && method === 'POST')
        return json(await recoverDocument(db, path[1], requireUser('admin')), {
          status: 201,
        });
      throw new Failure(404, 'Not found');
    }
    if (path[0] === 'me' && path[1] === 'export' && method === 'GET') {
      // A reader's own data, portable: private notes and reading positions.
      const u = requireUser();
      const notes = await db.query(
        'SELECT document_id::text AS document_id,quote,note,client_key,created_at FROM document_notes WHERE user_id=$1 ORDER BY id',
        [u.id],
      );
      const progress = await db.query(
        'SELECT document_id::text AS document_id,position,updated_at FROM reading_progress WHERE user_id=$1 ORDER BY reading_progress.document_id',
        [u.id],
      );
      return json(
        {
          format: 'yogilib-reader-data',
          version: 1,
          created_at: new Date().toISOString(),
          account: { email: u.email, role: u.role },
          notes: notes.rows,
          progress: progress.rows,
        },
        {
          headers: {
            'Content-Disposition':
              'attachment; filename="yogilib-my-data.json"',
          },
        },
      );
    }
    if (path[0] === 'ai') {
      if (!path[1] && method === 'GET')
        return json({ available: aiAvailable() });
      if (path[1] === 'ask' && method === 'POST') {
        const u = requireUser();
        const b = await input(request);
        return json(await askArchive(db, b.question, b.lang, u));
      }
      throw new Failure(404, 'Not found');
    }
    if (path[0] === 'support') {
      const origin = (process.env.PUBLIC_APP_ORIGIN || url.origin).replace(
        /\/$/,
        '',
      );
      if (!path[1] && method === 'GET') return json({ providers: providers() });
      if (!path[1] && method === 'POST')
        return json(
          await startContribution(db, await input(request), user, origin),
        );
      if (path[1] === 'contributions' && method === 'GET') {
        requireUser('admin');
        return json(await recentContributions(db));
      }
      if (path[1] === 'reconcile' && method === 'POST') {
        requireUser('admin');
        return json(await reconcilePending(db));
      }
      if (
        (path[1] === 'esewa' ||
          path[1] === 'khalti' ||
          path[1] === 'razorpay') &&
        path[2] === 'return' &&
        method === 'GET'
      ) {
        const result = await completeReturn(db, path[1], url);
        return new Response(null, {
          status: 303,
          headers: { Location: `${origin}/support?result=${result}` },
        });
      }
      if (path[1] === 'stripe' && path[2] === 'webhook' && method === 'POST') {
        const payload = await request.text();
        if (payload.length > 1_000_000)
          throw new Failure(413, 'Request too large');
        return json(
          await stripeWebhook(
            db,
            payload,
            request.headers.get('stripe-signature') || '',
          ),
        );
      }
      throw new Failure(404, 'Not found');
    }
    if (path[0] !== 'documents') throw new Failure(404, 'Not found');
    const id = path[1];
    if (id === 'all' && method === 'DELETE') {
      const deleted = await deleteAllDocuments(db, requireUser('admin'));
      await Promise.all(
        deleted.files.map((file) => removeMedia(file).catch(() => {})),
      );
      return json({ ok: true, deleted: deleted.count });
    }
    if (!id && method === 'GET') {
      const offset = Number(url.searchParams.get('offset') || 0);
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new Failure(400, 'Invalid page');
      return json(
        await listDocuments(
          db,
          (url.searchParams.get('q') || '').slice(0, 200),
          url.searchParams.get('cat') || '',
          offset,
        ),
      );
    }
    if (!id && method === 'POST') {
      const u = requireUser('uploader');
      let filePath = '';
      let b: Record<string, any>;
      if (
        request.headers.get('content-type')?.includes('multipart/form-data')
      ) {
        const f = await request.formData();
        b = Object.fromEntries(f);
        const file = f.get('file');
        if (file instanceof File && file.size) filePath = await saveMedia(file);
      } else b = await input(request);
      try {
        return json(await saveDocument(db, { ...b, file_path: filePath }, u), {
          status: 201,
        });
      } catch (e) {
        if (filePath) await removeMedia(filePath).catch(() => {});
        throw e;
      }
    }
    if (!id) throw new Failure(405, 'Method not allowed');
    if (path.length === 2) {
      if (method === 'GET') return json(documentRow(await getDocument(db, id)));
      if (method === 'PUT')
        return json(
          await saveDocument(
            db,
            await input(request),
            requireUser('admin'),
            id,
          ),
        );
      if (method === 'DELETE') {
        const deleted = await deleteDocument(db, id, requireUser('uploader'));
        await removeMedia(deleted.file_path).catch(() => {});
        return json({ ok: true });
      }
    }
    if (path[2] === 'notes') {
      const u = requireUser();
      await getDocument(db, id);
      if (method === 'GET') {
        const r = await db.query(
          'SELECT id::text,quote,note,client_key FROM document_notes WHERE document_id=$1 AND user_id=$2 ORDER BY document_notes.id',
          [id, u.id],
        );
        return json(r.rows);
      }
      if (method === 'POST') {
        const b = await input(request);
        if (
          typeof b.quote !== 'string' ||
          !b.quote.trim() ||
          b.quote.length > 10000 ||
          typeof b.note !== 'string' ||
          b.note.length > 5000 ||
          typeof b.client_key !== 'string' ||
          !/^[a-f0-9-]{36}$/i.test(b.client_key)
        )
          throw new Failure(400, 'Select a shorter passage and note');
        const r = await db.query(
          `INSERT INTO document_notes(document_id,user_id,quote,note,client_key) VALUES($1,$2,$3,$4,$5) ON CONFLICT(document_id,user_id,client_key) DO UPDATE SET client_key=EXCLUDED.client_key RETURNING id::text,quote,note,client_key`,
          [id, u.id, b.quote, b.note, b.client_key],
        );
        return json(r.rows[0], { status: 201 });
      }
      if (method === 'DELETE' && /^\d+$/.test(path[3] || '')) {
        await db.query(
          'DELETE FROM document_notes WHERE id=$1 AND document_id=$2 AND user_id=$3',
          [path[3], id, u.id],
        );
        return json({ ok: true });
      }
    }
    if (path[2] === 'ai' && method === 'POST') {
      const u = requireUser();
      const b = await input(request);
      return json(await documentAid(db, id, b.mode, b.lang, u));
    }
    if (path[2] === 'progress') {
      const u = requireUser();
      await getDocument(db, id);
      if (method === 'GET') {
        const r = await db.query(
          'SELECT position,version FROM reading_progress WHERE user_id=$1 AND document_id=$2',
          [u.id, id],
        );
        return json(r.rows[0] || { position: 0, version: 0 });
      }
      if (method === 'PUT') {
        const b = await input(request);
        if (
          !Number.isFinite(b.position) ||
          b.position < 0 ||
          b.position > 1 ||
          !Number.isInteger(b.version) ||
          b.version < 0
        )
          throw new Failure(400, 'Invalid reading position');
        const r = await db.query(
          `INSERT INTO reading_progress(user_id,document_id,position) SELECT $1,$2,$3 WHERE $4=0 ON CONFLICT(user_id,document_id) DO NOTHING RETURNING position,version`,
          [u.id, id, b.position, b.version],
        );
        if (r.rows.length) return json(r.rows[0]);
        const updated = await db.query(
          'UPDATE reading_progress SET position=$3,version=version+1,updated_at=now() WHERE user_id=$1 AND document_id=$2 AND version=$4 RETURNING position,version',
          [u.id, id, b.position, b.version],
        );
        if (!updated.rows.length)
          throw new Failure(409, 'Reading position changed on another device');
        return json(updated.rows[0]);
      }
    }
    if (path[2] === 'revisions') {
      requireUser('admin');
      await getDocument(db, id);
      if (method === 'GET') {
        const r = await db.query(
          'SELECT id::text,created_at,snapshot FROM document_revisions WHERE document_id=$1 ORDER BY document_revisions.id DESC',
          [id],
        );
        return json(
          r.rows.map((x) => ({ ...x, snapshot: documentRow(x.snapshot) })),
        );
      }
      if (method === 'POST' && /^\d+$/.test(path[3] || '')) {
        const b = await input(request);
        return json(
          await restoreDocument(
            db,
            id,
            path[3],
            String(b.version),
            requireUser('admin'),
          ),
        );
      }
    }
    throw new Failure(405, 'Method not allowed');
  } catch (e) {
    if (e instanceof Failure)
      return json({ error: e.message }, { status: e.status });
    console.error(
      'API operation failed:',
      e instanceof Error ? e.name : 'unknown',
    );
    return json(
      { error: 'The server could not complete this request.' },
      { status: 500 },
    );
  }
}
