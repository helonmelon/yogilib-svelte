# Yogilib vision: a library built as a time capsule

Draft, 2026-12-04. This is a direction, not a list of finished features. What is built today is marked **Built**; everything else is a plan that needs review before work starts.

## 1. What Yogilib should become

A public library for Yogi Narharinath's works and Nepal's historical material that:

- anyone can open and read in seconds, with no account,
- keeps every version of every document, permanently and verifiably,
- grows into a reference as broad as an encyclopedia, with linked people, places, dates and sources,
- offers AI help with reading and finding material, but never rewrites the originals,
- accepts support (donations, memberships) through international and Nepali payment gateways,
- can eventually run as a single, self-contained program on a bare Linux machine and still open in 100 years.

## 2. Ideas borrowed from Urbit

Urbit rebuilds the personal computer as one small program whose whole state comes from an ordered log of events. The live Urbit documentation (docs.urbit.org) could not be reached from this run's network sandbox, so the summary below is from prior knowledge of Urbit's published design. Re-check it against the docs before treating it as a specification.

| Urbit idea | What it means there | What Yogilib takes from it |
| --- | --- | --- |
| **The event log is the computer** | Arvo is a pure function: `state = fold(events)`. The log is the source of truth; snapshots are just caches. | Every archive change is an event in an append-only ledger. The `documents` table is a fast view of that ledger. |
| **Determinism** | The same events always produce the same state. | Events are hashed from canonical JSON with sorted keys, so any copy can recompute and confirm the history. |
| **Permanence ("a computer for life")** | Your ship and its data outlive any one host or vendor. | Deletion removes a document from view, never from history. Originals should be content-addressed so their names never change. |
| **The pier** | All of a ship's state lives in one portable directory. | Goal: one `yogilib/` data directory (embedded Postgres, originals, ledger) that can be copied to another machine and resumed. |
| **Small, frozen core** | Nock is tiny and meant to be frozen; complexity lives in upgradable layers above it. | Keep a small, stable core (ledger format, document schema, file addressing) and keep the website, AI and payments as replaceable layers on top. |
| **Identity you own** | Azimuth identities are owned, not rented from a platform. | Longer term: let contributors sign their changes with keys they hold, so authorship is provable without trusting the server. |
| **Calm software** | No feeds, no engagement traps; the user's machine serves the user. | No ads or dark patterns. AI and payments are opt-in and never block reading. |

## 3. Data management

**Built (this change):**

- `migrations/002-ledger.sql` adds the `archive_events` table. It is additive and safe on the existing archive.
- `src/lib/server/ledger.ts` records `document.created`, `document.edited`, `document.restored` and `document.deleted` in the same database transaction as the change. Each event stores a full snapshot of the document and the SHA-256 hash of the previous event, so the history forms a chain.
- Deleting a document, including **Delete all documents**, now leaves its last text and metadata in the ledger. Original files are still removed from storage. Content-addressing (below) is what will let us keep originals too.
- Admins see the ledger and an integrity check on `/dashboard`. The API exposes `GET /api/ledger` and `GET /api/ledger/verify` (admin only). The check recomputes every hash and reports the first broken or missing event.
- `migrate()` now applies every numbered file in `migrations/` in order. External databases still need `npm run db:migrate` with `YOGILIB_ALLOW_MIGRATIONS=1`, after a human has reviewed the SQL.

**Next:**

1. Store originals under their SHA-256 hash (`files/ab/cd/<hash>.pdf`), never overwrite them, and record the hash in the ledger. Deleting a document hides the file instead of erasing it. Garbage collection becomes a separate, explicit admin action.
2. **Capsule export:** an admin download that bundles the ledger, the current documents and the originals' hashes as one signed archive that can be checked offline.
3. **Replay:** a script that rebuilds `documents` from the ledger alone, run in CI to prove the ledger really is the source of truth.
4. Record notes and reading positions as private events too, so one sync model covers both devices and server.
5. Backfill: one `document.imported` event per existing live document, so the live archive's history starts from a known, hashed state.

## 4. Becoming an encyclopedia-scale library

- **Linked entities:** people, places, events and works as their own pages, linked to the documents that mention them. Store links as ledger events.
- **Citations:** every page gets a stable citation (title, ledger hash, date) that readers can copy.
- **Talk and review:** a proposed edit becomes a pending event that an admin approves. This is how Wikipedia-style openness can work without risking the originals.
- **Real search:** Devanagari-aware tokenisation, Preeti/ITRANS/romanised variants of the same query, and OCR text for scanned originals.
- **Open by default:** public JSON and OAI-PMH feeds so other libraries can mirror the archive. Mirrors protect a time capsule.

