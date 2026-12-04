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
  tags TEXT[] NOT NULL DEFAULT '{}',
  is_sample BOOLEAN NOT NULL DEFAULT TRUE,
  publication_date TEXT,
  publication_reference TEXT,
  effective_from TEXT,
  effective_to TEXT,
  source_name TEXT,
  source_verified_at TEXT,
  provisions JSONB NOT NULL DEFAULT '[]'::jsonb,
  relations JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS legal_documents_category_idx ON legal_documents(category);
CREATE INDEX IF NOT EXISTS legal_documents_status_idx ON legal_documents(effective_status);
CREATE INDEX IF NOT EXISTS legal_documents_updated_idx ON legal_documents(updated_at DESC);
-- Explicit regconfig selects the immutable to_tsvector(regconfig, text) overload.
CREATE INDEX IF NOT EXISTS legal_documents_search_idx ON legal_documents USING GIN (
  to_tsvector('simple'::regconfig, coalesce(title,'') || ' ' || coalesce(issuing_authority,'') || ' ' || coalesce(document_number,'') || ' ' || coalesce(array_to_string(tags,' '),''))
);

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS legal_documents_updated_at ON legal_documents;
CREATE TRIGGER legal_documents_updated_at BEFORE UPDATE ON legal_documents
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
