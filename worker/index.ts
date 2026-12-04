interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ADMIN_API_TOKEN?: string;
  EDITOR_API_TOKEN?: string;
  REVIEWER_API_TOKEN?: string;
}

type Role = 'admin' | 'editor' | 'reviewer';
const allowedStatuses = ['در انتظار بررسی', 'معتبر', 'اصلاح‌شده', 'منسوخ', 'نامشخص'] as const;
const allowedRelations = ['اصلاح می‌کند', 'اصلاح شده توسط', 'نسخ می‌کند', 'نسخ شده توسط', 'مرتبط با', 'مستند به'] as const;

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

function sameSecret(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) diff |= (left[i] || 0) ^ (right[i] || 0);
  return diff === 0;
}

function roleFor(request: Request, env: Env): Role | null {
  const header = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return null;
  const supplied = match[1];
  const candidates: [Role, string | undefined][] = [
    ['admin', env.ADMIN_API_TOKEN],
    ['editor', env.EDITOR_API_TOKEN],
    ['reviewer', env.REVIEWER_API_TOKEN],
  ];
  for (const [role, expected] of candidates) {
    if (expected && expected.length >= 32 && sameSecret(expected, supplied)) return role;
  }
  return null;
}

function parseJson(value: unknown, fallback: unknown) {
  try { return typeof value === 'string' ? JSON.parse(value) : fallback; } catch { return fallback; }
}

function mapDocument(row: Record<string, unknown>) {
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
    tags: parseJson(row.tags_json, []),
    isSample: Boolean(row.is_sample),
    publicationDate: row.publication_date || undefined,
    publicationReference: row.publication_reference || undefined,
    effectiveFrom: row.effective_from || undefined,
    effectiveTo: row.effective_to || undefined,
    sourceName: row.source_name || undefined,
    sourceVerifiedAt: row.source_verified_at || undefined,
    provisions: parseJson(row.provisions_json, []),
    relations: parseJson(row.relations_json, []),
  };
}

function validString(value: unknown, max = 5000): value is string {
  return typeof value === 'string' && value.length <= max;
}

