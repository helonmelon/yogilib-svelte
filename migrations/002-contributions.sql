-- Additive: records of reader contributions. Stores no card, wallet or personal payer details.
CREATE TABLE IF NOT EXISTS contributions (id TEXT PRIMARY KEY,provider TEXT NOT NULL,amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),currency TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed')),user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,provider_ref TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),completed_at TIMESTAMPTZ);
CREATE UNIQUE INDEX IF NOT EXISTS contributions_provider_ref ON contributions(provider,provider_ref);
CREATE INDEX IF NOT EXISTS contributions_created ON contributions(created_at DESC);
INSERT INTO yogilib_migrations(name) VALUES('002-contributions') ON CONFLICT DO NOTHING;
