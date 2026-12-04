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
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : undefined })

const origins = (process.env.CORS_ORIGINS || 'http://localhost:5173').split(',').map(x => x.trim()).filter(Boolean)
app.disable('x-powered-by')
app.use(helmet())
app.use(cors({ origin(origin, callback) {
  if (!origin || origins.includes(origin)) return callback(null, true)
  return callback(new Error('Origin is not allowed by CORS'))
} }))
app.use(express.json({ limit: '1mb' }))
app.use('/api/', rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: 'draft-7', legacyHeaders: false }))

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

function requireAdmin(req, res, next) {
  const configured = process.env.ADMIN_API_TOKEN || ''
  const supplied = (req.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (configured.length < 32) return res.status(503).json({ error: 'Admin API is not configured with a sufficiently long token.' })
  const a = Buffer.from(configured)
  const b = Buffer.from(supplied)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Unauthorized' })
  next()
}

function mapDocument(row) {
  return {
    id: row.id, title: row.title, category: row.category, type: row.document_type,
    issuingAuthority: row.issuing_authority, number: row.document_number, issuedAt: row.issued_at,
    effectiveStatus: row.effective_status, sourceUrl: row.source_url, officialText: row.official_text,
    explanatoryText: row.explanatory_text, analysis: row.analysis, tags: row.tags, isSample: row.is_sample,
    publicationDate: row.publication_date, publicationReference: row.publication_reference,
    effectiveFrom: row.effective_from, effectiveTo: row.effective_to, sourceName: row.source_name,
    sourceVerifiedAt: row.source_verified_at, provisions: row.provisions, relations: row.relations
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
    if (q) { values.push(`%${q}%`); const p = values.length; where.push('(title ILIKE 
    if (category) { values.push(category); where.push('category = 
    if (status) { values.push(status); where.push('effective_status = 
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query('SELECT * FROM legal_documents ' + clause + ' ORDER BY updated_at DESC LIMIT 
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + values.length) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + values.length) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + values.length) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + limitParam + ' OFFSET 
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + values.length) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + values.length) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + values.length) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + offsetParam, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + values.length) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + values.length) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + values.length) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR issuing_authority ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + ' OR document_number ILIKE 
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
 + p + " OR array_to_string(tags, ' ') ILIKE $" + p + ')') }
    if (category) { values.push(category); where.push(`category = ${values.length}`) }
    if (status) { values.push(status); where.push(`effective_status = ${values.length}`) }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const count = await pool.query(`SELECT count(*)::int AS total FROM legal_documents ${clause}`, values)
    values.push(limit, (page - 1) * limit)
    const limitParam = values.length - 1
    const offsetParam = values.length
    const rows = await pool.query(`SELECT * FROM legal_documents ${clause} ORDER BY updated_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`, values)
    res.json({ items: rows.rows.map(mapDocument), page, limit, total: count.rows[0].total })
  } catch (error) { next(error) }
})

app.get('/api/v1/documents/:id', async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM legal_documents WHERE id = $1', [req.params.id])
    if (!result.rowCount) return res.status(404).json({ error: 'Document not found' })
    res.json(mapDocument(result.rows[0]))
  } catch (error) { next(error) }
})

app.post('/api/v1/documents', requireAdmin, async (req, res, next) => {
  const parsed = documentSchema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid document', details: parsed.error.issues })
  const d = parsed.data
  try {
    const result = await pool.query(
      `INSERT INTO legal_documents
      (id,title,category,document_type,issuing_authority,document_number,issued_at,effective_status,source_url,official_text,explanatory_text,analysis,tags,is_sample,publication_date,publication_reference,effective_from,effective_to,source_name,source_verified_at,provisions,relations)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22::jsonb)
      RETURNING *`,
      [d.id,d.title,d.category,d.type,d.issuingAuthority,d.number,d.issuedAt,d.effectiveStatus,d.sourceUrl,d.officialText,d.explanatoryText,d.analysis,d.tags,d.isSample,d.publicationDate || null,d.publicationReference || null,d.effectiveFrom || null,d.effectiveTo || null,d.sourceName || null,d.sourceVerifiedAt || null,JSON.stringify(d.provisions || []),JSON.stringify(d.relations || [])]
    )
    res.status(201).json(mapDocument(result.rows[0]))
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Document ID already exists' })
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  console.error(error)
  res.status(500).json({ error: 'Internal server error' })
})

const server = app.listen(port, () => console.log(`Road Law API listening on ${port}`))
async function shutdown() {
  server.close()
  await pool.end()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
