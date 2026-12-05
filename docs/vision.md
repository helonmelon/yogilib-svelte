# Yogilib vision and roadmap

Drafted 2026-12-05 by a scheduled Claude Code run. It turns the owner's brief
into a plan of small, verifiable steps, and records what is built and what still
needs a decision.

## The brief

Yogilib is a time capsule: a library that has to outlast its software, its
hosting and its maintainers. The owner asked for:

1. Easy onboarding for readers, contributors and new installations.
2. Robust data management, with nothing silently lost.
3. Wikipedia-like breadth: many works, linked together, citable, multilingual.
4. AI features built into the archive.
5. Payments through international gateways and Nepali ones (eSewa, Khalti,
   Fonepay, connectIPS), plus UPI apps such as PhonePe and Google Pay.
6. Urbit's design philosophy, and a path to running as a program on bare
   Linux.

## What we take from Urbit

docs.urbit.org was not reachable from the build environment on 2026-12-05, so
this section relies on Urbit's published design (Arvo, Clay, Azimuth, Vere)
rather than a fresh reading. Check it against the docs before treating it as
settled.

| Urbit idea                                                                                                    | What it means for Yogilib                                                                                                                                                                      | Status                                          |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| **State is a function of the event log.** Arvo's state is the result of replaying its events in order.        | Every change to a public document is an event in `archive_events`, holding the document's full state. The `documents` table is a cache that can be checked against, and rebuilt from, the log. | **Built** (ledger, below)                       |
| **Referentially transparent namespace.** In Clay, a path with a fixed revision always returns the same bytes. | Permanent citations: `/document/:id@<event-hash>` always shows that exact text. A citation from 2026 should still resolve in 2076.                                                             | Next                                            |
| **One portable directory (the "pier").** A whole ship is one directory you can copy to another machine.       | A Yogilib node is one directory: database, originals, ledger. Back it up by copying it, and move it by copying it.                                                                             | Partly (PGlite dev mode already works this way) |
| **Kelvin versioning.** Version numbers count down toward zero, where a format is frozen.                      | The ledger's event format is versioned and moves toward frozen. Old exports must stay readable forever.                                                                                        | Planned                                         |
| **Identity you own (Azimuth).**                                                                               | Contributors sign their changes with keys they control, so authorship survives a change of host.                                                                                               | Later                                           |
| **Peer-to-peer networking (Ames).**                                                                           | Mirrors replicate the ledger export. The hash chain lets any mirror check that it holds the same history.                                                                                      | Later                                           |
| **A small kernel on a Unix runtime (Vere).**                                                                  | Keep the core small, with few dependencies, so it can run alone on a minimal Linux.                                                                                                            | Path below                                      |

What we do not copy: Nock, Hoon and Urbit's address space. They solve problems
an archive does not have, and they would make it hard for anyone else to
maintain Yogilib.

## Built in this run: the archive ledger

- `migrations/002-ledger.sql` adds the `archive_events` table, without touching
  existing tables. Database rules make `UPDATE` and `DELETE` on it do nothing.
- Each event stores its kind (create, update, restore, delete or import), the
  document's full state, who made the change and when, and
  `hash = sha256(prev_hash, canonical(event))`. The event is written in the same
  transaction as the change it records.
- Deleting a document, or using "Delete all documents", leaves a final delete
  event that holds the document's text and details. Deletion is no longer
  permanent loss. Original PDF and image files are still removed from storage;
  keeping them is the next step.
- Private notes and reading positions are kept out of the ledger.
- Admin API: `GET /api/ledger` (recent events), `GET /api/ledger/verify`
  (checks the hash chain and that replaying the log gives the current documents),
  `POST /api/ledger/seal` (records documents created before the ledger
  existed), and `GET /api/ledger/export` (the whole log as NDJSON, streamed).
- Dashboard: an "Archive ledger" panel with Verify, Export and "Record existing
  documents", in English and Nepali.
- Tests: `tests/ledger.test.ts`.

**Before using it on Neon:** review `002-ledger.sql`, test it on a Neon branch,
then run `YOGILIB_ALLOW_MIGRATIONS=1 npm run db:migrate`. Then open the
dashboard, press Verify, and press "Record existing documents" once. Until the
migration runs, document edits on external Postgres fail, because the server
now writes to `archive_events`.

## Roadmap

Each step should be small enough to review in one sitting.

