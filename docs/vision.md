# Yogilib vision: a time capsule that outlives its servers

Status: direction document, written 2026-12-06. It describes where Yogilib is going and in what order. It is not a description of what already works. For the current system see `architecture.md` and `projectmap.md`.

## 1. What Yogilib is for

Yogilib is a library of original Nepali, Sanskrit and English archive material. It should be as dependable and open to the public as an encyclopedia, but its first duty is preservation: a document deposited today must still be readable, verifiable and portable decades from now, after the current hosting, database vendor and framework have been replaced.

Five goals follow from that:

1. **Preservation first.** Devanagari and original material are never translated, normalized or silently rewritten. Every change is recorded, and nothing is lost for good, not even when it is deleted.
2. **Seamless onboarding.** A visitor reads within one click. A contributor goes from "I have a document" to "it is preserved" in a few guided steps.
3. **Robust data management.** History you can verify, exports you can take with you, backups you can restore, and a schema that only grows.
4. **Scale and openness like Wikipedia.** Public reading, stable URLs, citations, multilingual interface, and community contribution under server-enforced roles.
5. **Sustainable.** Optional AI assistance and payments (donations, membership, institutional plans) through international and Nepali gateways, without either one becoming a condition of access to the archive.

## 2. Ideas borrowed from Urbit

Urbit is a clean-slate personal server: a small, deterministic operating system (Arvo) that runs as one process on an ordinary Unix host (the Vere runtime). We are not adopting Urbit's languages or network. We are borrowing its design discipline, because it was built for the same thing a time capsule needs: software whose state and meaning survive the machines it runs on.

> Note: this document draws on the published Urbit design (event log, Arvo, Clay, scry namespace, Azimuth identity, Vere). docs.urbit.org could not be reached from the automated session that wrote it. Re-check the specific claims against the current Urbit documentation when convenient.

| Urbit principle                                | What it means there                                                                                   | What it means for Yogilib                                                                                                                                                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **State is a function of the event log**       | Arvo's state is the result of replaying an append-only log of events. Snapshots only speed things up. | The archive ledger (`archive_events`): every create, edit, restore and delete is an immutable event. The `documents` table is a cache that can be rebuilt by replaying the log and checked against it. **Implemented in stage 1 (below).** |
| **Determinism**                                | The same events always produce the same state.                                                        | Events carry the full resulting document state and are hashed in canonical (key-sorted) JSON. A replay on any machine gives the same answer.                                                                                               |
| **Referentially transparent namespace (scry)** | `/ship/desk/case/path`: one path names exactly one value forever.                                     | Planned citation URLs `/document/:id@:version` that always return those exact bytes. The current `version` hash already names a document's content.                                                                                        |
| **Revision-controlled filesystem (Clay)**      | Every file version is kept and addressable.                                                           | Revisions plus ledger events. Planned: content-addressed storage of originals (sha256 file names), so an original can never be changed in place.                                                                                           |
| **Small, frozen core**                         | The Nock core is tiny and meant to stop changing. Everything else is built on top of it.              | Keep a small, stable "kernel" (ledger, documents, storage, auth) with additive migrations only. Features such as AI, payments and onboarding are modules around the kernel. They can break without touching preserved data.                |
| **Personal server, you own your data**         | Your ship is yours, and you can move it to another host.                                              | The capsule export (`/api/ledger/export`): a single self-describing file containing every document, revision and event, verifiable offline. Any mirror can import it.                                                                      |
| **Runs as one process on bare Unix**           | Vere is one binary with an event log on local disk. No cloud services are required.                   | The bare-Linux target (section 5): one Node process, a local Postgres/PGlite data directory and an originals directory. It starts from systemd, with no managed services.                                                                  |
| **Stable identity**                            | Azimuth identities are permanent and portable.                                                        | Permanent document IDs (already kept). Later, signed exports with an archive key, so mirrors can prove a capsule came from Yogilib.                                                                                                        |

## 3. Roadmap

Each stage ships on its own and keeps every rule in `CLAUDE.md`: server-enforced permissions, no destructive scripts, migrations reviewed before `db:migrate`, and no deployment without authorization.

### Stage 1: Ledger and capsule export (this change)

