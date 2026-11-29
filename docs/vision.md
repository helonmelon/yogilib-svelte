# Yogilib vision: a library that outlives its servers

Drafted 2026-11-29. This document sets the long-term direction. It does not describe features that already exist. For what exists today, see `projectmap.md`.

Yogilib is a time capsule. It holds Yogi Narharinath's works and Nepal's historical record, and it has to stay trustworthy and readable for decades, through changes of host, maintainer and technology. That one goal shapes every decision below.

## 1. What we take from Urbit

Urbit rebuilt personal computing around a few strict ideas. Yogilib takes the ideas that fit an archive and leaves out the rest (Hoon, Nock, Azimuth address space).

> Note: the Urbit docs site (docs.urbit.org) was not reachable from the session that wrote this draft. The principles below are summarised from general knowledge of Urbit's design (Arvo, Vere, Clay). Check them against the docs before quoting them.

| Urbit principle                          | What it means there                                                                                      | What it means for Yogilib                                                                                                                                                                |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **State is a function of the event log** | Arvo's state is the result of replaying every event since boot. Snapshots exist only to speed things up. | Every archive change goes into the **chronicle**, an append-only log of events. Database tables are a fast, rebuildable view of that log. _(First step shipped in this change, see §3.)_ |
| **Determinism**                          | The same events always produce the same state.                                                           | Event payloads use canonical JSON with sorted keys, and hashes are computed over them. Replaying the log on another machine must give the same archive.                                  |
| **Single-level store / "pier"**          | A ship's whole life is one directory, the pier. Copy the pier and you have moved the computer.           | Long term, one Yogilib data directory holds the event log, the derived database and the original files. Backing up or moving the library means copying that directory.                   |
| **Clay: versioned, typed filesystem**    | Every file revision is kept and referenced by content.                                                   | Revisions are already kept. Next, originals (PDFs, scans) are addressed by SHA-256, so a file's name is a proof of what it contains.                                                     |
| **Runtime as a thin shell**              | Vere, the runtime, handles I/O on Unix. Arvo, the logic, is portable.                                    | Keep a strict boundary: `lib/server/archive.ts` + `chronicle.ts` are the "kernel". HTTP, Postgres and S3 are replaceable drivers ("vanes").                                              |
| **Over-the-air upgrades**                | The kernel upgrades itself without losing state.                                                         | Migrations stay additive and idempotent. A new version must replay old events. Event kinds are versioned and never reused.                                                               |
| **Permanence and ownership**             | You own your node, and the network does not own you.                                                     | An exported archive is self-describing and verifiable. Anyone holding a copy can check it against the published chronicle head hash.                                                     |
| **Calm computing**                       | Software that is quiet, legible and small.                                                               | The compact saffron interface stays. Prefer fewer, deeper features over feature creep.                                                                                                   |

### Toward a program that runs on bare Linux

The goal is for Yogilib to become a self-contained appliance. These steps are in order, and none of them is scheduled yet:

1. **Today.** Node server, external Postgres (Neon), S3 or disk for originals.
2. **Self-hosted pier.** `yogilib --pier /var/lib/yogilib`: embedded PGlite, local originals and the chronicle in one directory. It runs on any Linux box as a systemd unit. PGlite already powers development mode, so most of this exists.
3. **Replayable core.** `yogilib replay` rebuilds the database from the chronicle alone, and CI checks that replay matches the live tables.
4. **Single binary.** Bundle the server as one Node SEA (single executable application) or Bun executable, with no npm on the host.
5. **Appliance image.** A minimal Linux image (Alpine or Buildroot) that boots straight into Yogilib. It is for libraries, monasteries and schools with a Raspberry Pi-class machine and unreliable internet.
6. **Federation (optional).** Piers can sync from each other by exchanging chronicle entries after a known head hash, like Urbit ships subscribing to each other.

## 2. Pillars and roadmap

### A. Seamless onboarding

- First visit: one quiet welcome panel in the reader's language (Nepali or English), with three doors: _Read_, _Search_, _Contribute_. It can be dismissed and is remembered on the device.
- Sign-in without passwords: Google OAuth (the placeholder is already there), then email magic links. Contributor accounts are invited by an admin and never self-promoted.
- A guided first contribution: an upload wizard (file → metadata → script conversion → preview), with drafts saved automatically.
- Accessibility: Devanagari-first typography, low-bandwidth mode and offline reading for rural readers.

### B. Robust data management

