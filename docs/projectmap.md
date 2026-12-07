# Yogilib project map

Updated 2026-12-06 for version 0.5.0. A one-page guide to where things live, how a request flows, and what to do next.

## 1. Pages (what a visitor sees)

| URL                  | File                                       | Who can use it                                                     |
| -------------------- | ------------------------------------------ | ------------------------------------------------------------------ |
| `/`                  | `src/routes/+page.svelte`, `+page.ts`      | Everyone: archive list, search, categories, first-visit welcome    |
| `/document/:id`      | `src/routes/document/[id]/`                | Everyone reads; signed-in users get notes, progress, AI companion  |
| `/changes`           | `src/routes/changes/`                      | Everyone: public journal feed; admins verify and recover           |
| `/ask`               | `src/routes/ask/`                          | Signed-in users ask questions answered from the archive with cites |
| `/support`           | `src/routes/support/`                      | Everyone: contributions (hidden methods until keys are set)        |
| `/document/:id/edit` | `src/routes/document/[id]/edit/`           | Admins                                                             |
| `/upload`            | `src/routes/upload/`                       | Uploaders and admins                                               |
| `/dashboard`         | `src/routes/dashboard/`                    | Admins: Preservation panel, document list, "Delete all documents"  |
| `/login`             | `src/routes/login/`                        | Google placeholder (disabled) + link to contributor login          |
| `/contributor-login` | `src/routes/contributor-login/`            | Email/password sign-in; demo buttons in PGlite mode                |
| `/healthz`           | `src/routes/healthz/+server.ts`            | Hosting health check (no database)                                 |
| `/static/docs/:name` | `src/routes/static/docs/[name]/+server.ts` | Legacy original-file URLs (read only)                              |
| `/api/*`             | `src/routes/api/[...path]/+server.ts`      | JSON API used by the website and the mobile app                    |

Shared shell: `src/routes/+layout.svelte` (header, language switch, nav, sync button, footer) and `+error.svelte`.

## 2. Building blocks

```
src/
├─ hooks.server.ts         origin checks, security/cache headers, preview password
├─ app.css                 the whole saffron/brown/cream design
├─ lib/
│  ├─ server/              runs only on the Node server
│  │  ├─ ai.ts             AI summaries, explanations, cited archive answers
│  │  ├─ api.ts            every API endpoint + role checks
│  │  ├─ archive.ts        search, sanitising, edits, revisions, deletion
│  │  ├─ journal.ts        hash-chained change log: verify, replay, adopt, recover
│  │  ├─ payments.ts       Stripe, eSewa, Khalti contributions
│  │  ├─ pier.ts           pier and capsule backups, offline verification
│  │  ├─ auth.ts           bcrypt passwords, hashed sessions
│  │  ├─ db.ts             PostgreSQL / PGlite connection, dev seeding
│  │  └─ storage.ts        upload validation, local disk or S3
│  ├─ client/
│  │  ├─ api.ts            fetch wrapper (uses VITE_API_URL on mobile)
│  │  └─ offline.ts        notes/progress outbox, offline storage
│  ├─ components/          ArchiveList, DocumentReader, DocumentEditor, ConfirmDialog,
│  │                       Welcome, JournalPanel, ReadingCompanion, AIAnswer, OcrPanel
│  ├─ converters/          Preeti → Unicode, ITRANS → Unicode
│  ├─ ocr/                 sanoOCR port: image ops, reading order, decoding, browser runner
│  ├─ i18n.ts + ui-translations.json   English/Nepali interface text
│  ├─ content/             treaty.json (dev sample) + retired page content
│  └─ types.ts
└─ offline/                small standalone offline reader (service worker fallback)
```

Other top-level pieces:

| Path                        | Purpose                                                                                                                                                   |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `migrations/*.sql`          | Additive schema (001 platform, 002 journal, 003 contributions), applied in name order; external databases only via `npm run db:migrate` after review      |
| `scripts/`                  | `migrate.ts`, `pier.ts` (export, verify, import), `admin.ts`, `smoke.mjs`, `offline-worker.mjs`, `check-mobile.mjs`, `preview-windows.ps1`                |
| `tests/`                    | Vitest: platform, journal, pier, boot, ai, payments, offline                                                                                              |
| `static/static/`            | Fonts, images, legacy CSS/JS                                                                                                                              |
| `android/`, `ios/`          | Capacitor native projects (`capacitor.config.ts`)                                                                                                         |
| `deploy/yogilib.service`    | Sample systemd unit for the bare-Linux appliance (`docs/appliance.md`)                                                                                    |
| `Dockerfile`, `render.yaml` | Server container; free password-protected Render preview                                                                                                  |
| `.env.example`              | Configuration template, including optional AI and payment keys                                                                                            |
| `docs/`                     | `vision.md`, `architecture.md`, `appliance.md`, `ai.md`, `payments.md`, `migration.md`, `hosting.md`, `verification.md`, `tailscale-preview.md`, this map |

