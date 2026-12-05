-- Additive: an append-only, hash-chained event log of archive changes.
-- Every create, edit, restore and deletion of a public archive document is
-- recorded here with the document's full resulting state, so the archive's
-- current contents can always be replayed and checked from this log alone.
-- Private notes and reading positions are deliberately not recorded.
-- Explicit migration only on external Postgres; review before db:migrate.
CREATE TABLE IF NOT EXISTS archive_events (
 seq BIGSERIAL PRIMARY KEY,
 kind TEXT NOT NULL,
 document_id BIGINT NOT NULL,
 actor_id BIGINT,
 payload JSONB NOT NULL,
 at TEXT NOT NULL,
 prev_hash TEXT NOT NULL,
 hash TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS archive_events_document ON archive_events(document_id, seq);
-- The log is append-only: UPDATE and DELETE statements on it do nothing.
-- (TRUNCATE and DROP still work for a database owner; the hash chain and
-- exported copies are what detect that.)
CREATE OR REPLACE RULE archive_events_no_update AS ON UPDATE TO archive_events DO INSTEAD NOTHING;
CREATE OR REPLACE RULE archive_events_no_delete AS ON DELETE TO archive_events DO INSTEAD NOTHING;
INSERT INTO yogilib_migrations(name) VALUES('002-ledger') ON CONFLICT DO NOTHING;
