CREATE TABLE IF NOT EXISTS audit_events (
  id BIGSERIAL PRIMARY KEY,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('admin','editor','reviewer')),
  action TEXT NOT NULL,
  document_id TEXT REFERENCES legal_documents(id) ON DELETE SET NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_events_created_idx ON audit_events(created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_document_idx ON audit_events(document_id);
