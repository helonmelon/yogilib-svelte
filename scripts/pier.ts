// Usage:
//   npm run pier -- export <empty-dir>         write the public archive to a pier (read-only on the database)
//   npm run pier -- verify <dir>               check a pier offline: hashes, originals, journal chain
//   npm run pier -- verify <file.json>         check a capsule downloaded from the dashboard
//   npm run pier -- import <dir|file.json>     boot an EMPTY archive from a verified pier or capsule
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { database } from '../src/lib/server/db';
import {
  exportPier,
  verifyPier,
  verifyCapsule,
  bootFromPier,
  bootFromCapsule,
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
  try {
    const db = await database();
    const r = dir.endsWith('.json')
      ? await bootFromCapsule(db, JSON.parse(await readFile(dir, 'utf8')))
      : await bootFromPier(db, dir);
    console.log(
      `Archive booted from ${dir}: ${r.documents} documents, ${r.revisions} revisions, ${r.journal} journal entries, ${r.originals} originals.\nJournal head: ${r.head}`,
    );
    process.exit(0);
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
