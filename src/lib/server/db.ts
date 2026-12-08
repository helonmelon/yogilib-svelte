import { readFile, readdir, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  openSync,
  readFileSync,
  writeSync,
  closeSync,
  unlinkSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import treaty from '../content/treaty.json';
export interface DB {
  query<T = Record<string, any>>(
    sql: string,
    params?: any[],
  ): Promise<{ rows: T[] }>;
  transaction<T>(fn: (db: DB) => Promise<T>): Promise<T>;
}
export const isDemo = () => process.env.YOGILIB_DATABASE === 'pglite';
// Appliance mode: an embedded database in the operator's own data directory,
// with no demo data or demo accounts. Used on a bare Linux host (see
// docs/bare-linux.md), where the program owns its data the way an Urbit ship
// owns its pier.
export const isEmbedded = () => process.env.YOGILIB_DATABASE === 'embedded';
// One directory holding everything the appliance keeps: pg/ and originals/.
export const homeDir = () =>
  process.env.YOGILIB_HOME ? resolve(process.env.YOGILIB_HOME) : null;
export const localDatabaseDir = () =>
  resolve(
    process.env.YOGILIB_LOCAL_DB ||
      (homeDir() ? resolve(homeDir()!, 'pg') : '.local/postgres'),
  );
// Every migration is additive and idempotent; they run in file-name order.
export async function migrationFiles() {
  return (await readdir(resolve('migrations')))
    .filter((f) => /^\d{3}-[a-z0-9-]+\.sql$/.test(f))
    .sort();
}
export async function migrate(db: DB) {
  const files = await migrationFiles();
  const scripts = await Promise.all(
    files.map((f) => readFile(resolve('migrations', f), 'utf8')),
  );
  await db.transaction(async (tx) => {
    for (const sql of scripts)
      for (const s of sql.split(';')) if (s.trim()) await tx.query(s);
  });
  return files;
}
export function wrapPglite(pg: PGlite): DB {
  return {
    query: (s, p = []) => pg.query(s, p),
    transaction: (fn) =>
      pg.transaction((tx) =>
        fn({
          query: (s, p = []) => tx.query(s, p),
          transaction: () => {
            throw Error('Nested transaction unsupported');
          },
        }),
      ),
  };
}
export async function seedDemo(db: DB) {
  const existing = await db.query('SELECT id FROM documents LIMIT 1');
  if (!existing.rows.length) {
    const d = treaty;
    await db.query(
      `INSERT INTO documents(title,title_np,category,description,body_html,body_text,lang,script,orig_author,orig_author_np,orig_year,orig_month,orig_day,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        d.title,
        d.title_np,
        d.category,
        d.description,
        d.body_html,
        d.body_html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '),
        d.lang,
        d.script,
        d.orig_author,
        d.orig_author_np,
        d.orig_year,
        d.orig_month,
        d.orig_day,
        '2026-10-04',
      ],
    );
  }
  const hash = await bcrypt.hash(randomBytes(32).toString('hex'), 10);
  for (const role of ['viewer', 'uploader', 'admin'])
    await db.query(
      'INSERT INTO users(email,password_hash,role) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING',
      [`${role}@demo.yogilib.invalid`, hash, role],
    );
}
// The embedded database is single-process. A pid file in its directory stops
// a second process (a console command while the server runs, or a second
// server) from opening the same archive. A stale file from a crashed process
// is taken over.
export function lockDataDirectory(dir: string) {
  const file = resolve(dir, 'yogilib.pid');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, String(process.pid));
      closeSync(fd);
      process.once('exit', () => {
        try {
          if (readFileSync(file, 'utf8') === String(process.pid))
            unlinkSync(file);
        } catch {}
      });
      return;
    } catch (e: any) {
      if (e?.code !== 'EEXIST') throw e;
      const pid = Number(readFileSync(file, 'utf8'));
      let alive = false;
      try {
        alive = pid > 0 && pid !== process.pid && process.kill(pid, 0);
      } catch (k: any) {
        alive = k?.code === 'EPERM';
      }
      if (pid === process.pid) return;
      if (alive)
        throw Error(
          `The archive in ${dir} is open in another process (pid ${pid}). Stop the Yogilib service first.`,
        );
      unlinkSync(file);
    }
  }
  throw Error(`Could not lock ${dir}`);
}
let ready: Promise<DB> | undefined;
export function database(): Promise<DB> {
  return (ready ??= (async () => {
    if (isDemo() || isEmbedded()) {
      const dir = localDatabaseDir();
      await mkdir(dir, { recursive: true });
      if (isEmbedded()) lockDataDirectory(dir);
      const db = wrapPglite(new PGlite(dir));
      // Local data directories belong to this program, so additive
      // migrations apply on start. External databases never migrate here.
      await migrate(db);
      if (isDemo()) await seedDemo(db);
      return db;
    }
    if (!process.env.DATABASE_URL)
      throw Error(
        'Configure DATABASE_URL or use npm run dev for isolated sample data.',
      );
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      max: 10,
    });
    const db: DB = {
      query: async <T>(s: string, p?: any[]) => ({
        rows: (await pool.query(s, p)).rows as T[],
      }),
      transaction: async (fn) => {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const result = await fn({
            query: async <T>(s: string, p?: any[]) => ({
              rows: (await c.query(s, p)).rows as T[],
            }),
            transaction: () => {
              throw Error('Nested transaction unsupported');
            },
          });
          await c.query('COMMIT');
          return result;
        } catch (e) {
          await c.query('ROLLBACK');
          throw e;
        } finally {
          c.release();
        }
      },
    };
    // Never create schema or seed data implicitly against Neon or external Postgres.
    return db;
  })());
}
