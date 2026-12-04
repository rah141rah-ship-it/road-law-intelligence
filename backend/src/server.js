import 'dotenv/config'
import crypto from 'node:crypto'
import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import pg from 'pg'
import { z } from 'zod'

const { Pool } = pg
const app = express()
const port = Number(process.env.PORT || 8080)
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : undefined
})

const origins = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',').map(x => x.trim()).filter(Boolean)
app.disable('x-powered-by')
app.use(helmet())
app.use(cors({
  origin(origin, callback) {
    if (!origin || origins.includes(origin)) return callback(null, true)
    return callback(new Error('Origin is not allowed by CORS'))
  }
}))
app.use(express.json({ limit: '1mb' }))
app.use('/api/', rateLimit({ windowMs: 60000, limit: 90, standardHeaders: 'draft-7', legacyHeaders: false }))

const statusValues = ['در انتظار بررسی', 'معتبر', 'اصلاح‌شده', 'منسوخ', 'نامشخص']
const relationValues = ['اصلاح می‌کند', 'اصلاح شده توسط', 'نسخ می‌کند', 'نسخ شده توسط', 'مرتبط با', 'مستند به']
const provisionSchema = z.object({
  id: z.string().min(1).max(120),
  number: z.string().min(1).max(80),
  heading: z.string().max(500).optional(),
  officialText: z.string(),
  notes: z.string().optional()
})
const relationSchema = z.object({
  documentId: z.string().min(1).max(120),
  relation: z.enum(relationValues),
  note: z.string().max(2000).optional()
})
const documentSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(1000),
  category: z.string().min(1).max(200),
  type: z.string().min(1).max(200),
  issuingAuthority: z.string().min(1).max(500),
  number: z.string().min(1).max(200),
  issuedAt: z.string().min(1).max(80),
  effectiveStatus: z.enum(statusValues),
  sourceUrl: z.string().url().or(z.literal('')),
  officialText: z.string(),
  explanatoryText: z.string(),
  analysis: z.string(),
  tags: z.array(z.string().max(100)).max(100),
  isSample: z.boolean(),
  publicationDate: z.string().optional(),
  publicationReference: z.string().optional(),
  effectiveFrom: z.string().optional(),
  effectiveTo: z.string().optional(),
  sourceName: z.string().optional(),
  sourceVerifiedAt: z.string().optional(),
  provisions: z.array(provisionSchema).optional(),
  relations: z.array(relationSchema).optional()
}).strict().superRefine((doc, ctx) => {
  if (doc.effectiveStatus === 'معتبر' && (doc.isSample || !doc.sourceUrl || !doc.sourceName || !doc.sourceVerifiedAt)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'A valid document requires a verified source, verification timestamp, and non-sample status.' })
  }
})

const roleTokens = {
  admin: process.env.ADMIN_API_TOKEN || '',
  editor: process.env.EDITOR_API_TOKEN || '',
  reviewer: process.env.REVIEWER_API_TOKEN || ''
}
function requireRole(allowedRoles) {
  return (req, res, next) => {
    const supplied = (req.get('authorization') || '').replace(/^Bearer\s+/i, '')
    if (!supplied) return res.status(401).json({ error: 'Unauthorized' })
    const role = Object.entries(roleTokens).find(([, token]) => {
      if (token.length < 32) return false
      const a = Buffer.from(token)
      const b = Buffer.from(supplied)
      return a.length === b.length && crypto.timingSafeEqual(a, b)
    })?.[0]
    if (!role) return res.status(401).json({ error: 'Unauthorized' })
    if (!allowedRoles.includes(role)) return res.status(403).json({ error: 'Insufficient role' })
    req.actorRole = role
    next()
  }
}
async function recordAudit(actorRole, action, documentId, details = {}, executor = pool) {
  await executor.query(
    'INSERT INTO audit_events (actor_role, action, document_id, details) VALUES ($1,$2,$3,$4::jsonb)',
    [actorRole, action, documentId || null, JSON.stringify(details)]
  )
}

