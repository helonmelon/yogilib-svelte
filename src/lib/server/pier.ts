// A Yogilib "pier": one self-contained directory holding the public archive —
// documents, revision history, the hash-chained journal and every original
// file, content-addressed by SHA-256 — plus a manifest that lets anyone verify
// it with no database, network or Yogilib server. Copying the directory is a
// complete backup of the shared archive. (Named after Urbit's pier, the one
// directory that holds a whole ship.)
//
// Private data never leaves the database: passwords, sessions, private notes
// and reading positions are deliberately not exported.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { DB } from './db';
import { GENESIS, chainHash, journalEnabled, verifyJournal } from './journal';
import { fields, version } from './archive';
import { putAddressed, readMedia } from './storage';

export const PIER_FORMAT = 'yogilib-pier';
export const PIER_VERSION = 1;
const ORIGINAL_EXT = /^\.(pdf|png|jpe?g|webp)$/i;

export type Original = { sha256: string; size: number; file: string };
export type Manifest = {
  format: typeof PIER_FORMAT;
  version: number;
  created_at: string;
  counts: {
    documents: number;
    revisions: number;
    journal: number;
    originals: number;
    missing_originals: number;
  };
  journal_head: string;
  files: Record<string, string>;
  originals: Original[];
};

const sha256 = (data: string | Buffer) =>
  createHash('sha256').update(data).digest('hex');
const plain = (row: Record<string, any>) =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      k,
      v instanceof Date ? v.toISOString() : v,
    ]),
  );
const jsonl = (rows: Record<string, any>[]) =>
  rows.map((r) => JSON.stringify(plain(r)) + '\n').join('');

// Reads an original from wherever the server keeps it (local disk, S3, or the
// legacy upload directory). Returns null if it is not available.
export async function readOriginal(path: string): Promise<Buffer | null> {
  try {
    if (path.startsWith('/api/files/')) return await readMedia(path.slice(11));
    if (path.startsWith('/static/docs/'))
      return await readMedia(path.slice(13), true);
  } catch {}
  return null;
}

async function* pages(db: DB, sql: string, key: string) {
  let after = '0';
  while (true) {
    const r = await db.query(sql, [after]);
    if (!r.rows.length) return;
    for (const row of r.rows) yield row;
    after = String(r.rows[r.rows.length - 1][key]);
  }
}

// Export runs inside one read-only snapshot so documents, revisions and the
// journal agree with each other even while the archive is in use.
export async function exportPier(
  db: DB,
  dir: string,
  options: { read?: (path: string) => Promise<Buffer | null> } = {},
): Promise<Manifest> {
  const read = options.read ?? readOriginal;
  const existing = await readdir(dir).catch(() => [] as string[]);
  if (existing.length)
    throw Error(`Refusing to export into a non-empty directory: ${dir}`);
  await mkdir(join(dir, 'originals'), { recursive: true });

  return db.transaction(async (tx) => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const originals = new Map<string, Original>();
    let missing = 0;
    const documents: Record<string, any>[] = [];
    for await (const row of pages(
      tx,
      'SELECT id::text AS id,title,title_np,category,description,body_html,body_text,lang,script,orig_author,orig_author_np,orig_year,orig_month,orig_day,file_path,uploaded_by::text AS uploaded_by,created_at FROM documents WHERE id>$1 ORDER BY documents.id LIMIT 200',
      'id',
    )) {
      let original: string | null = null;
      if (row.file_path) {
        const bytes = await read(String(row.file_path));
        if (bytes) {
          original = sha256(bytes);
          if (!originals.has(original)) {
            const ext = extname(String(row.file_path)).toLowerCase();
            const file = `originals/${original}${ORIGINAL_EXT.test(ext) ? ext : ''}`;
            await writeFile(join(dir, file), bytes, { flag: 'wx' });
            originals.set(original, {
              sha256: original,
              size: bytes.length,
              file,
            });
          }
        } else missing++;
      }
      documents.push({ ...row, original_sha256: original });
    }

    const revisions: Record<string, any>[] = [];
    for await (const row of pages(
      tx,
      'SELECT id::text AS id,document_id::text AS document_id,snapshot,created_at FROM document_revisions WHERE id>$1 ORDER BY document_revisions.id LIMIT 200',
      'id',
    ))
      revisions.push(row);

    // Journal rows keep `entry` and `snapshot` as the exact stored text, so
    // the chain can be re-verified byte for byte from the pier alone.
    const journal: Record<string, any>[] = [];
    let head = GENESIS;
    if (await journalEnabled(tx))
      for await (const row of pages(
        tx,
        'SELECT seq::text AS seq,action,document_id::text AS document_id,entry,snapshot,prev_hash,hash FROM archive_journal WHERE seq>$1 ORDER BY archive_journal.seq LIMIT 500',
        'seq',
      )) {
        journal.push(row);
        head = row.hash;
      }

    const files: Record<string, string> = {};
    for (const [name, rows] of [
      ['documents.jsonl', documents],
      ['revisions.jsonl', revisions],
      ['journal.jsonl', journal],
    ] as const) {
      const text = jsonl(rows);
      await writeFile(join(dir, name), text, { flag: 'wx' });
      files[name] = sha256(text);
    }
    const manifest: Manifest = {
      format: PIER_FORMAT,
      version: PIER_VERSION,
      created_at: new Date().toISOString(),
      counts: {
        documents: documents.length,
        revisions: revisions.length,
        journal: journal.length,
        originals: originals.size,
        missing_originals: missing,
      },
      journal_head: head,
      files,
      originals: [...originals.values()].sort((a, b) =>
        a.sha256.localeCompare(b.sha256),
      ),
    };
    await writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
      { flag: 'wx' },
    );
    return manifest;
  });
}