### 1. Data management (continues the ledger)

1. Keep originals after a delete: move the file to a `trash/` prefix instead of
   removing it, and record its SHA-256 in the event.
2. Recover a deleted document from its delete event (admin only).
3. Permanent citation URLs, `/document/:id@hash`, backed by the ledger.
4. Scheduled off-site export: write the NDJSON plus a manifest to a second
   bucket every night.
5. Rebuild from the log: a script that rebuilds `documents` from an export into
   an empty database. This is the real test that the log is the source of
   truth.
6. Legal takedown: a documented, explicit procedure (a `document.redact` event
   that keeps the hash but drops the content). Never a silent edit.

### 2. Onboarding

1. Install wizard: a first-run page that creates the first admin, instead of
   editing the database by hand (hosting gap 5).
2. Reader accounts: real Google sign-in (the button is a placeholder today) and
   email magic links. No password needed to read or keep notes.
3. Contributor invitations: an admin sends a link that grants the uploader role.
4. A short first-visit tour (search, reading, offline save), skippable, in
   Nepali and English.

### 3. Toward Wikipedia's breadth

1. Entities: people, places and dates that link works together. Each one gets
   its own page.
2. Discussion pages for each work, separate from the text.
3. Category hierarchy in place of the flat category list.
4. Search: Nepali and Sanskrit-aware tokenizing; Devanagari, IAST and ITRANS
   all matching the same text.
5. Sitemaps, OpenGraph metadata and CDN caching for public pages.
6. OCR for scanned originals, kept as a separate, editable layer. It never
   replaces the original.

### 4. AI features

Run on the server only, with keys kept on the server, a monthly spending cap,
and outputs labelled as machine-generated. AI never edits original archive text.

1. Semantic search: embeddings in `pgvector` (Neon supports it).
2. Ask the archive: answers that quote and link the passages they come from.
3. Summaries and English glosses for Nepali and Sanskrit works, stored as
   annotations.
4. OCR and transliteration help for uploaders. A person checks the result
   before it is saved.

Default model: the current Claude models (see the `claude-api` skill), behind a
small provider interface.

### 5. Payments

Decide first what is being paid for: donations, memberships, printed copies,
or paid AI usage. That choice drives tax, receipts and which gateways fit.

| Gateway                  | Covers                       | Notes                                                                                                                                                                                                                                               |
| ------------------------ | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| eSewa                    | Nepal wallets                | Merchant API; needs a registered Nepali business                                                                                                                                                                                                    |
| Khalti                   | Nepal wallets and bank cards | Merchant API with a sandbox                                                                                                                                                                                                                         |
| Fonepay                  | Nepali bank QR payments      | Fonepay QR is also how Indian UPI apps (PhonePe, Google Pay) pay Nepali merchants through the cross-border UPI link. Confirm current terms with the acquiring bank                                                                                  |
| connectIPS               | Direct bank transfers        | Needs an agreement through NCHL                                                                                                                                                                                                                     |
| Stripe / PayPal / Paddle | International cards          | Stripe and PayPal do not have normal merchant accounts for Nepal-registered businesses. Plan for a foreign entity, a merchant-of-record service (such as Paddle), or donations through a fiscal sponsor. Check current availability before building |

Design: a `payments` table and a `PaymentProvider` interface (create checkout,
verify callback, refund). The server confirms each payment with the gateway
itself and never trusts the browser's redirect. Every payment and refund is
also recorded as a ledger event. No live keys go in until the owner approves.

### 6. Toward bare Linux

1. Now: the Node server and Postgres in a container (current Dockerfile).
2. One directory: PGlite or embedded Postgres plus local originals, so a node
   is a single directory (the "pier").
3. One binary: a Node single-executable build that bundles the server and
   assets.
4. Appliance: a minimal Linux image (Alpine or a custom initramfs) that boots
   straight into Yogilib under a tiny init, with the data directory on its own
   disk. Updates replace the image, never the data.

Each stage must still read the previous stage's directory and ledger exports.

## Open decisions for the owner

1. What payments are for (donations, memberships, products), and which legal
   entity receives them.
2. Whether readers need accounts at all, or only contributors.
3. Which AI provider and budget to use, and whether AI answers are public or
   for signed-in users only.
4. Whether the ledger should be public, so anyone can verify the archive's
   history, or remain admin-only. Today it is admin-only because events carry
   account IDs.