- `migrations/002-ledger.sql`: an additive `archive_events` table, hash-chained from a genesis hash of 64 zeros.
- `src/lib/server/ledger.ts`: append (serialized with a transaction advisory lock), canonical hashing, chain verification, replay against the live table, adoption of pre-ledger documents, and capsule export.
- Admin API:
  - `GET /api/ledger?after=N`: event list.
  - `GET /api/ledger/verify`: chain integrity plus replay diff (`matched`, `mismatched`, `unlogged`, `missing`).
  - `POST /api/ledger/adopt`: records existing documents once, so the log covers the whole archive.
  - `GET /api/ledger/export`: downloadable capsule. It excludes accounts, password hashes, sessions, private notes and reading progress.
- Deletes leave a tombstone event containing the full document, so a time capsule never forgets.
- If the ledger table is missing (external Postgres not yet migrated), saving keeps working and the ledger reports `enabled: false`.

### Stage 2: Admin "Preservation" panel and onboarding

- A dashboard panel showing ledger head, verification status, an "adopt" button and an export download.
- A first-visit welcome strip (dismissible, localized) that explains what the archive is and how to search. It also offers "browse by category" and "read a random work".
- A contributor onboarding checklist on `/upload`: choose a category, add title and script, attach the original, and preview before saving. It includes inline help for Preeti and ITRANS conversion.
- Real Google sign-in through server-side OAuth, so readers can keep notes without a password.

### Stage 3: Wikipedia-scale reading

- Citation URLs pinned to a version (`/document/:id@:version`), a "cite this" box (APA, Chicago, BibTeX), and stable permalinks.
- Author, period and collection pages generated from metadata, plus cross-links between works.
- Public change history per document. Who changed what stays visible to admins only.
- Sitemaps, OpenGraph metadata, server-rendered pages for search engines, and an accessibility audit.
- Streaming uploads and range reads, a shared rate limiter, and a CDN for originals.

### Stage 4: AI features (optional, server-side, clearly labelled)

AI output is never written into archive documents. It is stored as separate, labelled annotations that can be regenerated.

- Semantic search over `body_text` (embeddings in Postgres `pgvector`), alongside the existing exact search.
- "Explain this passage": summary or translation of a selected passage, shown beside the original, never replacing it.
- OCR of uploaded scans into a draft transcription that an admin reviews before it enters the record.
- Metadata suggestions (category, author, year) during upload.
- The provider is chosen by configuration, and keys stay on the server. Per-user quotas tie into the membership plans in Stage 5. Every request and response is logged for review. Default to the latest capable model through the Anthropic API.

### Stage 5: Payments: donations, membership, institutional plans

The archive stays free to read. Payments fund it and unlock extras: higher AI quotas, bulk export and supporter badges.

- One `payments` module with a provider interface (`createCheckout`, `verifyWebhook`, `refund`) and an append-only `payment_events` table. It follows the ledger pattern and never stores card data.
- **International:** Stripe (cards, Apple Pay and Google Pay wallets) and PayPal.
- **Nepal:** eSewa, Khalti, Fonepay QR (the Nepali interoperable QR network, often called "PhonePay"), and ConnectIPS.
- **India (for donors there):** PhonePe and Google Pay UPI, through a UPI-capable gateway such as Razorpay.
- Each provider needs a merchant account, signed agreements and sandbox credentials before any code is useful. Integration is built and tested in sandbox mode only. Going live needs explicit authorization, plus a review of tax and receipt requirements in Nepal (NRB rules on foreign currency) and in each donor country.

### Stage 6: Bare-Linux appliance

Goal: Yogilib runs as a self-contained program on a plain Linux machine. It needs no cloud database, no container platform and no managed storage, the way an Urbit ship runs on Vere.

1. **Single data directory.** `YOGILIB_HOME=/var/lib/yogilib` holds `pg/` (embedded Postgres or PGlite for small installs), `originals/` (content-addressed) and `capsules/` (scheduled exports).
2. **One process.** `node build` behind systemd, with a sample unit file and log rotation. TLS through Caddy or similar, configured once.
3. **Boot from a capsule.** `yogilib import capsule.json` replays the event log into an empty data directory. Restoring a backup and starting a new mirror then use the same path, and the replay verifies the hash chain as it goes.
4. **Scheduled self-backup.** A nightly capsule export, with the ledger head hash published, so anyone can check that a mirror matches.
5. **Later:** a single static binary (Node SEA or Bun compile), an immutable OS image, and peer mirrors that sync event logs from the ledger head.

## 4. Non-negotiables

- Original archive text and files are never modified by automation, AI or migration.
- Permissions are enforced on the server, never only in the UI.
- Schema changes are additive and reviewed. There is no reset script.
- Private data (accounts, notes, reading progress) is never part of public exports.
- No production deployment, live payment activation or store submission without explicit authorization.