// The same public archive as one JSON download (no originals), for admins of
// a hosted server who cannot run `npm run pier` next to the database.
export const CAPSULE_FORMAT = 'yogilib-capsule';
export async function exportCapsule(db: DB) {
  return db.transaction(async (tx) => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const collect = async (sql: string, key: string) => {
      const rows: Record<string, any>[] = [];
      for await (const row of pages(tx, sql, key)) rows.push(plain(row));
      return rows;
    };
    const documents = await collect(
      'SELECT id::text AS id,title,title_np,category,description,body_html,body_text,lang,script,orig_author,orig_author_np,orig_year,orig_month,orig_day,file_path,uploaded_by::text AS uploaded_by,created_at FROM documents WHERE id>$1 ORDER BY documents.id LIMIT 200',
      'id',
    );
    const revisions = await collect(
      'SELECT id::text AS id,document_id::text AS document_id,snapshot,created_at FROM document_revisions WHERE id>$1 ORDER BY document_revisions.id LIMIT 200',
      'id',
    );
    const journal = (await journalEnabled(tx))
      ? await collect(
          'SELECT seq::text AS seq,action,document_id::text AS document_id,entry,snapshot,prev_hash,hash FROM archive_journal WHERE seq>$1 ORDER BY archive_journal.seq LIMIT 500',
          'seq',
        )
      : [];
    return {
      format: CAPSULE_FORMAT,
      version: 1,
      created_at: new Date().toISOString(),
      journal_head: journal.at(-1)?.hash ?? GENESIS,
      documents,
      revisions,
      journal,
    };
  });
}

const lines = (text: string) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

// Checks a pier using only the files in it: every listed file and original
// matches its hash, the journal chain is unbroken and ends at the recorded
// head, and every document's original is present.
export async function verifyPier(dir: string) {
  const problems: string[] = [];
  let manifest: Manifest;
  try {
    manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  } catch {
    return { ok: false, problems: ['manifest.json is missing or unreadable'] };
  }
  if (manifest.format !== PIER_FORMAT)
    return { ok: false, problems: ['Not a Yogilib pier'] };
  if (manifest.version > PIER_VERSION)
    return {
      ok: false,
      problems: [`Pier version ${manifest.version} is newer than this program`],
    };

  const text: Record<string, string> = {};
  for (const name of ['documents.jsonl', 'revisions.jsonl', 'journal.jsonl']) {
    try {
      text[name] = await readFile(join(dir, name), 'utf8');
    } catch {
      problems.push(`${name} is missing`);
      text[name] = '';
      continue;
    }
    if (sha256(text[name]) !== manifest.files?.[name])
      problems.push(`${name} does not match its manifest hash`);
  }

  const known = new Set<string>();
  for (const o of manifest.originals ?? []) {
    if (!/^[a-f0-9]{64}$/.test(o.sha256) || !o.file.startsWith('originals/')) {
      problems.push(`Invalid original entry ${o.file}`);
      continue;
    }
    try {
      if (sha256(await readFile(join(dir, o.file))) !== o.sha256)
        problems.push(`${o.file} is damaged`);
      else known.add(o.sha256);
    } catch {
      problems.push(`${o.file} is missing`);
    }
  }

  let documents: Record<string, any>[] = [];
  try {
    documents = lines(text['documents.jsonl']);
  } catch {
    problems.push('documents.jsonl is not valid JSON lines');
  }
  for (const d of documents)
    if (d.original_sha256 && !known.has(d.original_sha256))
      problems.push(`Original for document ${d.id} is not in the pier`);

  let prev = GENESIS;
  try {
    for (const x of lines(text['journal.jsonl'])) {
      if (
        x.prev_hash !== prev ||
        x.hash !== chainHash(prev, x.entry, x.snapshot)
      ) {
        problems.push(`Journal chain breaks at entry ${x.seq}`);
        break;
      }
      prev = x.hash;
    }
  } catch {
    problems.push('journal.jsonl is not valid JSON lines');
  }
  if (
    !problems.some((p) => p.startsWith('Journal')) &&
    prev !== manifest.journal_head
  )
    problems.push('Journal does not end at the recorded head');

  return { ok: problems.length === 0, problems, manifest };
}

