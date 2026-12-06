-- Additive: append-only, hash-chained archive event log ("ledger"). Never rewritten or reset.
-- Each row records one change to the archive. hash = sha256(prev_hash + canonical event).
CREATE TABLE IF NOT EXISTS archive_events (seq BIGSERIAL PRIMARY KEY,at TEXT NOT NULL,kind TEXT NOT NULL,document_id BIGINT,actor_id BIGINT,payload JSONB NOT NULL,prev_hash TEXT NOT NULL,hash TEXT NOT NULL UNIQUE);
CREATE INDEX IF NOT EXISTS archive_events_document ON archive_events(document_id,seq);
INSERT INTO yogilib_migrations(name) VALUES('002-ledger') ON CONFLICT DO NOTHING;
