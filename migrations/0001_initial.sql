CREATE TABLE IF NOT EXISTS legal_documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  document_type TEXT NOT NULL,
  issuing_authority TEXT NOT NULL,
  document_number TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  effective_status TEXT NOT NULL CHECK (effective_status IN ('در انتظار بررسی','معتبر','اصلاح‌شده','منسوخ','نامشخص')),
  source_url TEXT NOT NULL DEFAULT '',
  official_text TEXT NOT NULL DEFAULT '',
  explanatory_text TEXT NOT NULL DEFAULT '',
  analysis TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  is_sample INTEGER NOT NULL DEFAULT 1,
  publication_date TEXT,
  publication_reference TEXT,
  effective_from TEXT,
  effective_to TEXT,
  source_name TEXT,
  source_verified_at TEXT,
  provisions_json TEXT NOT NULL DEFAULT '[]',
  relations_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS legal_documents_category_idx ON legal_documents(category);
CREATE INDEX IF NOT EXISTS legal_documents_status_idx ON legal_documents(effective_status);
CREATE INDEX IF NOT EXISTS legal_documents_updated_idx ON legal_documents(updated_at DESC);
CREATE INDEX IF NOT EXISTS legal_documents_title_idx ON legal_documents(title);
CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('admin','editor','reviewer','system')),
  action TEXT NOT NULL,
  document_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(document_id) REFERENCES legal_documents(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS audit_events_created_idx ON audit_events(created_at DESC);
