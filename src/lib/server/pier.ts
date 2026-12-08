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
import { putOriginal, readMedia } from './storage';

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
// Booting from a pier or capsule.
//
// Like an Urbit ship booting from its event log, an empty Yogilib archive can
// be rebuilt from a pier (or a capsule) on any machine. The source is verified
// first, then documents, revisions and journal entries are written back under
// their original IDs, with the journal's exact stored text, so the hash chain
// and its head are the same as on the machine that made the backup. The
// result is then checked by replaying the journal against the documents.
//
// Import only ever writes into an empty archive: it refuses if any document,
// revision or journal entry exists, so it can never overwrite or merge into a
// live archive. Accounts are never part of a backup, so imported documents
// have no uploader (an old user ID could otherwise grant rights to whoever
// receives that ID on the new machine) and journal rows keep their actor only
// inside the hashed entry text.

export type ImportSource = {
  journal_head: string;
  documents: Record<string, any>[];
  revisions: Record<string, any>[];
  journal: Record<string, any>[];
  // sha256 -> stored file name inside the pier (absent for capsules)
  original?: (sha256: string) => Promise<{ bytes: Buffer; ext: string } | null>;
};
export type ImportResult = {
  documents: number;
  revisions: number;
  journal: number;
  originals: number;
  missing_originals: number;
  journal_head: string;
  verified: boolean;
};

const ID = /^\d+$/;
const ACTIONS = new Set([
  'create',
  'edit',
  'restore',
  'delete',
  'recover',
  'adopt',
]);

export async function importArchive(
  db: DB,
  source: ImportSource,
): Promise<ImportResult> {
  for (const d of source.documents)
    if (!ID.test(String(d.id))) throw Error(`Invalid document id ${d.id}`);
  for (const r of source.revisions)
    if (!ID.test(String(r.id)) || !ID.test(String(r.document_id)))
      throw Error(`Invalid revision ${r.id}`);
  for (const j of source.journal)
    if (!ID.test(String(j.seq)) || !ACTIONS.has(j.action))
      throw Error(`Invalid journal entry ${j.seq}`);

  let originals = 0;
  let missing = 0;
  const stored = new Map<string, string>();
  const result = await db.transaction(async (tx) => {
    const journaled = await journalEnabled(tx);
    if (source.journal.length && !journaled)
      throw Error(
        'This database has no archive journal yet. Apply the reviewed migrations first.',
      );
    await tx.query('SELECT pg_advisory_xact_lock(7140101)');
    const counts = await tx.query<{ n: string }>(
      `SELECT ((SELECT count(*) FROM documents)+(SELECT count(*) FROM document_revisions)${journaled ? '+(SELECT count(*) FROM archive_journal)' : ''})::text AS n`,
    );
    if (counts.rows[0].n !== '0')
      throw Error(
        'Refusing to import into an archive that already has documents, revisions or journal entries.',
      );

    const keys = ['id', ...fields, 'file_path', 'uploaded_by', 'created_at'];
    const insert = `INSERT INTO documents(${keys.join(',')}) VALUES(${keys.map((_, i) => '$' + (i + 1)).join(',')})`;
    for (const d of source.documents) {
      let filePath = '';
      const sha = d.original_sha256;
      if (sha && source.original) {
        if (!stored.has(sha)) {
          const found = await source.original(sha);
          if (found) {
            stored.set(sha, await putOriginal(sha + found.ext, found.bytes));
            originals++;
          }
        }
        filePath = stored.get(sha) ?? '';
      }
      if (d.file_path && !filePath) missing++;
      await tx.query(insert, [
        String(d.id),
        ...fields.map((k) => d[k] ?? null),
        filePath,
        null,
        d.created_at || new Date().toISOString(),
      ]);
    }
    for (const r of source.revisions)
      await tx.query(
        'INSERT INTO document_revisions(id,document_id,snapshot,created_at) VALUES($1,$2,$3,$4)',
        [
          String(r.id),
          String(r.document_id),
          typeof r.snapshot === 'string'
            ? r.snapshot
            : JSON.stringify(r.snapshot),
          r.created_at,
        ],
      );
    for (const j of source.journal) {
      const entry = JSON.parse(j.entry);
      await tx.query(
        'INSERT INTO archive_journal(seq,at,action,document_id,actor,entry,snapshot,prev_hash,hash) VALUES($1,$2,$3,$4,NULL,$5,$6,$7,$8)',
        [
          String(j.seq),
          String(entry.at ?? ''),
          j.action,
          j.document_id == null ? null : String(j.document_id),
          j.entry,
          j.snapshot ?? null,
          j.prev_hash,
          j.hash,
        ],
      );
    }
    // New rows continue after the imported IDs.
    for (const [table, column] of [
      ['documents', 'id'],
      ['document_revisions', 'id'],
      ...(journaled ? [['archive_journal', 'seq']] : []),
    ])
      await tx.query(
        `SELECT setval(pg_get_serial_sequence('${table}','${column}'), COALESCE((SELECT max(${column}) FROM ${table}),0)+1, false)`,
      );
    return {
      documents: source.documents.length,
      revisions: source.revisions.length,
      journal: source.journal.length,
    };
  });

  const check = await verifyJournal(db);
  return {
    ...result,
    originals,
    missing_originals: missing,
    journal_head: check.head,
    verified:
      check.ok &&
      check.head === source.journal_head &&
      (!source.journal.length || !check.replay?.unlogged.length),
  };
}

export async function importPier(db: DB, dir: string) {
  const v = await verifyPier(dir);
  if (!v.ok)
    throw Error('The pier does not verify:\n- ' + v.problems.join('\n- '));
  const read = async (name: string) =>
    lines(await readFile(join(dir, name), 'utf8'));
  const files = new Map(v.manifest!.originals.map((o) => [o.sha256, o.file]));
  return importArchive(db, {
    journal_head: v.manifest!.journal_head,
    documents: await read('documents.jsonl'),
    revisions: await read('revisions.jsonl'),
    journal: await read('journal.jsonl'),
    original: async (sha) => {
      const file = files.get(sha);
      if (!file) return null;
      const bytes = await readFile(join(dir, file));
      // verifyPier checked this hash; check again in case the pier changed.
      if (sha256(bytes) !== sha) throw Error(`${file} changed during import`);
      return { bytes, ext: extname(file).toLowerCase() };
    },
  });
}

export async function importCapsule(db: DB, capsule: any) {
  const v = verifyCapsule(capsule);
  if (!v.ok)
    throw Error('The capsule does not verify:\n- ' + v.problems.join('\n- '));
  return importArchive(db, {
    journal_head: capsule.journal_head,
    documents: capsule.documents ?? [],
    revisions: capsule.revisions ?? [],
    journal: capsule.journal ?? [],
  });
}
