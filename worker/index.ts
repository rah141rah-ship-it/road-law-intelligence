interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

const allowedStatuses = ['در انتظار بررسی', 'معتبر', 'اصلاح‌شده', 'منسوخ', 'نامشخص'];

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function mapDocument(row: Record<string, unknown>) {
  const parse = (value: unknown, fallback: unknown) => {
    try { return typeof value === 'string' ? JSON.parse(value) : fallback; } catch { return fallback; }
  };
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    type: row.document_type,
    issuingAuthority: row.issuing_authority,
    number: row.document_number,
    issuedAt: row.issued_at,
    effectiveStatus: row.effective_status,
    sourceUrl: row.source_url,
    officialText: row.official_text,
    explanatoryText: row.explanatory_text,
    analysis: row.analysis,
    tags: parse(row.tags_json, []),
    isSample: Boolean(row.is_sample),
    publicationDate: row.publication_date || undefined,
    publicationReference: row.publication_reference || undefined,
    effectiveFrom: row.effective_from || undefined,
    effectiveTo: row.effective_to || undefined,
    sourceName: row.source_name || undefined,
    sourceVerifiedAt: row.source_verified_at || undefined,
    provisions: parse(row.provisions_json, []),
    relations: parse(row.relations_json, []),
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      try {
        await env.DB.prepare('SELECT 1').first();
        return json({ status: 'ok', database: 'connected' });
      } catch {
        return json({ status: 'degraded', database: 'unavailable' }, 503);
      }
    }

    if (url.pathname === '/api/v1/documents' && request.method === 'GET') {
      try {
        const page = Math.max(1, Math.min(10000, Number(url.searchParams.get('page')) || 1));
        const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 25));
        const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
        const category = (url.searchParams.get('category') || '').trim().slice(0, 200);
        const status = (url.searchParams.get('status') || '').trim();
        if (status && !allowedStatuses.includes(status)) return json({ error: 'Invalid status' }, 400);

        const conditions: string[] = [];
        const values: string[] = [];
        if (q) {
          conditions.push("(title LIKE ? OR issuing_authority LIKE ? OR document_number LIKE ? OR tags_json LIKE ?)");
          const term = '%' + q + '%';
          values.push(term, term, term, term);
        }
        if (category) { conditions.push('category = ?'); values.push(category); }
        if (status) { conditions.push('effective_status = ?'); values.push(status); }
        const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
        const count = await env.DB.prepare('SELECT COUNT(*) AS total FROM legal_documents' + where).bind(...values).first<{total:number}>();
        const rows = await env.DB.prepare(
          'SELECT * FROM legal_documents' + where + ' ORDER BY updated_at DESC LIMIT ? OFFSET ?'
        ).bind(...values, limit, (page - 1) * limit).all<Record<string, unknown>>();
        return json({ items: rows.results.map(mapDocument), page, limit, total: count?.total || 0 });
      } catch {
        return json({ error: 'Database query failed' }, 503);
      }
    }

    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
