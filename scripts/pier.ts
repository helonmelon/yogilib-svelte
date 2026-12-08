// Usage:
//   npm run pier -- export <empty-dir>   write the public archive to a pier (read-only on the database)
//   npm run pier -- verify <dir>         check a pier offline: hashes, originals, journal chain
//   npm run pier -- verify <file.json>   check a capsule downloaded from the dashboard
//   npm run pier -- import <dir|file.json>
//                                        boot an EMPTY archive from a pier or capsule (see docs/bare-linux.md)
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { database, isDemo, isEmbedded } from '../src/lib/server/db';
import {
  exportPier,
  importCapsule,
  importPier,
  verifyPier,
  verifyCapsule,
} from '../src/lib/server/pier';
const [command, target] = process.argv.slice(2);
if (!['export', 'verify', 'import'].includes(command ?? '') || !target) {
  console.error(
    'Usage: npm run pier -- export <empty-dir> | verify <dir or capsule.json> | import <dir or capsule.json>',
  );
  process.exit(2);
}
const dir = resolve(target);
if (command === 'import') {
  // Import only writes into an empty archive, but an external database still
  // needs the same explicit opt-in as migrations.
  if (!isEmbedded() && !isDemo() && process.env.YOGILIB_ALLOW_IMPORT !== '1') {
    console.error(
      'Import into an external database is disabled. Use YOGILIB_DATABASE=embedded, or set YOGILIB_ALLOW_IMPORT=1 for an empty, backed-up development database.',
    );
    process.exit(2);
  }
  const db = await database();
  try {
    const r = dir.endsWith('.json')
      ? await importCapsule(db, JSON.parse(await readFile(dir, 'utf8')))
      : await importPier(db, dir);
    console.log(
      `Imported ${r.documents} documents, ${r.revisions} revisions, ${r.journal} journal entries and ${r.originals} originals.`,
    );
    if (r.missing_originals)
      console.warn(
        `${r.missing_originals} document(s) referred to an original that the backup does not contain; they were imported without one.`,
      );
    console.log(`Journal head: ${r.journal_head}`);
    console.log(
      r.verified
        ? 'Replay verified: the journal chain is intact and reproduces every document.'
        : 'Imported, but the replay check did not fully match. Run the dashboard verify for details.',
    );
    process.exit(r.verified ? 0 : 1);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
if (command === 'verify' && dir.endsWith('.json')) {
  const c = verifyCapsule(JSON.parse(await readFile(dir, 'utf8')));
  console.log(
    c.ok
      ? 'Capsule verified: the journal chain and documents match.'
      : 'Capsule problems:\n- ' + c.problems.join('\n- '),
  );
  process.exit(c.ok ? 0 : 1);
}
if (command === 'export') {
  const m = await exportPier(await database(), dir);
  console.log(
    `Pier written to ${dir}: ${m.counts.documents} documents, ${m.counts.revisions} revisions, ${m.counts.journal} journal entries, ${m.counts.originals} originals.`,
  );
  if (m.counts.missing_originals)
    console.warn(
      `${m.counts.missing_originals} original file(s) could not be read and are not in the pier.`,
    );
}
const v = await verifyPier(dir);
console.log(
  v.ok
    ? 'Pier verified: every hash matches.'
    : 'Pier problems:\n- ' + v.problems.join('\n- '),
);
process.exit(v.ok ? 0 : 1);