// Checks a downloaded capsule using only its own contents: the journal chain
// is unbroken and ends at the recorded head, and replaying the journal's
// snapshots reproduces every document in it.
export function verifyCapsule(capsule: any) {
  const problems: string[] = [];
  if (capsule?.format !== CAPSULE_FORMAT)
    return { ok: false, problems: ['Not a Yogilib capsule'] };
  let prev = GENESIS;
  const state = new Map<string, Record<string, string> | null>();
  for (const x of capsule.journal ?? []) {
    if (
      x.prev_hash !== prev ||
      x.hash !== chainHash(prev, x.entry, x.snapshot)
    ) {
      problems.push(`Journal chain breaks at entry ${x.seq}`);
      break;
    }
    prev = x.hash;
    if (x.action === 'delete') state.delete(x.document_id);
    else state.set(x.document_id, x.snapshot ? JSON.parse(x.snapshot) : null);
  }
  if (!problems.length && prev !== capsule.journal_head)
    problems.push('Journal does not end at the recorded head');
  if (!problems.length && capsule.journal?.length)
    for (const d of capsule.documents ?? []) {
      const logged = state.get(d.id);
      if (logged && version(logged) !== version(d))
        problems.push(`Document ${d.id} differs from its journal`);
    }
  return { ok: problems.length === 0, problems };
}

// ---------------------------------------------------------------------------
// Booting an archive from a pier or capsule (vision stage 6).
//
// Urbit can rebuild a ship anywhere by replaying its event log. Here, an empty
// Yogilib database is filled from a verified pier or capsule: documents keep
// their permanent IDs, revisions are copied, and the journal is copied byte
// for byte so its hash chain, and the head that mirrors publish, stay the same.
// The import runs in one transaction and finishes only if replaying the
// imported journal reproduces the imported documents. It never overwrites:
// a database that already holds archive data is refused. Restoring a backup
// and starting a new mirror use this same path.

export type Archive = {
  documents: Record<string, any>[];
  revisions: Record<string, any>[];
  journal: Record<string, any>[];
  journal_head: string;
};
export type BootResult = {
  documents: number;
  revisions: number;
  journal: number;
  originals: number;
  head: string;
};
type Put = (sha256: string, ext: string, bytes: Buffer) => Promise<string>;

export async function bootFromPier(
  db: DB,
  dir: string,
  options: { put?: Put } = {},
): Promise<BootResult> {
  const put = options.put ?? putAddressed;
  const v = await verifyPier(dir);
  if (!v.ok || !v.manifest)
    throw Error('The pier does not verify:\n- ' + v.problems.join('\n- '));
  const read = async (name: string) =>
    lines(await readFile(join(dir, name), 'utf8'));
  const [documents, revisions, journal] = await Promise.all([
    read('documents.jsonl'),
    read('revisions.jsonl'),
    read('journal.jsonl'),
  ]);
  // Originals are stored under their SHA-256 (written before the database
  // transaction; storing the same bytes again is harmless).
  const paths = new Map<string, string>();
  for (const o of v.manifest.originals)
    paths.set(
      o.sha256,
      await put(
        o.sha256,
        extname(o.file).toLowerCase(),
        await readFile(join(dir, o.file)),
      ),
    );
  const result = await boot(db, {
    documents: documents.map(({ original_sha256, ...d }) => ({
      ...d,
      file_path: original_sha256 ? paths.get(original_sha256) : d.file_path,
    })),
    revisions,
    journal,
    journal_head: v.manifest.journal_head,
  });
  return { ...result, originals: paths.size };
}

