# Yogilib vision: a library built to last

Started 2026-12-01. This is the long-range direction. `docs/projectmap.md` describes what exists today; this file describes where it is going and why. Each phase must leave the archive working, and must pass the checks in `CLAUDE.md`.

## 1. What Yogilib is

Yogilib is a time capsule: a public library of original Nepali, Sanskrit and English material. It should be as easy to use and as easy to cite as Wikipedia, and it should still open in fifty years. That goal is behind every decision below. When a feature conflicts with keeping the archive, keeping the archive wins.

## 2. Design ideas borrowed from Urbit

Urbit is an operating system and network written from scratch so that one person can own a small, permanent computer. Yogilib will not run on Urbit and will not use its network or identity tokens. It does borrow six of Urbit's design ideas:

| Urbit idea                                                                                                  | What it means for Yogilib                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The state is a function of the event log.** Arvo's state is the result of replaying every event in order. | Every change to the archive should become an append-only event. Revisions already store snapshots; an `archive_events` journal is next. Given the events, any machine can rebuild the archive.                                                                      |
| **Clay: a typed, revision-controlled, content-addressed filesystem.**                                       | Every record and revision gets a content hash. A citation like `/document/42@<hash>` should always resolve to exactly the text that was cited. **Step 1 is done:** snapshots hash every record.                                                                     |
| **The pier: one directory is the whole computer.** Copy it to another machine and the ship runs.            | One snapshot plus the originals directory should be enough to bring the library back anywhere. **Step 1 is done:** `GET /api/snapshot` and `npm run snapshot:verify`.                                                                                               |
| **A small, deterministic kernel with replaceable "vanes".**                                                 | The archive rules (validation, versions, permissions, hashing) belong in pure TypeScript modules that do not depend on SvelteKit. HTTP, storage, identity and timers sit around that core as replaceable adapters, so the core can later move to a bare Linux host. |
| **Permanence and ownership.** Your identity and your data stay yours.                                       | Public URLs never break. People own their private notes, which stay out of the shared snapshot. A personal "export my notes" feature will follow.                                                                                                                   |
| **Calm computing.** No ads, no feeds, no engagement tricks.                                                 | Keep the compact saffron design. Reading comes first. AI and payments must never get in the way of reading.                                                                                                                                                         |

## 3. Roadmap

Each phase is a set of small, separately shippable changes. The phases are listed in priority order.

### Phase A: Data you can trust (in progress)

- [x] Verifiable archive snapshot: SHA-256 per record plus a root hash; contains no accounts, passwords or private notes (`src/lib/server/snapshot.ts`).
- [x] Admin "Download snapshot" button next to "Delete all documents".
- [x] Offline verifier: `npm run snapshot:verify -- file.json`.
- [ ] `archive_events` journal (migration `002`, additive and reviewed before `db:migrate`), written in the same transaction as each change.
- [ ] Snapshot **restore into an empty database**, with a dry run first. Never merge into a live archive implicitly.
- [ ] Include hashes of the original attachments, and offer an optional bundle (`.tar`) that contains the originals.
- [ ] Stream large exports instead of building them in memory.
- [ ] Typed confirmation for "Delete all documents" that requires a snapshot made in the last hour.

### Phase B: Easy first visit

- First visit: a three-step introduction (what the library is, how to search, how to read in Nepali or English). It can be dismissed and is remembered on the device. All of its text goes through `$t()`.
- "Continue reading" on the home page for signed-in readers.
- Working Google sign-in (OAuth on the server), so readers do not need a contributor password.
- Contributor onboarding: request uploader access, with an admin approval queue. Permissions are always checked on the server.

### Phase C: Wikipedia-scale reading

- Readable revision diffs, page history, and permanent links to each revision (`@hash`).
- Links between works, author pages, period and region categories, and a "cite this" box (APA/MLA/Chicago, plus the hash).
- Discussion pages for each work, separate from the original text.
- Transliteration views (Devanagari ↔ IAST) produced at render time. The stored original is never changed.
- Shared login throttling and caching before running more than one server instance.

### Phase D: AI features (server-side only)

Rules: provider keys stay on the server. AI output is always labelled as machine-generated, always cites the archive passages it used, and is never written into original material.

1. Semantic search across Nepali, Sanskrit and English (embeddings, for example `pgvector`, alongside the existing full-text search).
2. "Ask the archive": answers drawn only from Yogilib documents, with linked citations.
3. Reading aids: summaries, a glossary of difficult Sanskrit terms, and draft translations shown beside the original.
4. Contributor aids: OCR and Preeti-detection suggestions, and suggested metadata. An admin approves each one.
5. Limits on usage per account. Paid supporters can get higher limits (Phase E).

### Phase E: Supporting the library (payments)

The plan is donations and optional supporter memberships first. The archive itself is never paywalled.

| Region        | Candidate providers                                                                   | Notes                                                                                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nepal         | eSewa, Khalti, Fonepay QR, ConnectIPS                                                 | Each needs a merchant agreement with a Nepal-registered entity.                                                                                                                                                                                |
| India (UPI)   | PhonePe, Google Pay and other UPI apps                                                | PhonePe and Google Pay are Indian UPI apps; they do not operate in Nepal. Cross-border UPI to Nepal QR codes (through Fonepay and NPCI International) has been announced. Check current availability and merchant terms before building on it. |
| International | Stripe, PayPal, or a merchant-of-record service (for example Paddle or Lemon Squeezy) | Stripe and PayPal payouts to Nepal-only entities are limited. A merchant-of-record service or an entity registered abroad may be needed. This is a legal and business decision, not a code decision.                                           |

How it will be built: one `PaymentProvider` interface (create checkout, verify webhook signature, look up status). Payment state is confirmed only on the server, from verified webhooks. Card data is never stored. Payment records are kept in an append-only ledger that matches the event journal. Nothing goes live without explicit authorization and real merchant credentials.

### Phase F: Toward bare Linux

1. **Today:** Node 22 + external PostgreSQL + S3 or a disk directory.
2. **Pier mode:** one directory holding PGlite data, the originals and snapshots. It runs as one Node process under `systemd`, with no external services. (`npm run dev` already does most of this.)
3. **Appliance:** a minimal Linux image (Alpine or Buildroot) that boots straight into Yogilib. Updates are atomic and can be rolled back. Snapshots are replicated to a second machine or to trusted peers.
4. **Exploration:** a self-contained runtime (for example a single binary with an embedded database) that keeps the same snapshot format. The format is the stable contract, so the runtime can change underneath it.

## 4. Constraints carried forward

- Devanagari and original archive material are never translated or rewritten. Only interface text is localized.
- All permissions are checked on the server.
- No destructive reset scripts. Changes to external PostgreSQL are reviewed migrations only.
- No production deployment, payment activation or app-store submission without explicit authorization.
