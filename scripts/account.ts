// Usage:
//   npm run account -- create <email> <viewer|uploader|admin>
// Creates an account and prints a generated password once. Meant for the
// bare-Linux appliance (YOGILIB_DATABASE=embedded), which has no sign-up page.
import { database, isEmbedded } from '../src/lib/server/db';
import { createAccount } from '../src/lib/server/auth';
const [command, email, role] = process.argv.slice(2);
if (command !== 'create' || !email || !role) {
  console.error(
    'Usage: npm run account -- create <email> <viewer|uploader|admin>',
  );
  process.exit(2);
}
if (!isEmbedded() && process.env.YOGILIB_ALLOW_ACCOUNTS !== '1') {
  console.error(
    'Account creation from the console is for YOGILIB_DATABASE=embedded. For another database set YOGILIB_ALLOW_ACCOUNTS=1 explicitly.',
  );
  process.exit(2);
}
try {
  const password = await createAccount(await database(), email, role);
  console.log(`Created ${role} account ${email.trim()}.`);
  console.log(`Password (shown once, change or store it safely): ${password}`);
  process.exit(0);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
