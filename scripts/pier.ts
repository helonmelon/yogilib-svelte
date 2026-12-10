// Usage:
//   npm run pier -- export <empty-dir>   write the public archive to a pier (read-only on the database)
//   npm run pier -- verify <dir>         check a pier offline: hashes, originals, journal chain
//   npm run pier -- verify <file.json>   check a capsule downloaded from the dashboard
//   npm run pier -- import <dir|file.json> --home <new-dir>
//                                        boot a new archive in a local data directory
//                                        (<new-dir>/pg and <new-dir>/originals) and replay its journal
//   YOGILIB_ALLOW_IMPORT=1 npm run pier -- import <dir|file.json>
//                                        the same into the empty, already migrated DATABASE_URL
import { resolve, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { database, openHome } from '../src/lib/server/db';
import { exportPier, verifyPier, verifyCapsule } from '../src/lib/server/pier';
import { BootError, bootArchive, readSource } from '../src/lib/server/boot';
const args = process.argv.slice(2);
const homeAt = args.indexOf('--home');
const home = homeAt >= 0 ? args.splice(homeAt, 2)[1] : undefined;
const [command, target] = args;
if (
  !['export', 'verify', 'import'].includes(command ?? '') ||
  !target ||
  (homeAt >= 0 && !home)
) {
  console.error(
    'Usage: npm run pier -- export <empty-dir> | verify <dir or capsule.json> | import <dir or capsule.json> --home <new-dir>',
  );
  process.exit(2);
}
const dir = resolve(target);
if (command === 'import') {
  let db;
  if (home) {
    process.env.YOGILIB_UPLOAD_DIR = join(resolve(home), 'originals');
    db = await openHome(join(resolve(home), 'pg'));
  } else {
    if (process.env.YOGILIB_ALLOW_IMPORT !== '1') {
      console.error(
        'Import into DATABASE_URL is disabled. Use --home <new-dir>, or set YOGILIB_ALLOW_IMPORT=1 for an empty, migrated database.',
      );
      process.exit(2);
    }
    db = await database();
  }
  try {
    const r = await bootArchive(db, await readSource(dir));
    console.log(
      `Booted from ${r.kind}: ${r.documents} documents, ${r.revisions} revisions, ${r.journal} journal entries, ${r.originals} originals.`,
    );
    console.log(`Journal replayed; head ${r.journal_head}`);
    if (r.without_original)
      console.warn(
        `${r.without_original} document(s) had an original that was not in the ${r.kind}; they are imported without it.`,
      );
    process.exit(0);
  } catch (e) {
    if (!(e instanceof BootError)) throw e;
    console.error('Import refused:\n- ' + e.problems.join('\n- '));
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
