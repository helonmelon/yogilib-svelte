// Boot an empty Yogilib from a pier or capsule: the Urbit idea that a ship's
// state is a function of its event log, applied to the archive. The source is
// verified first, its documents, revisions and journal are written back under
// their original IDs, and the journal is then replayed against the new
// database. The import is committed only if the replay reproduces every
// document and ends at the source's journal head, so a mirror can prove it
// holds exactly the archive it was booted from.
//
// Import never merges into or overwrites an archive: the target must have no
// documents, revisions or journal entries. Accounts, notes and reading
// positions are never part of a pier, so the new archive starts without them;
// uploader links are dropped because user IDs mean nothing on another host.
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type { DB } from './db';
import { fields } from './archive';
import { GENESIS, journalEnabled, verifyJournal } from './journal';
import {
  CAPSULE_FORMAT,
  verifyCapsule,
  verifyPier,
  type Manifest,
} from './pier';
import { storeOriginal } from './storage';

const ACTIONS = new Set([
  'create',
  'edit',
  'restore',
  'delete',
  'recover',
  'adopt',
]);
const ID = /^\d+$/;

export type BootSource = {
  kind: 'pier' | 'capsule';
  documents: Record<string, any>[];
  revisions: Record<string, any>[];
  journal: Record<string, any>[];
  journal_head: string;
  // sha256 → bytes loader, only for piers.
  original?: (sha256: string) => Promise<{ bytes: Buffer; ext: string } | null>;
};

export type BootResult = {
  kind: 'pier' | 'capsule';
  documents: number;
  revisions: number;
  journal: number;
  originals: number;
  without_original: number;
  journal_head: string;
};

export class BootError extends Error {
  constructor(public problems: string[]) {
    super(problems.join('; '));
  }
}

const lines = (text: string) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

// Reads and verifies a pier directory. Nothing is trusted until verifyPier
// has rechecked every hash and the journal chain.
export async function readPier(dir: string): Promise<BootSource> {
  const v = await verifyPier(dir);
  if (!v.ok) throw new BootError(v.problems);
  const manifest = v.manifest as Manifest;
  const files = new Map(manifest.originals.map((o) => [o.sha256, o.file]));
  const read = async (name: string) =>
    lines(await readFile(join(dir, name), 'utf8'));
  return {
    kind: 'pier',
    documents: await read('documents.jsonl'),
    revisions: await read('revisions.jsonl'),
    journal: await read('journal.jsonl'),
    journal_head: manifest.journal_head,
    original: async (sha256) => {
      const file = files.get(sha256);
      if (!file) return null;
      return {
        bytes: await readFile(join(dir, file)),
        ext: extname(file).toLowerCase(),
      };
    },
  };
}

// A capsule is checked the same way, including the replay of its documents.
export function readCapsule(capsule: any): BootSource {
  const v = verifyCapsule(capsule);
  if (!v.ok) throw new BootError(v.problems);
  return {
    kind: 'capsule',
    documents: capsule.documents ?? [],
    revisions: capsule.revisions ?? [],
    journal: capsule.journal ?? [],
    journal_head: capsule.journal_head,
  };
}

export async function readSource(path: string): Promise<BootSource> {
  if (path.endsWith('.json')) {
    const capsule = JSON.parse(await readFile(path, 'utf8'));
    if (capsule?.format !== CAPSULE_FORMAT)
      throw new BootError(['Not a Yogilib capsule']);
    return readCapsule(capsule);
  }
  return readPier(path);
}

// Shape checks on top of the hash checks: hashes prove the files are the ones
// that were exported, not that an older or hand-made export is well formed.
function shapeProblems(s: BootSource) {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const d of s.documents) {
    if (!ID.test(String(d.id)) || seen.has(String(d.id)))
      problems.push(`Invalid or duplicate document id ${d.id}`);
    seen.add(String(d.id));
    if (typeof d.title !== 'string' || !d.title)
      problems.push(`Document ${d.id} has no title`);
    if (typeof d.created_at !== 'string' || !d.created_at)
      problems.push(`Document ${d.id} has no creation date`);
  }
  for (const r of s.revisions)
    if (
      !ID.test(String(r.id)) ||
      !ID.test(String(r.document_id)) ||
      typeof r.snapshot !== 'object' ||
      r.snapshot === null
    )
      problems.push(`Invalid revision ${r.id}`);
  let last = 0n;
  for (const x of s.journal) {
    if (!ID.test(String(x.seq)) || BigInt(x.seq) <= last) {
      problems.push(`Journal entry ${x.seq} is out of order`);
      break;
    }
    last = BigInt(x.seq);
    let entry: any;
    try {
      entry = JSON.parse(x.entry);
    } catch {}
    if (
      !ACTIONS.has(x.action) ||
      !ID.test(String(x.document_id)) ||
      entry?.action !== x.action ||
      entry?.document_id !== String(x.document_id) ||
      typeof entry?.at !== 'string'
    )
      problems.push(`Journal entry ${x.seq} is malformed`);
  }
  return problems;
}