function mapDocument(row) {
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
    tags: row.tags,
    isSample: row.is_sample,
    publicationDate: row.publication_date,
    publicationReference: row.publication_reference,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
    sourceName: row.source_name,
    sourceVerifiedAt: row.source_verified_at,
    provisions: row.provisions,
    relations: row.relations
  }
}

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1')
    res.json({ status: 'ok', database: 'connected' })
  } catch {
    res.status(503).json({ status: 'degraded', database: 'unavailable' })
  }
})

app.get('/api/v1/documents', async (req, res, next) => {
  try {
    const page = Math.max(1, Math.min(10000, Number(req.query.page) || 1))
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 25))
    const q = String(req.query.q || '').trim().slice(0, 200)
    const category = String(req.query.category || '').trim().slice(0, 200)
    const status = String(req.query.status || '').trim()
    if (status && !statusValues.includes(status)) return res.status(400).json({ error: 'Invalid status' })

    const values = []
    const where = []
    if (q) {
      values.push('%' + q + '%')
      const p = values.length
      where.push('(title ILIKE $' + p + ' OR issuing_authority ILIKE $' + p + ' OR document_number ILIKE $' + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')')
    }
    if (category) {
      values.push(category)
      where.push('category = $' + values.length)
    }
    if (status) {
      values.push(status)
      where.push('effective_status = $' + values.length)
    }

    const clause = where.length ? 'WHERE ' + where.join(' AND ') : ''
    const count = await pool.query('SELECT count(*)::int AS total FROM legal_documents ' + clause, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(
      'SELECT * FROM legal_documents ' + clause + ' ORDER BY updated_at DESC LIMIT $' + limitParam + ' OFFSET $' + offsetParam,
      values
    )
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) {
    next(error)
  }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) {
    next(error)
  }
})

app.post('/api/v1/documents', requireRole(['admin', 'editor']), async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query(
      'INSERT INTO legal_documents (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb) RETURNING *',
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    await recordAudit(req.actorRole, 'document.created', d.id, { status: d.effectiveStatus }, client)
    await client.query('COMMIT')
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  } finally {
    client.release()
  }
})


app.patch('/api/v1/documents/:id/status', requireRole(['admin', 'reviewer']), async (req, res, next) => {
  const schema = z.object({ status: z.enum(statusValues), note: z.string().max(2000).optional() })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid review decision', details: parsed.error.issues })
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const current = await client.query('SELECT * FROM legal_documents WHERE id = $1 FOR UPDATE', [req.params.id])
    if (!current.rowCount) {
      await client.query('ROLLBACK')
      return res.status(404).json({ error: 'Document not found' })
    }
    const doc = current.rows[0]
    if (parsed.data.status === 'معتبر' && (doc.is_sample || !doc.source_url || !doc.source_name || !doc.source_verified_at)) {
      await client.query('ROLLBACK')
      return res.status(409).json({ error: 'A sample or unverified-source document cannot be approved.' })
    }
    const updated = await client.query('UPDATE legal_documents SET effective_status = $1 WHERE id = $2 RETURNING *', [parsed.data.status, req.params.id])
    await recordAudit(req.actorRole, 'document.status_changed', req.params.id, { from: doc.effective_status, to: parsed.data.status, note: parsed.data.note || '' }, client)
    await client.query('COMMIT')
    res.json(mapDocument(updated.rows[0]))
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    next(error)
  } finally {
    client.release()
  }
})

app.get('/api/v1/audit-events', requireRole(['admin']), async (req, res, next) => {
  try {
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50))
    const result = await pool.query('SELECT id, actor_role, action, document_id, details, created_at FROM audit_events ORDER BY created_at DESC LIMIT $1', [limit])
    res.json({ items: result.rows })
  } catch (error) { next(error) }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

export { app, pool }

if (process.env.NODE_ENV !== 'test') {
  const server = app.listen(port, () => console.log('Road Law API listening on ' + port))
  async function shutdown() {
    server.close()
    await pool.end()
    process.exit(0)
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}
