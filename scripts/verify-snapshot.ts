// Verify a Yogilib archive snapshot offline: npm run snapshot:verify -- file.json
// Needs no database, network or server — only Node and the file itself.
import { readFile } from 'node:fs/promises';
import { verifySnapshot } from '../src/lib/server/snapshot';

const file = process.argv[2];
if (!file) {
  console.error('Usage: npm run snapshot:verify -- <snapshot.json>');
  process.exit(2);
}
const snapshot = JSON.parse(await readFile(file, 'utf8'));
const { ok, errors } = verifySnapshot(snapshot);
if (ok) {
  console.log(
    `OK  ${snapshot.counts.documents} documents, ${snapshot.counts.revisions} revisions`,
  );
  console.log(`    root ${snapshot.root}`);
  console.log(`    created ${snapshot.created_at}`);
} else {
  for (const e of errors) console.error('FAIL ' + e);
  process.exit(1);
}