async function isEmpty(db: DB, journal: boolean) {
  const r = await db.query<{ n: number }>(
    `SELECT (SELECT COUNT(*) FROM (SELECT 1 FROM documents LIMIT 1) a)
          + (SELECT COUNT(*) FROM (SELECT 1 FROM document_revisions LIMIT 1) b)
          ${journal ? '+ (SELECT COUNT(*) FROM (SELECT 1 FROM archive_journal LIMIT 1) c)' : ''} AS n`,
  );
  return Number(r.rows[0]?.n ?? 0) === 0;
}

// Next value of a BIGSERIAL after explicit IDs were inserted.
const resetSequence = (tx: DB, table: string, column: string) =>
  tx.query(
    `SELECT setval(pg_get_serial_sequence('${table}','${column}'), COALESCE((SELECT MAX(${column}) FROM ${table}),0)+1, false)`,
  );

export async function bootArchive(
  db: DB,
  source: BootSource,
): Promise<BootResult> {
  const problems = shapeProblems(source);
  if (problems.length) throw new BootError(problems);
  const journal = await journalEnabled(db);
  if (!journal && source.journal.length)
    throw new BootError([
      'This database has no archive journal yet. Run the reviewed migrations first.',
    ]);
  if (!(await isEmpty(db, journal)))
    throw new BootError([
      'The target archive is not empty. Import only boots a new, empty archive; it never merges or overwrites.',
    ]);

  // Originals are content-addressed, so writing them before the database
  // transaction is safe: a failed import leaves only files that a retry
  // writes again under the same names.
  const paths = new Map<string, string>();
  if (source.original)
    for (const d of source.documents) {
      const sha = d.original_sha256;
      if (!sha || paths.has(sha)) continue;
      const o = await source.original(sha);
      if (o) paths.set(sha, await storeOriginal(sha, o.bytes, o.ext));
    }

  return db.transaction(async (tx) => {
    // Same lock as journal writers, so nothing is appended mid-import.
    if (journal) await tx.query('SELECT pg_advisory_xact_lock(7140101)');
    if (!(await isEmpty(tx, journal)))
      throw new BootError(['The target archive is not empty.']);

    const keys = ['id', ...fields, 'file_path', 'uploaded_by', 'created_at'];
    const insertDocument = `INSERT INTO documents(${keys.join(',')}) VALUES(${keys.map((_, i) => '$' + (i + 1)).join(',')})`;
    let withoutOriginal = 0;
    for (const d of source.documents) {
      const path = d.original_sha256 ? paths.get(d.original_sha256) : '';
      if (d.file_path && !path) withoutOriginal++;
      await tx.query(insertDocument, [
        String(d.id),
        ...fields.map((k) => (d[k] == null ? null : String(d[k]))),
        path || '',
        null,
        d.created_at,
      ]);
    }
    for (const r of source.revisions)
      await tx.query(
        'INSERT INTO document_revisions(id,document_id,snapshot,created_at) VALUES($1,$2,$3,$4)',
        [
          String(r.id),
          String(r.document_id),
          JSON.stringify(r.snapshot),
          r.created_at,
        ],
      );
    // Entry and snapshot text is written back byte for byte, so the chain
    // hashes are the source's own and the head matches the source's head.
    for (const x of source.journal)
      await tx.query(
        'INSERT INTO archive_journal(seq,at,action,document_id,actor,entry,snapshot,prev_hash,hash) VALUES($1,$2,$3,$4,NULL,$5,$6,$7,$8)',
        [
          String(x.seq),
          JSON.parse(x.entry).at,
          x.action,
          String(x.document_id),
          x.entry,
          x.snapshot ?? null,
          x.prev_hash,
          x.hash,
        ],
      );
    await resetSequence(tx, 'documents', 'id');
    await resetSequence(tx, 'document_revisions', 'id');
    if (journal) await resetSequence(tx, 'archive_journal', 'seq');

    // Replay the imported journal against the imported documents. Any
    // difference rolls the whole import back.
    if (journal) {
      const v = await verifyJournal(tx);
      const head = source.journal.at(-1)?.hash ?? GENESIS;
      if (!v.ok || v.head !== head || head !== source.journal_head)
        throw new BootError([
          v.brokenAt
            ? `Journal chain breaks at entry ${v.brokenAt} after import`
            : 'Replaying the journal does not reproduce the imported documents',
        ]);
    }
    return {
      kind: source.kind,
      documents: source.documents.length,
      revisions: source.revisions.length,
      journal: source.journal.length,
      originals: paths.size,
      without_original: withoutOriginal,
      journal_head: source.journal_head,
    };
  });
}
