-- Additive: append-only, hash-chained record of archive changes (the "chronicle").
-- Each row commits to the previous row's hash and to a digest of its payload, so edited or removed history is detectable.
-- A payload may later be redacted (set to NULL) while payload_hash keeps the chain verifiable.
-- Only archive-level events are recorded. Private notes and reading positions are never written here.
CREATE TABLE IF NOT EXISTS chronicle (
 seq BIGINT PRIMARY KEY,
 kind TEXT NOT NULL,
 subject TEXT,
 actor BIGINT,
 payload JSONB,
 payload_hash TEXT NOT NULL,
 created_at TEXT NOT NULL,
 prev_hash TEXT NOT NULL,
 hash TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS chronicle_subject ON chronicle(subject);
INSERT INTO yogilib_migrations(name) VALUES('002-chronicle') ON CONFLICT DO NOTHING
