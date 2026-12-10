# Yogilib vision: a time capsule that outlives its servers

Status: direction document, updated for version 0.5.0 (2026-12-06; pinned citations and boot-from-pier added 2026-12-10). It describes where Yogilib is going and in what order; each stage says what 0.5 already has. For the current system see `architecture.md` and `projectmap.md`.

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

| Urbit principle                                | What it means there                                                                                   | What it means for Yogilib                                                                                                                                                                                                            |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **State is a function of the event log**       | Arvo's state is the result of replaying an append-only log of events. Snapshots only speed things up. | The archive journal (`archive_journal`): every create, edit, restore, delete and recovery is an immutable entry with the document's full state. The `documents` table can be checked by replaying the journal. **In 0.5.**           |
| **Determinism**                                | The same events always produce the same state.                                                        | Events carry the full resulting document state and are hashed in canonical (key-sorted) JSON. A replay on any machine gives the same answer.                                                                                         |
| **Referentially transparent namespace (scry)** | `/ship/desk/case/path`: one path names exactly one value forever.                                     | Citation URLs `/document/:id@:version` return that exact text from the journal, with a "cite this" box. **In 0.5 (since 2026-12-10).**                                                                                               |
| **Revision-controlled filesystem (Clay)**      | Every file version is kept and addressable.                                                           | Revisions plus journal entries. Piers already store originals by SHA-256. Planned: content-addressed storage of live originals (sha256 file names), so an original can never be changed in place.                                    |
| **Small, frozen core**                         | The Nock core is tiny and meant to stop changing. Everything else is built on top of it.              | Keep a small, stable "kernel" (journal, documents, storage, auth) with additive migrations only. Features such as AI, payments and onboarding are modules around the kernel. They can break without touching preserved data.         |
| **Personal server, you own your data**         | Your ship is yours, and you can move it to another host.                                              | Piers (`npm run pier`) and capsule downloads (`/api/journal/export`): self-describing copies of every document, revision and journal entry, verifiable offline. **In 0.5.** `npm run pier -- import` boots a new mirror from either. |
| **Runs as one process on bare Unix**           | Vere is one binary with an event log on local disk. No cloud services are required.                   | The bare-Linux target (section 5): one Node process, a local Postgres/PGlite data directory and an originals directory. It starts from systemd, with no managed services.                                                            |
| **Stable identity**                            | Azimuth identities are permanent and portable.                                                        | Permanent document IDs (already kept). Later, signed exports with an archive key, so mirrors can prove a capsule came from Yogilib.                                                                                                  |

## 3. Roadmap

Each stage ships on its own and keeps every rule in `CLAUDE.md`: server-enforced permissions, no destructive scripts, migrations reviewed before `db:migrate`, and no deployment without authorization.

### Stage 1: Journal and verifiable backups (done in 0.5)

- `migrations/002-journal.sql`: an additive `archive_journal` table, hash-chained from a genesis hash of 64 zeros. Each entry keeps its exact stored text so the chain can be rechecked byte for byte.
- `src/lib/server/journal.ts`: append inside the change's own transaction (serialized with an advisory lock), chain verification, replay against the live table, adoption of pre-journal documents, and recovery of deleted documents under their original ID.
- Public `/changes` feed; admin verify, adopt, recover and capsule download (`/api/journal/*`); reader self-export (`/api/me/export`).
- `src/lib/server/pier.ts`: pier directories with content-addressed originals, capsules, and offline verification of both (`npm run pier`).
- Deletes keep the full document in the journal, so a time capsule never forgets.
- If the journal table is missing (external Postgres not yet migrated), saving keeps working and nothing is journaled.

### Stage 2: Onboarding

- Done in 0.5: the dashboard Preservation panel and a first-visit welcome panel (dismissible, English and Nepali).
- Still to do: "browse by category" and "read a random work" in the welcome; a contributor onboarding checklist on `/upload` (category, title and script, original, preview, with inline Preeti and ITRANS help); real Google sign-in through server-side OAuth, so readers can keep notes without a password.

### Stage 3: Wikipedia-scale reading