## 3. How a request flows

```
Browser / mobile app
   │  page load or action
   ▼
SvelteKit route (+page.ts)  ──► lib/client/api.ts ──► /api/...
                                                       │
                                     hooks.server.ts (session)
                                                       ▼
                                          lib/server/api.ts (permission check)
                                             │                │
                                  lib/server/archive.ts   lib/server/storage.ts
                                             │                │
                                   PostgreSQL / PGlite     disk or S3 originals
```

Signed-in users' notes and reading positions are queued in `lib/client/offline.ts` and synced when online.

## 4. Environments

| Mode              | Command                      | Database                                         |
| ----------------- | ---------------------------- | ------------------------------------------------ |
| Local development | `npm run dev`                | PGlite in `.local/` (demo data)                  |
| Dev against Neon  | `npm run dev:postgres`       | `DATABASE_URL` in `.env.local` (dev branch only) |
| Production server | `npm run build && npm start` | External PostgreSQL                              |
| Mobile client     | `npm run mobile:sync`        | Talks to server via `VITE_API_URL`               |
| Appliance         | `YOGILIB_HOME=… node build`  | Embedded PGlite in `$YOGILIB_HOME/pg`            |

**Backups (piers).** `npm run pier -- export <empty-dir>` reads the archive (read-only transaction) and writes `manifest.json`, `documents.jsonl`, `revisions.jsonl`, `journal.jsonl` and `originals/<sha256>.<ext>`. Passwords, sessions, private notes and reading positions are never exported. `npm run pier -- verify <dir>` re-checks every hash and the journal chain with no database; `verify <capsule.json>` does the same for a backup downloaded from the dashboard. Against Neon it uses `DATABASE_URL` from `.env.local` and only reads.

## 5. Current status (checked 2026-12-06, Node 22)

| Check                                         | Result                      |
| --------------------------------------------- | --------------------------- |
| `npm run check`                               | Pass, 0 errors / 0 warnings |
| `npm test`                                    | Pass, 65 tests in 8 files   |
| `npm run build`                               | Pass                        |
| `MOBILE_VALIDATE_ONLY=1 npm run build:mobile` | Pass                        |
| `npm run test:smoke`                          | Pass                        |
| Native Android/iOS build, device test         | Not done                    |

## 6. Next steps, in order

1. **Migration rehearsal.** Copy the live Neon archive to a development branch, review all three migrations, run `npm run db:migrate`, adopt existing documents into the journal, and check stored HTML appearance, passwords, attachments and revisions (see `docs/migration.md`).
2. **Decide which optional services to switch on.** AI needs `ANTHROPIC_API_KEY` and a review of sending archive text to Anthropic (`docs/ai.md`). Payments need merchant accounts and sandbox testing first (`docs/payments.md`); Fonepay, ConnectIPS and UPI (PhonePe, Google Pay) are not built.
3. **Login.** Either implement Google sign-in (server-side OAuth in `lib/server/auth.ts` + `api.ts`) or hide the disabled button. Localise the login page strings through `$t(...)`.
4. **Decide on downloads.** The download button is gone but `download()` in `lib/client/offline.ts` and the `src/offline/` reader remain. Restore a button in `DocumentReader.svelte` or remove the dead code with its service worker and tests.
5. **Tidy leftovers.** Unused strings in `src/lib/i18n.ts` (Downloads, Excerpts, Mission, Store, …) and unused HTML in `src/lib/content/`.
6. **Visual and device testing.** Review pages in a real browser (desktop and phone width), then compile and test Android/iOS on devices before any store work.
7. **Release only with explicit approval.** Production deployment, live payments and store submission need separate authorisation.

Before every push: `npm run check`, `npm test`, `npm run build`, `npm run build:mobile`, and `npm run test:smoke`.
