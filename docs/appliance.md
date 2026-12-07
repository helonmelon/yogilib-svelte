# Yogilib as a bare-Linux appliance

Status: first working version (stage 6 of `vision.md`), 2026-12-07. Tested by
the automated suite and a command-line rehearsal; **not yet run on a real
server under systemd**. Nothing here is deployed.

The aim, borrowed from Urbit: the whole archive is one program and one data
directory on an ordinary Linux machine, with no cloud database, container
platform or managed storage. Like an Urbit ship, it can be rebuilt anywhere
from its own history.

| Urbit                         | Yogilib appliance                                                                   |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| Vere: one runtime process     | `node build`, started by systemd                                                    |
| The pier: one directory       | `YOGILIB_HOME`: `pg/` (embedded Postgres, PGlite) and `originals/`                  |
| State = replay of the log     | `npm run pier -- import` refills an empty archive and commits only if it replays    |
| Clay: content is never edited | Imported originals are stored as `originals/<sha256>.<ext>` and never deleted       |
| Portable identity             | Document IDs and the journal head hash are identical on every mirror of the archive |

## How it works

- **Data directory.** When `YOGILIB_HOME` is set and `DATABASE_URL` is not, the
  server opens an embedded PGlite database in `$YOGILIB_HOME/pg`, applies the
  additive migrations in `migrations/` on start (the database is local to the
  machine, not an external Postgres) and stores uploads in
  `$YOGILIB_HOME/originals`. No demo data or demo accounts are created. If
  `DATABASE_URL` is set it wins, and external Postgres still migrates only
  through an explicit, reviewed `npm run db:migrate`.
- **Booting from a pier.** `npm run pier -- import <pier-dir>` verifies the
  pier (every hash and the journal chain), stores each original under its
  SHA-256, then in one transaction copies documents (same IDs), revisions and
  the journal (byte for byte, so the head hash is unchanged), moves the ID
  counters past the imported IDs, and replays the journal against the
  imported documents. Any mismatch rolls the whole import back.
- **Booting from a capsule.** `npm run pier -- import <capsule.json>` does the
  same with a dashboard download. Capsules carry no originals, so documents
  keep their recorded file paths.
- **Never overwrites.** Import refuses any database that already holds
  documents, revisions or journal entries. There is no reset command.
- **Accounts are not archive data.** Piers and capsules never carry passwords,
  sessions, notes or reading positions. Create the first admin with
  `npm run admin -- <email>`; it prints a random password once and never
  changes an existing account. The `uploaded_by` of imported documents is
  cleared, because those user IDs belonged to the old server; who made each
  change stays inside the hashed journal entries.

## Install (sketch, Debian/Ubuntu)

```sh
# 1. Node 22+ and a service user
sudo useradd --system --home /var/lib/yogilib --shell /usr/sbin/nologin yogilib

# 2. The app (keep dev dependencies: the pier and admin commands use tsx)
sudo git clone <repo> /opt/yogilib && cd /opt/yogilib
sudo npm ci && sudo npm run build

# 3. Boot the archive from a verified pier (service stopped)
sudo -u yogilib env YOGILIB_HOME=/var/lib/yogilib npm run pier -- import /path/to/pier
sudo -u yogilib env YOGILIB_HOME=/var/lib/yogilib npm run admin -- you@example.org

# 4. Service: edit ORIGIN in the unit first
sudo cp deploy/yogilib.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now yogilib
```

Put TLS in front with Caddy (`reverse_proxy 127.0.0.1:3000`) or another
reverse proxy. Optional AI and payment keys go in `/etc/yogilib/env`
(mode 600), never in Git.

## Backups

PGlite allows one process per data directory, so the pier commands cannot run
while the service is up. Until a live export exists:

- **From the running server:** an admin downloads a capsule from the
  dashboard (`/api/journal/export`). It verifies offline and can boot a new
  archive, but carries no originals.
- **Complete:** `systemctl stop yogilib`, then
  `npm run pier -- export /backups/pier-$(date +%F)` as the `yogilib` user,
  then `systemctl start yogilib`. Or copy all of `/var/lib/yogilib` while
  stopped.

Every restore uses the same path as starting a new mirror: `pier -- import`
into an empty `YOGILIB_HOME`.

## Not done yet

1. Run this on a real Linux host under systemd and record the result.
2. A live pier export from the running server (so backups need no downtime),
   then a systemd timer for nightly piers and a published journal head.
3. PGlite performance and durability limits for large archives: past a few
   thousand documents or concurrent editors, use a local Postgres server via
   `DATABASE_URL` instead.
4. A single binary (Node SEA or similar) and peer mirrors that sync journals
   from the head hash.