- Done: citation URLs pinned to a version (`/document/:id@:version`, served from journal snapshots) and a "cite this" box (APA, Chicago, BibTeX) on every reading page.
- Still to do: show the pinned version's original-file state too (today a pinned page shows the current original), and per-version links in the public change history.
- Author, period and collection pages generated from metadata, plus cross-links between works.
- Public change history per document (the site-wide `/changes` feed exists in 0.5). Who changed what stays visible to admins only.
- Sitemaps, OpenGraph metadata, server-rendered pages for search engines, and an accessibility audit.
- Streaming uploads and range reads, a shared rate limiter, and a CDN for originals.

### Stage 4: AI features (optional, server-side, clearly labelled)

AI output is never written into archive documents. It is stored as separate, labelled annotations that can be regenerated.

Done in 0.5: a reading companion that summarises or explains a document, and `/ask`, which answers questions from archive documents with the exact cited passages (`docs/ai.md`). Off until `ANTHROPIC_API_KEY` is set.

Still to do:

- Semantic search over `body_text` (embeddings in Postgres `pgvector`), alongside the existing exact search.
- "Explain this passage": summary or translation of a selected passage, shown beside the original, never replacing it.
- OCR of uploaded scans into a draft transcription that an admin reviews before it enters the record.
- Metadata suggestions (category, author, year) during upload.
- The provider is chosen by configuration, and keys stay on the server. Per-user quotas tie into the membership plans in Stage 5. Every request and response is logged for review. Default to the latest capable model through the Anthropic API.

### Stage 5: Payments: donations, membership, institutional plans

The archive stays free to read. Payments fund it and unlock extras: higher AI quotas, bulk export and supporter badges.

- Done in 0.5: `/support` with **Stripe**, **eSewa** and **Khalti**, completion decided only by each provider's confirmation, no card or wallet details stored (`docs/payments.md`). Not yet tested against live merchant accounts.
- Still to do: refunds, membership plans, an append-only payment event log following the journal pattern, and the remaining gateways below.
- **International:** Stripe (cards, Apple Pay and Google Pay wallets) and PayPal.
- **Nepal:** eSewa, Khalti, Fonepay QR (the Nepali interoperable QR network, often called "PhonePay"), and ConnectIPS.
- **India (for donors there):** PhonePe and Google Pay UPI, through a UPI-capable gateway such as Razorpay.
- Each provider needs a merchant account, signed agreements and sandbox credentials before any code is useful. Integration is built and tested in sandbox mode only. Going live needs explicit authorization, plus a review of tax and receipt requirements in Nepal (NRB rules on foreign currency) and in each donor country.

### Stage 6: Bare-Linux appliance

Goal: Yogilib runs as a self-contained program on a plain Linux machine. It needs no cloud database, no container platform and no managed storage, the way an Urbit ship runs on Vere.

Groundwork in 0.5: piers hold a whole archive in one directory and verify offline, and `npm run pier -- import <pier|capsule> --home <dir>` boots a new archive from one (step 3).

1. **Single data directory.** `YOGILIB_HOME=/var/lib/yogilib` holds `pg/` (embedded Postgres or PGlite for small installs), `originals/` (content-addressed) and `capsules/` (scheduled exports).
2. **One process.** `node build` behind systemd, with a sample unit file and log rotation. TLS through Caddy or similar, configured once.
3. **Boot from a capsule. Done.** `npm run pier -- import <pier-dir|capsule.json> --home <dir>` creates `<dir>/pg` (PGlite, schema only, no demo data) and `<dir>/originals` (content-addressed), writes the journal back byte for byte and replays it in the same transaction. Restoring a backup and starting a new mirror use the same path, and the mirror's journal head equals the source's. Still to do: a production server mode that serves a home's PGlite directly (today `YOGILIB_DATABASE=pglite` is the development mode and adds demo accounts).
4. **Scheduled self-backup.** A nightly capsule export, with the journal head hash published, so anyone can check that a mirror matches.
5. **Later:** a single static binary (Node SEA or Bun compile), an immutable OS image, and peer mirrors that sync journals from the journal head.

## 4. Non-negotiables

- Original archive text and files are never modified by automation, AI or migration.
- Permissions are enforced on the server, never only in the UI.
- Schema changes are additive and reviewed. There is no reset script.
- Private data (accounts, notes, reading progress) is never part of public exports.
- No production deployment, live payment activation or store submission without explicit authorization.