## 5. Seamless onboarding

**Built (this change):** a first-visit welcome card on the archive homepage (English and Nepali). It says reading is free and needs no account, that search works in English and Devanagari, and that signing in keeps notes and reading position. It is dismissed once per browser and never blocks the archive.

**Next:**

1. Real Google sign-in (server-side OAuth) and email magic links, so readers never have to invent a password.
2. Self-registration as a **viewer** only. Uploader and admin roles stay granted by admins and enforced on the server.
3. Pick the reading language on first visit and remember it with the account.
4. A short contributor walkthrough on `/upload` (category, script, original file, converter).

## 6. AI features (planned; nothing calls an AI model yet)

Rules: AI output is always labelled, stored separately from archive text, never written into `body_html`, and never needed for reading. It runs on the server, so keys never reach browsers or the mobile app. It stays off unless an admin configures a provider.

| Feature | Who | Notes |
| --- | --- | --- |
| Ask the archive (answers that cite passages) | Readers | Retrieval over passages with `/document/:id#passage` links. Refuse when nothing relevant is found. |
| Summaries and glossary for difficult Sanskrit or old Nepali | Readers | Cached per document version, so cost does not grow with readers. |
| Translation aid (Nepali ↔ English) | Readers | Shown beside the original and labelled as machine translation. |
| OCR and transcription drafts for scanned originals | Uploaders | Result is a draft an editor reviews before it is published. |
| Metadata suggestions (category, date, people, places) | Uploaders | Suggestions only; a person accepts each field. |

Shape: a `src/lib/server/ai/` module with a provider interface (`complete`, `embed`), with Anthropic's Claude as the default provider. Add per-user rate limits and a monthly cost cap. Embeddings go in Postgres (`pgvector`, where the host supports it). The feature is hidden when no key is configured.

## 7. Payments (planned; nothing takes money yet)

Payments support the library through donations, memberships and paid printed copies. Reading must never sit behind a paywall.

| Region | Gateways | Notes |
| --- | --- | --- |
| International | Stripe and/or PayPal | Cards, Apple Pay and Google Pay (through Stripe). |
| Nepal | **eSewa**, **Khalti**, **Fonepay** (QR, accepted by most Nepali bank apps), ConnectIPS | Each offers a merchant API with a server-side verification call. Settlement is in NPR. |
| India | PhonePe and Google Pay through UPI, using a UPI aggregator such as Razorpay | PhonePe and Google Pay UPI are Indian services. In Nepal, Fonepay QR plays that role. |

Design:

- One `PaymentGateway` interface: `createCheckout`, `verify` (server-to-server, never trusting the browser redirect alone) and `refund`.
- Each payment is recorded as a ledger event and in a `payments` table. Every callback is idempotent, keyed by the gateway's transaction ID.
- Secrets stay in server environment variables only. No card data touches Yogilib; the gateways' hosted pages handle it.
- **Before building:** merchant accounts, Nepal Rastra Bank rules on foreign-currency receipts, tax and receipt requirements, and the organisation's legal status (for example a trust or non-profit) need to be settled by the project owner. Do not go live without explicit authorisation.

## 8. Path to running on bare Linux

The aim is that Yogilib does not depend on any one cloud. Steps, each useful by itself:

1. **Now:** a single Node process, with PGlite as the embedded database. Already works locally (`YOGILIB_DATABASE=pglite`).
2. **A pier-style data directory:** `YOGILIB_HOME=/var/lib/yogilib` holds `db/`, `files/` (content-addressed) and `ledger/` exports. Backup is copying one folder.
3. **One executable:** bundle Node, the build and PGlite into one binary (Node single-executable applications) with a `yogilib serve` / `yogilib verify` / `yogilib export` CLI.
4. **A systemd unit and a minimal image:** run as an unprivileged user on any distribution. Then build a small immutable image (for example a Debian minimal or Alpine base) that boots straight into Yogilib.
5. **Later:** peer-to-peer mirroring of ledger and originals between instances (in the spirit of Urbit's Ames), so the capsule survives if any single server disappears.

## 9. Guardrails

- Archive text (Devanagari, Sanskrit, English originals) is preserved and never translated in place. Only interface strings are localised.
- Permissions are enforced on the server.
- Never connect tests to the live Neon database. Review migrations before `db:migrate`, and never add destructive reset scripts.
- Nothing is deployed to production, and no payment or app-store account goes live, without explicit approval.