- ✅ **Chronicle** (this change): a hash-chained, append-only record of every archive change, recorded in the same transaction as the change.
- ✅ **Verification**: `GET /api/chronicle/verify` (admin) walks the chain and reports the first broken link.
- ✅ **Export**: `GET /api/export` (admin) returns a self-describing JSON snapshot tied to the chronicle head. It contains no accounts, passwords, notes or reading positions.
- Next: content-addressed originals (SHA-256), fixity checks on a schedule, and a `replay` command.
- Next: a typed confirmation and an automatic export before "Delete all documents".
- Next: standard metadata (Dublin Core fields, persistent identifiers per document) so other libraries and archives can harvest records over OAI-PMH.

### C. Encyclopedia scale (the Wikipedia ambition)

- Entity pages for people, places, events and works, linked from documents by tags.
- Cross-links and backlinks between documents ("what links here").
- Talk pages and review queues: contributors propose, reviewers accept. Every accepted change becomes a chronicle event.
- Citations that point to a document version and passage (the version hash already exists).
- Full-text search across Nepali and English, with transliteration (search "narharinath" and find "नरहरिनाथ").

### D. AI features (careful, attributed, optional)

AI must never rewrite original archive material. It produces _derived, labelled_ layers next to the original.

- OCR and transcription of scanned originals into editable text, which a human reviews before it is published.
- Summaries and English or Nepali translations, shown as clearly labelled machine output with a link to the original.
- Ask the archive: answers grounded only in archive passages, with citations to document and passage.
- Metadata suggestions (date, people, places) for uploaders, who accept or reject them.
- Provider: the Claude API (Anthropic) behind a server-side module `lib/server/ai.ts`. Keys stay on the server, calls are rate-limited per user, and AI-derived content is recorded in the chronicle as its own event kind (`derived.*`) with the model name.

### E. Payments and support

Payments fund the archive through donations, memberships and print-on-demand. They never gate reading the public archive.

**Gateway reality check (verify before building):**

| Gateway                    | Region        | Notes                                                                                                                                                                                                                                                                             |
| -------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| eSewa                      | Nepal         | Largest Nepali wallet. Merchant API with redirect plus server-side verification.                                                                                                                                                                                                  |
| Khalti                     | Nepal         | Wallet, bank and card. Clean REST "ePayment" API.                                                                                                                                                                                                                                 |
| Fonepay                    | Nepal         | Network-wide QR payments from bank apps. Also the channel for Nepal–India UPI QR acceptance.                                                                                                                                                                                      |
| ConnectIPS                 | Nepal         | Direct bank transfer run by Nepal Clearing House.                                                                                                                                                                                                                                 |
| PhonePe / Google Pay (UPI) | India         | Indian UPI apps. A Nepal-based merchant receives them through the cross-border UPI linkage (via Fonepay), not by integrating PhonePe or Google Pay directly. Confirm eligibility with the acquiring bank.                                                                         |
| Stripe / PayPal            | International | Neither currently onboards Nepal-registered merchants for receiving payments. International cards would need a supported foreign entity, a Merchant of Record service (e.g. Paddle or Lemon Squeezy), or card acceptance through a Nepali acquirer (e.g. a bank payment gateway). |

**Architecture:** one `PaymentProvider` interface (`createCheckout`, `verify`, `webhook`) with an adapter per gateway. The server verifies every payment with the gateway; the client's word is never enough. Amounts are stored in integer paisa or cents. No card data ever touches Yogilib. Each confirmed payment is a ledger row (not in the public chronicle, which holds archive facts only).

**Requires owner decisions before any code:** which legal entity receives funds, merchant accounts for each gateway, tax and receipt requirements, and whether international cards are needed in year one.

## 3. Shipped in this change

- `migrations/002-chronicle.sql`: an additive table, `chronicle`. It must be reviewed before `npm run db:migrate` on Neon.
- `src/lib/server/chronicle.ts`: canonical JSON, SHA-256 chaining, serialised appends, paging and verification.
- `src/lib/server/export.ts`: the admin archive export.
- `migrate()` now applies every `migrations/NNN-*.sql` in order. Each migration is idempotent.
- Archive changes (create, update, restore, delete, clear) are recorded in the same transaction as the change.

**Owner decision needed.** The chronicle keeps the full content of every created or updated document, so history stays verifiable after a deletion. The chain commits to a SHA-256 _digest_ of each payload rather than the payload itself. That means a payload can later be redacted (set to `NULL`) for legal or privacy reasons without breaking verification. No redaction endpoint exists yet. Decide who may redact, and whether a redaction must itself be recorded as an event.
