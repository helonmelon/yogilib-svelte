# Yogilib vision: a library built to last

Drafted 2026-11-30. This is a direction, not a commitment: each phase below
needs its own review, and production deployment, payments with real money, and
store submission still need explicit approval (see `CLAUDE.md`).

Yogilib is a time capsule. A visitor in fifty years should be able to read what
was put in today, and know who put it there and what changed since. The aim is
the reach and trust of a reference work like Wikipedia, at a scale a small team
can keep alive.

## What we borrow from Urbit

Urbit is a personal server built from a small set of ideas. The Urbit docs
(docs.urbit.org) were not reachable from the session that wrote this, so the
summary below comes from general knowledge of Urbit's design. Check it against
the docs before relying on details.

| Urbit idea                                                                                       | What it means for Yogilib                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The event log is the truth.** Arvo's state is a function of the events it has processed.       | The `archive_events` journal records every create, edit, restore, delete and recovery with a full snapshot. The `documents` table is the current view. Later it should be possible to rebuild it from the journal alone.                      |
| **Solid state.** No separate "save to disk" step. Snapshots only speed up replay.                | Treat database tables as caches of the journal. Backups are the journal plus original files; restoring is replaying.                                                                                                                          |
| **Determinism.** The same events always produce the same state.                                  | Journal entries hold data (snapshots), not instructions, so replay does not depend on today's code.                                                                                                                                           |
| **You own your server and identity.** A ship is a person's own computer, portable between hosts. | Any community or family should be able to run its own Yogilib: export the archive, carry it to another machine, import it. `GET /api/export` is the first step.                                                                               |
| **A small, frozen core with replaceable modules (vanes).**                                       | Keep the core small and stable (journal, documents, originals, accounts, permissions). Put AI, payments and search behind narrow module interfaces that can be swapped or switched off. If a module fails, people can still read the archive. |
| **Runs on almost nothing.** Urbit is one binary plus a pier directory.                           | Long-term target: one Yogilib binary and one data directory on a bare Linux machine. No cloud services required. Postgres, S3 and hosted AI become optional adapters.                                                                         |

What we do **not** borrow: Urbit's own languages, its address-space economics, or
its network. Yogilib stays a plain web app that anyone can open in a browser.

## Roadmap

### Phase 1: Durable data (started)

- [x] Append-only archive journal (`migrations/002-journal.sql`,
      `src/lib/server/journal.ts`). Deletes keep a snapshot. Admins can recover
      deleted documents from `/dashboard/journal`.
- [x] Admin archive export (`/api/export`): all documents plus the full journal,
      without accounts, passwords, private notes or reading positions.
- [ ] Keep original files on delete, as content-addressed blobs (SHA-256 name),
      so recovery restores attachments too. Delete should become a tombstone;
      erasing a file should be a separate, deliberate admin action.
- [ ] Import from an export bundle into an empty archive. Test that export →
      import → export reproduces the same documents.
- [ ] Replay check: rebuild `documents` from the journal in a test database and
      compare it with the live table.
- [ ] Scheduled offsite backup of the journal and originals to a second provider.

### Phase 2: Seamless onboarding

- Reading needs no account (already true).
- One-tap sign-in: Google OAuth (the placeholder button exists), then email
  magic links, so nobody has to choose a password.
- Self-registration as a viewer, with server-side rate limits. New accounts
  never get upload rights automatically.
- First-visit tour in Nepali and English: search, reading tools, notes.
- "Contribute" path: a reader asks for uploader rights, and an admin approves
  from the dashboard. The request and approval go in the journal.

### Phase 3: A reference work, not just a shelf

- Stable, citable URLs per document and per passage (passage links exist), and a
  "cite this" box.
- People, places and dates as linked entities across documents, like Wikipedia's
  internal links.
- Public change history per document. The journal already holds it; showing it
  publicly needs a decision about which details to reveal.
- Talk pages or annotations, with moderation.
- Language-aware search for Nepali and Sanskrit, and OCR for scanned originals.

### Phase 4: AI module (optional, switchable)

AI should help people find and understand the material. It must never rewrite
the originals. All AI output is labelled and stored apart from archive text.

- Semantic search across Devanagari and English (embeddings in Postgres with
  pgvector, or a local index on the bare-Linux build).
- "Ask the archive": answers that quote and link the passages they are based
  on, and refuse when the archive has no basis for an answer.
- OCR plus Preeti/legacy-font detection to help with digitising.
- Draft summaries and translations, marked "machine-generated" and reviewed by
  an editor before anyone else sees them.
- Provider behind one interface: a hosted model API by default; a local model
  on the bare-Linux build. Keys stay on the server; per-user quotas.

### Phase 5: Support and payments (optional, switchable)

A correction to the original brief: PhonePe and Google Pay are Indian UPI apps
and generally can't receive payments into a Nepali business. The main Nepali
gateways are **eSewa**, **Khalti**, **Fonepay** (QR, works with most Nepali
banking apps) and **ConnectIPS**. For international payments, use **Stripe**
(needs a supported business entity; Nepal is not a Stripe country) or
**PayPal**. Many Nepali organisations take international cards through a local
bank's merchant gateway instead.

- One `payments` module with a provider interface: `createCheckout`,
  `verifyCallback` (server-to-server verification, never trust the redirect),
  `refund`. Each payment is a journal-style append-only ledger entry.
- Start with donations ("support preservation"), not paywalls. Reading the
  archive stays free.
- Sandbox credentials only until there's a registered merchant account, a
  privacy policy and terms, and explicit approval to take real money.
- Nepal Rastra Bank foreign-exchange rules apply to inbound international
  payments; get local advice before going live.

### Phase 6: Runs on bare Linux

Goal: `yogilib` is one binary plus one data directory (its "pier"). It boots on a
fresh Linux machine, serves the archive, and needs nothing else.

1. Keep the PGlite path working as a real single-node mode, with the data in one
   directory, a journal and originals on local disk. It already works for
   development.
2. Package the Node server, built assets and PGlite into one executable (Node
   single-executable applications, or Bun/Deno compile). Ship a systemd unit.
3. A `yogilib` command for `init`, `serve`, `export`, `import` and `verify`
   (journal replay check).
4. Optional federation: one Yogilib can mirror another's public journal,
   read-only, so community archives back each other up.
5. Later: a minimal bootable image (for example a small distro plus the binary)
   for a dedicated archive box in a library or monastery.

## Principles to hold to

- Never change or translate original archive material. Interface strings are
  the only thing that gets translated.
- Every change goes in the journal. Nothing goes from the archive without a
  trace.
- Permissions are enforced on the server, not only hidden in the interface.
- Every module (AI, payments, search, federation) can be switched off without
  affecting reading.
- Keep the compact saffron design.