function validDocument(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  const allowed = new Set([
    'id','title','category','type','issuingAuthority','number','issuedAt','effectiveStatus',
    'sourceUrl','officialText','explanatoryText','analysis','tags','isSample','publicationDate',
    'publicationReference','effectiveFrom','effectiveTo','sourceName','sourceVerifiedAt','provisions','relations',
  ]);
  if (Object.keys(d).some(key => !allowed.has(key))) return false;
  if (!validString(d.id, 120) || !d.id.trim()) return false;
  if (!validString(d.title, 1000) || !d.title.trim()) return false;
  if (!validString(d.category, 200) || !d.category.trim()) return false;
  if (!validString(d.type, 200) || !d.type.trim()) return false;
  if (!validString(d.issuingAuthority, 500) || !d.issuingAuthority.trim()) return false;
  if (!validString(d.number, 200) || !d.number.trim()) return false;
  if (!validString(d.issuedAt, 80) || !d.issuedAt.trim()) return false;
  if (typeof d.effectiveStatus !== 'string' || !allowedStatuses.includes(d.effectiveStatus as typeof allowedStatuses[number])) return false;
  if (!validString(d.sourceUrl, 2048) || (d.sourceUrl !== '' && !/^https:\/\//i.test(d.sourceUrl))) return false;
  if (!validString(d.officialText, 100000) || !validString(d.explanatoryText, 30000) || !validString(d.analysis, 30000)) return false;
  if (!Array.isArray(d.tags) || d.tags.length > 100 || !d.tags.every(tag => validString(tag, 100))) return false;
  if (typeof d.isSample !== 'boolean') return false;
  if (d.effectiveStatus === 'معتبر' && (d.isSample || !d.sourceUrl || !validString(d.sourceName, 300) || !validString(d.sourceVerifiedAt, 80))) return false;
  for (const key of ['publicationDate','publicationReference','effectiveFrom','effectiveTo','sourceName','sourceVerifiedAt']) {
    if (d[key] !== undefined && !validString(d[key], 500)) return false;
  }
  if (d.provisions !== undefined && (!Array.isArray(d.provisions) || d.provisions.length > 500)) return false;
  if (d.relations !== undefined && (!Array.isArray(d.relations) || d.relations.length > 500)) return false;
  return true;
}

async function readBody(request: Request): Promise<unknown> {
  try { return await request.json(); } catch { return null; }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/health') {
      try {
        await env.DB.prepare('SELECT 1').first();
        return json({ status: 'ok', database: 'connected' });
      } catch {
        return json({ status: 'degraded', database: 'unavailable' }, 503);
      }
    }

    if (path === '/api/v1/session' && request.method === 'GET') {
      const role = roleFor(request, env);
      return role ? json({ authenticated: true, role }) : json({ error: 'Unauthorized' }, 401);
    }

    if (path === '/api/v1/documents' && request.method === 'GET') {
      try {
        const page = Math.max(1, Math.min(10000, Number(url.searchParams.get('page')) || 1));
        const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 25));
        const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
        const category = (url.searchParams.get('category') || '').trim().slice(0, 200);
        const status = (url.searchParams.get('status') || '').trim();
        if (status && !allowedStatuses.includes(status as typeof allowedStatuses[number])) return json({ error: 'Invalid status' }, 400);

        const conditions: string[] = [];
        const values: string[] = [];
        if (q) {
          conditions.push('(title LIKE ? OR issuing_authority LIKE ? OR document_number LIKE ? OR tags_json LIKE ?)');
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

    if (path.startsWith('/api/v1/documents/') && path.endsWith('/status') && request.method === 'PATCH') {
      const role = roleFor(request, env);
      if (!role) return json({ error: 'Unauthorized' }, 401);
      if (role !== 'admin' && role !== 'reviewer') return json({ error: 'Insufficient role' }, 403);
      const id = decodeURIComponent(path.slice('/api/v1/documents/'.length, -'/status'.length));
      const body = await readBody(request) as Record<string, unknown> | null;
      if (!body || typeof body.status !== 'string' || !allowedStatuses.includes(body.status as typeof allowedStatuses[number]) || (body.note !== undefined && !validString(body.note, 2000)) || Object.keys(body).some(k => !['status','note'].includes(k))) {
        return json({ error: 'Invalid review decision' }, 400);
      }
      try {
        const current = await env.DB.prepare('SELECT * FROM legal_documents WHERE id = ?').bind(id).first<Record<string, unknown>>();
        if (!current) return json({ error: 'Document not found' }, 404);
        if (body.status === 'معتبر' && (Boolean(current.is_sample) || !current.source_url || !current.source_name || !current.source_verified_at)) {
          return json({ error: 'A sample or unverified-source document cannot be approved.' }, 409);
        }
        const auditDetails = JSON.stringify({ from: current.effective_status, to: body.status, note: body.note || '' });
        await env.DB.batch([
          env.DB.prepare('UPDATE legal_documents SET effective_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(body.status, id),
          env.DB.prepare('INSERT INTO audit_events (actor_role, action, document_id, details_json) VALUES (?, ?, ?, ?)').bind(role, 'document.status_changed', id, auditDetails),
        ]);
        const updated = await env.DB.prepare('SELECT * FROM legal_documents WHERE id = ?').bind(id).first<Record<string, unknown>>();
        return updated ? json(mapDocument(updated)) : json({ error: 'Document not found' }, 404);
      } catch {
        return json({ error: 'Database update failed' }, 503);
      }
    }

    if (path === '/api/v1/documents' && request.method === 'POST') {
      const role = roleFor(request, env);
      if (!role) return json({ error: 'Unauthorized' }, 401);
      if (role !== 'admin' && role !== 'editor') return json({ error: 'Insufficient role' }, 403);
      const body = await readBody(request);
      if (!validDocument(body)) return json({ error: 'Invalid document payload' }, 400);
      const d = body;
      const tags = JSON.stringify(d.tags);
      const provisions = JSON.stringify(d.provisions || []);
      const relations = JSON.stringify(d.relations || []);
      try {
        await env.DB.batch([
          env.DB.prepare('INSERT INTO legal_documents (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags_json,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions_json,relations_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .bind(d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,tags,d.isSample ? 1 : 0,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,provisions,relations),
          env.DB.prepare('INSERT INTO audit_events (actor_role, action, document_id, details_json) VALUES (?, ?, ?, ?)').bind(role,'document.created',d.id,JSON.stringify({status:d.effectiveStatus})),
        ]);
        const created = await env.DB.prepare('SELECT * FROM legal_documents WHERE id = ?').bind(d.id).first<Record<string, unknown>>();
        return created ? json(mapDocument(created), 201) : json({ error: 'Document creation failed' }, 500);
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        if (message.includes('UNIQUE')) return json({ error: 'Document ID already exists' }, 409);
        return json({ error: 'Database insert failed' }, 503);
      }
    }

    if (path === '/api/v1/audit-events' && request.method === 'GET') {
      const role = roleFor(request, env);
      if (!role) return json({ error: 'Unauthorized' }, 401);
      if (role !== 'admin') return json({ error: 'Insufficient role' }, 403);
      try {
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));
        const rows = await env.DB.prepare('SELECT id, actor_role, action, document_id, details_json, created_at FROM audit_events ORDER BY created_at DESC LIMIT ?').bind(limit).all();
        return json({ items: rows.results });
      } catch {
        return json({ error: 'Audit query failed' }, 503);
      }
    }

    if (path.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};
