-- Additive: append-only archive ledger (event log). Never updated or deleted by the app.
-- Each event links to the previous one by hash, so tampering or loss is detectable.
CREATE TABLE IF NOT EXISTS archive_events (seq BIGINT PRIMARY KEY,kind TEXT NOT NULL,document_id BIGINT,actor_id BIGINT,payload JSONB NOT NULL,prev_hash TEXT NOT NULL,hash TEXT UNIQUE NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS archive_events_document ON archive_events(document_id,seq);
INSERT INTO yogilib_migrations(name) VALUES('002-ledger') ON CONFLICT DO NOTHING;
