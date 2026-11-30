-- Append-only archive journal. Additive: creates one new table and never changes existing rows.
-- Every archive change (create, edit, restore, delete, recover) is written here with a full snapshot,
-- so deleted documents can be recovered and the archive's history can be replayed or exported.
CREATE TABLE IF NOT EXISTS archive_events (
 id BIGSERIAL PRIMARY KEY,
 at TIMESTAMPTZ NOT NULL DEFAULT now(),
 actor_id BIGINT,
 kind TEXT NOT NULL,
 document_id BIGINT,
 snapshot JSONB
);
CREATE INDEX IF NOT EXISTS archive_events_document ON archive_events(document_id, id);
INSERT INTO yogilib_migrations(name) VALUES('002-journal') ON CONFLICT DO NOTHING;