// A capsule carries no originals; documents keep their recorded file paths,
// which work again once the same storage (or LEGACY_UPLOAD_DIR) is attached.
export async function bootFromCapsule(db: DB, capsule: any) {
  const v = verifyCapsule(capsule);
  if (!v.ok)
    throw Error('The capsule does not verify:\n- ' + v.problems.join('\n- '));
  return boot(db, capsule as Archive);
}

const ID = /^\d+$/;
const ACTIONS = new Set([
  'create',
  'edit',
  'restore',
  'delete',
  'recover',
  'adopt',
]);

async function boot(db: DB, a: Archive): Promise<BootResult> {
  for (const d of a.documents)
    if (!ID.test(String(d.id))) throw Error(`Invalid document id ${d.id}`);
  for (const r of a.revisions)
    if (!ID.test(String(r.id)) || !ID.test(String(r.document_id)))
      throw Error(`Invalid revision ${r.id}`);
  for (const x of a.journal)
    if (!ID.test(String(x.seq)) || !ACTIONS.has(x.action))
      throw Error(`Invalid journal entry ${x.seq}`);

  return db.transaction(async (tx) => {
    if (!(await journalEnabled(tx)))
      throw Error(
        'The archive journal table is missing. Run migrations first.',
      );
    await tx.query('SELECT pg_advisory_xact_lock(7140101)');
    const used = await tx.query<{ n: string }>(
      'SELECT ((SELECT count(*) FROM documents)+(SELECT count(*) FROM document_revisions)+(SELECT count(*) FROM archive_journal))::text AS n',
    );
    if (Number(used.rows[0].n))
      throw Error(
        'Refusing to import: this database already holds archive data. Import only into an empty archive.',
      );

    // uploaded_by and the journal's actor column name accounts on the old
    // server, which do not exist here, so they are not carried over; the
    // original actor stays inside each hashed journal entry.
    const keys = ['id', ...fields, 'file_path', 'uploaded_by', 'created_at'];
    const insert = `INSERT INTO documents(${keys.join(',')}) VALUES(${keys.map((_, i) => '$' + (i + 1)).join(',')})`;
    for (const d of a.documents)
      await tx.query(insert, [
        d.id,
        ...fields.map((k) => d[k] ?? null),
        d.file_path ?? null,
        null,
        d.created_at || new Date().toISOString(),
      ]);
    for (const r of a.revisions)
      await tx.query(
        'INSERT INTO document_revisions(id,document_id,snapshot,created_at) VALUES($1,$2,$3::jsonb,$4)',
        [
          r.id,
          r.document_id,
          typeof r.snapshot === 'string'
            ? r.snapshot
            : JSON.stringify(r.snapshot),
          r.created_at,
        ],
      );
    for (const x of a.journal) {
      const e = JSON.parse(x.entry);
      await tx.query(
        'INSERT INTO archive_journal(seq,at,action,document_id,actor,entry,snapshot,prev_hash,hash) VALUES($1,$2,$3,$4,NULL,$5,$6,$7,$8)',
        [
          x.seq,
          String(e.at ?? ''),
          x.action,
          x.document_id,
          x.entry,
          x.snapshot,
          x.prev_hash,
          x.hash,
        ],
      );
    }
    // New IDs continue after the imported ones.
    for (const [table, column] of [
      ['documents', 'id'],
      ['document_revisions', 'id'],
      ['archive_journal', 'seq'],
    ])
      await tx.query(
        `SELECT setval(pg_get_serial_sequence('${table}','${column}'),max(${column})) FROM ${table} HAVING max(${column}) IS NOT NULL`,
      );

    // The imported archive must replay to itself before it is committed.
    const check = await verifyJournal(tx);
    if (!check.ok || check.head !== a.journal_head)
      throw Error(
        'The imported journal does not reproduce the imported documents; nothing was imported.',
      );
    return {
      documents: a.documents.length,
      revisions: a.revisions.length,
      journal: a.journal.length,
      originals: 0,
      head: check.head,
    };
  });
}
