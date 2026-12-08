# Running Yogilib on a bare Linux machine

Status: groundwork, added 2026-12-08. Not yet tried on a real server. Nothing here is deployed, and running it in production needs explicit authorization (see `CLAUDE.md`).

This is stage 6 of `vision.md`. Yogilib runs as one Node process that keeps everything in one data directory, with no cloud database, container platform or object store. Urbit ships run the same way: one process on an ordinary Unix host, holding the whole ship in one pier directory.

## The data directory

```
/var/lib/yogilib/          YOGILIB_HOME
├─ pg/                     embedded Postgres (PGlite), migrated on start
└─ originals/              uploaded originals; imported ones are named <sha256>.<ext>
```

Set `YOGILIB_DATABASE=embedded` and `YOGILIB_HOME`. Embedded mode differs from `npm run dev` (`YOGILIB_DATABASE=pglite`) in three ways:

- There is no sample document and there are no demo accounts or demo sign-in buttons.
- The directory belongs to this program, so the additive migrations in `migrations/` apply on start. External Postgres still never migrates automatically.
- Only one process can open it. A `yogilib.pid` file in `pg/` makes a second process (for example a console command while the service is running) stop with a clear message. If the process that wrote the file is gone, the lock is taken over.

`YOGILIB_LOCAL_DB` and `YOGILIB_UPLOAD_DIR` still override the two subdirectories. Setting `S3_BUCKET` still sends originals to S3, which defeats the purpose here.

## Install (sketch)

```sh
# as root, on Debian/Ubuntu with Node 22+
useradd --system --home /var/lib/yogilib yogilib
git clone <repository> /opt/yogilib && cd /opt/yogilib
npm ci && npm run build
cp deploy/yogilib.service /etc/systemd/system/   # edit ORIGIN first
```

Before the first start, create the first admin. The appliance has no sign-up page.

```sh
sudo -u yogilib env YOGILIB_DATABASE=embedded YOGILIB_HOME=/var/lib/yogilib \
  npm run account -- create keeper@example.org admin
```

The password is printed once and stored only as a bcrypt hash. Then start the service:

```sh
systemctl daemon-reload && systemctl enable --now yogilib
```

The process listens on `127.0.0.1:3000`. Put a TLS proxy in front of it: `deploy/Caddyfile` is a minimal Caddy configuration with automatic HTTPS and the 32 MB upload limit.

The unit runs as an unprivileged user, may write only `/var/lib/yogilib`, and reads optional AI and payment keys from `/etc/yogilib/env`.

## Booting from a backup

An empty appliance can be rebuilt from a pier (`npm run pier -- export`) or from a capsule downloaded from the dashboard. Urbit calls this booting a ship from its event log.

```sh
systemctl stop yogilib
sudo -u yogilib env YOGILIB_DATABASE=embedded YOGILIB_HOME=/var/lib/yogilib \
  npm run pier -- import /path/to/pier        # or /path/to/capsule.json
systemctl start yogilib
```

Import (`importArchive` in `src/lib/server/pier.ts`):

1. Verifies the pier or capsule first: file hashes, originals and the journal chain. A pier that does not verify is not imported.
2. Refuses unless the archive is empty, with no documents, revisions or journal entries. It never merges into or overwrites an existing archive.
3. Writes documents, revisions and journal entries under their original IDs in one transaction. Journal entries keep their exact stored text, so the hash chain and its head are the same as on the source machine.
4. Stores originals under their content address. A pier carries originals. A capsule does not, so its documents arrive without them, and the command says how many.
5. Moves the ID sequences past the imported rows, then replays the journal against the documents and reports whether the result matches and which journal head it ended on.

Accounts, sessions, notes and reading positions are never in a backup, so they are not restored. Imported documents have no uploader, because an old user ID could otherwise give edit rights to whoever gets that ID on the new machine. The journal still holds the historical actor inside its hashed entries.

Import against an external database needs `YOGILIB_ALLOW_IMPORT=1`, the same kind of opt-in as migrations. It still refuses a non-empty archive. Never point it at live Neon.

## Backups

The data directory is one folder, so a stopped service can be backed up by copying `/var/lib/yogilib`. While the service runs, use the dashboard capsule download. A separate `npm run pier -- export` process cannot open the embedded database while the service holds it.

## Not done yet

- Nightly self-backup **inside** the running process (a pier written to `/var/lib/yogilib/piers/`, with the journal head published), since a second process cannot open the embedded database.
- Password change and reset from the web interface. Today the console creates accounts with a generated password.
- Testing on a real Debian or Ubuntu host with systemd and Caddy, including restart and power-loss behaviour of PGlite's data directory.
- A single executable (Node SEA) and an immutable OS image.
- Peer mirrors that follow another archive's journal from its head.
