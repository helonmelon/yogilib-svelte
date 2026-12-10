# Yogilib 0.5 architecture

## Product decisions

Use SvelteKit and TypeScript for one shared interface, with server rendering for the website and a static Capacitor client for Android/iOS. Keep PostgreSQL for the shared archive instead of migrating working relational data to another database. Keep original documents in object storage or a persistent directory. Keep offline device caches independent of the shared database.

Preserve the compact saffron, temple-brown and cream visual language. Translate interface labels, not original archive material. The archive listing, search, `/document/:id` pages and `/changes` are public. Admins edit and restore; uploaders upload and may delete their own contributions; viewers read and keep private notes.

## Code map

| Location                                   | Responsibility                                                      |
| ------------------------------------------ | ------------------------------------------------------------------- |
| `src/routes/`                              | SvelteKit pages, layouts and HTTP routes                            |
| `src/routes/api/[...path]/+server.ts`      | Shared JSON API dispatch                                            |
| `src/lib/server/api.ts`                    | Request validation and permission boundaries                        |
| `src/lib/server/db.ts`                     | PostgreSQL/PGlite adapters and explicit migrations                  |
| `src/lib/server/archive.ts`                | Search, sanitized rendering, revisions and document changes         |
| `src/lib/server/journal.ts`                | Append-only, hash-chained journal: record, verify, replay, recover  |
| `src/lib/server/pier.ts`                   | Verifiable pier directory and capsule exports of the archive        |
| `src/lib/server/boot.ts`                   | Boot an empty archive from a pier or capsule, replaying its journal |
| `src/lib/server/ai.ts`                     | Optional AI reading aids through the Claude API (`docs/ai.md`)      |
| `src/lib/server/payments.ts`               | Optional contributions: Stripe, eSewa, Khalti (`docs/payments.md`)  |
| `src/hooks.server.ts`                      | Origin checks, security headers, optional preview password          |
| `src/lib/server/auth.ts`                   | Existing bcrypt passwords and revocable, hashed sessions            |
| `src/lib/server/storage.ts`                | Validated originals, local/S3 storage and byte ranges               |
| `src/lib/client/offline.ts`                | Local private-note cache and sync outbox                            |
| `src/lib/components/DocumentReader.svelte` | Document tools, notes, history and progress                         |
| `src/lib/components/DocumentEditor.svelte` | Lazy-loaded Quill, source editing and conversion                    |
| `src/lib/content/`                         | Development sample document and retired page content                |
| `src/lib/converters/`                      | Preeti and ITRANS converters                                        |
| `src/lib/ocr/`, `OcrPanel.svelte`          | On-device sanoOCR for the upload page                               |
| `src/offline/`                             | Small standalone browser cold-start offline reader                  |
| `migrations/NNN-*.sql`                     | Additive schema: 001 platform, 002 journal, 003 contributions       |
| `android/`, `ios/`                         | Native Capacitor project scaffolds                                  |

## Runtime and data flow

The website runs on a Node server using SvelteKit’s Node adapter. Its server-side code accesses PostgreSQL and original storage. The mobile build uses SvelteKit’s static adapter with client-side routing; `VITE_API_URL` points it to the same JSON API. Database and S3 credentials stay on the server.

PostgreSQL stores documents, users, private notes, revision snapshots, session hashes and reading positions. Document column names and IDs are preserved. Migration 001 adds nullable note idempotency keys, session storage, reading progress and a search index; 002 adds the archive journal; 003 adds contribution records. Migrations are additive, run in file-name order, and never run implicitly against an external database.

The default development environment uses the WASM PostgreSQL engine PGlite, not a mocked JSON database. It is single-process development storage, not a substitute for a production PostgreSQL service. It seeds only the development archive.

## Archive journal

Every create, edit, restore, delete, recovery and adoption is appended to `archive_journal` in the same transaction as the change. Each entry stores a summary, the document's full resulting text and metadata, and a SHA-256 hash over the previous entry's hash and its own exact stored text, so rewriting history is detectable. This follows Urbit's event-log idea (see `vision.md`): the documents table should be reproducible by replaying the journal.

- `/changes` lists recent changes publicly (titles and actions, never who made them). Admins can recover a deleted document under its original ID from its latest deletion entry; the original file is not restored.
- `GET /api/journal/verify` (admin) recomputes the chain, then replays it and reports documents that match, were changed outside the journal, are missing without a deletion entry, or predate the journal. `POST /api/journal/adopt` records the last group once, after migration.
- `GET /api/journal/export` (admin) downloads a capsule: documents, revisions and the journal, without accounts, sessions, notes or reading progress. `npm run pier -- export <dir>` writes the same plus every original, content-addressed. `npm run pier -- verify <dir|capsule.json>` checks either offline.
- `npm run pier -- import <dir|capsule.json> --home <new-dir>` boots a new archive from either one into a fresh PGlite data directory (`<new-dir>/pg`, `<new-dir>/originals`). It verifies the source, refuses any target that already has documents, revisions or journal entries, writes rows back under their original IDs and the journal byte for byte, then replays the journal inside the same transaction and rolls back unless it reproduces every document and ends at the source's head. Imported originals are stored under their SHA-256 and are never removed by a later delete. Importing into `DATABASE_URL` instead needs `YOGILIB_ALLOW_IMPORT=1` and an empty, already migrated database.
- `GET /api/documents/:id/at/:version` (public) returns the document as it was when its content hashed to `version`, read from the journal snapshot. `/document/:id@:version` renders it with a notice and a link to the current text; every reading page has a **Cite this work** box (permanent link, APA, Chicago, BibTeX). Deleted documents are not served at any version. Versions from before a document entered the journal resolve only after an admin runs **adopt**, and only from then on.
- `GET /api/me/export` gives any signed-in reader their own notes and reading positions.
- The dashboard "Preservation" panel exposes verify, adopt and the backup download.
- Until an external database has run migration 002, changes still work and are simply not journaled.

