// Create a sign-in account on this server, for example the first admin of a
// freshly booted appliance (piers never carry accounts).
//   npm run admin -- <email> [viewer|uploader|admin]
// A random password is generated and printed once. Existing accounts are never
// changed by this script.
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { database } from '../src/lib/server/db';
const [email, role = 'admin'] = process.argv.slice(2);
if (
  !email ||
  !/^[^\s@]+@[^\s@]+$/.test(email) ||
  !['viewer', 'uploader', 'admin'].includes(role)
) {
  console.error('Usage: npm run admin -- <email> [viewer|uploader|admin]');
  process.exit(2);
}
const db = await database();
const password = randomBytes(12).toString('base64url');
const r = await db.query(
  'INSERT INTO users(email,password_hash,role) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id',
  [email.trim(), await bcrypt.hash(password, 10), role],
);
if (!r.rows.length) {
  console.error(`An account for ${email} already exists; it was not changed.`);
  process.exit(1);
}
console.log(
  `Created ${role} account ${email}.\nPassword (shown once): ${password}`,
);
process.exit(0);