## Optional services

AI reading aids (`docs/ai.md`) and contributions (`docs/payments.md`) stay hidden until their server-side keys are configured; no key reaches the browser or app. AI output is labelled and never written into documents. Payment completion is decided only from the provider's own confirmation against the stored amount; no card or wallet details are stored. A hosted preview can be put behind one shared password (`docs/hosting.md`).

## Offline behavior and conflict policy

A downloaded work stores its sanitized text/metadata and its original attachment, if present. The work is marked downloaded only after the original succeeds. Web storage uses IndexedDB; native storage uses SQLite for records and Capacitor Filesystem for originals. Assets and fonts are bundled. Arbitrary external images embedded in archive HTML are not fetched as an offline asset graph.

Private notes have a client-generated UUID. The server uses a unique constraint to make retries idempotent. Outbox entries belong to an account; synchronization verifies the current session before sending that account’s queue. A newer locally saved reading position is retained when an older request finishes. Server versions detect conflicting device positions; the reader asks which position to keep.

The production browser service worker precaches only a generic offline shell and its assets. It never caches authenticated server-rendered pages or API responses. Cold-start offline navigation opens this smaller reader, with downloaded search, originals and note creation; the complete online editor/admin UI is not available offline. The native shell bundles the full client. Offline authoring of archive documents is not implemented.

Private cached notes are local plaintext inside browser/app storage, not end-to-end encrypted. Successful logout clears the account’s private cache; it asks before discarding unsynced changes. Logging out from the server requires connectivity. Clearing browser/app storage removes downloads and unsynced work.

## Security and scaling boundaries

Server permissions apply to all mutations regardless of UI controls. Password verification remains bcrypt-compatible. Session cookies are HttpOnly and session tokens are stored hashed. Users must log in when their session is no longer valid. Explicit origin checks protect API writes and allow configured/native origins. Native cookie handling still needs device validation.

Archive HTML is stored without translation and sanitized for rendering. Inline executable markup is stripped; this can change the presentation of stored HTML and must be reviewed on a real archive copy. Originals are limited to PDF/PNG/JPEG/WebP with a 50 MB limit and signature checks. File reads support ranges but currently buffer the full object in memory. High upload/download concurrency will require streaming and durable object-storage operations.

Search combines PostgreSQL’s `simple` text configuration with substring matching. This supports Unicode search without claiming language-aware Nepali/Sanskrit stemming or semantic search; uploaded originals are not OCR-indexed. Login throttling is currently in process; multi-instance deployment needs a shared limiter. Document listing is paginated at 40 rows. No production performance or accessibility audit has been completed.

## OCR on the upload page

The upload page has a "Read text from an image" card. It runs [sanoOCR](https://huggingface.co/ampixa/sanoOCR) v0.2 by Ampixa Labs (0.87M parameters, Nepali and English, printed or handwritten) entirely in the browser with `onnxruntime-web` (WebAssembly). Images are not uploaded for this step; the uploader edits the result and inserts it into the editor. Nothing is saved until the normal upload.

- `src/lib/ocr/` is a TypeScript port of the model's `ocr.py` pipeline: line detector, XY-cut reading order, per-line straightening, line reader, confidence filter, greedy CTC and one digit script per number. Image operations reproduce OpenCV 5's `resize` (area and 8-bit linear) and `warpAffine`. On test pages it gives identical text and boxes to the reference program run with `--no-lm`.
- The optional 7-gram language model (63–78 MB) and PDF handling are not ported. Only PNG, JPEG and WebP images are read. Pages larger than 16 megapixels are scaled down when decoded.
- Model files (`meta.json`, `rec_fp32.onnx`, `det_fp32.onnx`, `det_hw_fp32.onnx`, about 4 MB) are fetched on first use from a pinned Hugging Face commit and checked against the model's published SHA-256 sums. The ORT runtime (76 KB script, 14.8 MB wasm, 3.8 MB gzipped) is served from `/_app/immutable/` and loaded only when OCR runs. Set `VITE_SANOOCR_MODEL_URL` (ending in `/`) to serve the model files from your own host instead.
- The Hugging Face model card lists the licence as "other / internal" without terms. Model weights are not committed to this repository; confirm the licence with Ampixa Labs before a public launch.
- Hind draws Devanagari digits (०–९) with Latin-shaped glyphs, so the OCR text box uses the editor's `system-ui` font stack to show which digit script was recognised.
