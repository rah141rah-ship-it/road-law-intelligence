import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

process.env.NODE_ENV = 'test'
process.env.DATABASE_URL ||= 'postgresql://roadlaw:roadlaw_test_password@localhost:5432/roadlaw_test'
process.env.ADMIN_API_TOKEN ||= 'admin_test_token_012345678901234567890123456789'
process.env.EDITOR_API_TOKEN ||= 'editor_test_token_012345678901234567890123456789'
process.env.REVIEWER_API_TOKEN ||= 'reviewer_test_token_012345678901234567890123456789'
process.env.CORS_ORIGINS ||= 'http://localhost:5173'

const { app, pool } = await import('../src/server.js')
let server
let baseUrl

const tokens = {
  admin: process.env.ADMIN_API_TOKEN,
  editor: process.env.EDITOR_API_TOKEN,
  reviewer: process.env.REVIEWER_API_TOKEN
}
const headers = role => ({ authorization: `Bearer ${tokens[role]}`, 'content-type': 'application/json' })

function documentPayload(id, overrides = {}) {
  return {
    id, title: 'آزمون سند', category: 'آزمون', type: 'آزمایشی',
    issuingAuthority: 'مرجع آزمون', number: id, issuedAt: '2026-01-01',
    effectiveStatus: 'در انتظار بررسی', sourceUrl: '', officialText: 'متن آزمون',
    explanatoryText: '', analysis: '', tags: ['آزمون'], isSample: true,
    ...overrides
  }
}

async function applyMigrations() {
  for (const file of ['../migrations/001_initial.sql', '../migrations/002_audit_events.sql']) {
    const sql = await readFile(new URL(file, import.meta.url), 'utf8')
    await pool.query(sql)
  }
}

before(async () => {
  await applyMigrations()
  await pool.query('TRUNCATE audit_events, legal_documents RESTART IDENTITY CASCADE')
  server = app.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve))
  await pool.end()
})

test('unauthenticated document creation is rejected', async () => {
  const response = await fetch(`${baseUrl}/api/v1/documents`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(documentPayload('auth-denied'))
  })
  assert.equal(response.status, 401)
})

test('editor can create a draft and audit event is committed with it', async () => {
  const payload = documentPayload('draft-atomic-1')
  const response = await fetch(`${baseUrl}/api/v1/documents`, {
    method: 'POST', headers: headers('editor'), body: JSON.stringify(payload)
  })
  assert.equal(response.status, 201)
  const audit = await pool.query(
    "SELECT action, document_id FROM audit_events WHERE document_id = $1", [payload.id]
  )
  assert.equal(audit.rowCount, 1)
  assert.equal(audit.rows[0].action, 'document.created')
})

test('editor cannot change review status', async () => {
  const response = await fetch(`${baseUrl}/api/v1/documents/draft-atomic-1/status`, {
    method: 'PATCH', headers: headers('editor'),
    body: JSON.stringify({ status: 'معتبر' })
  })
  assert.equal(response.status, 403)
})

test('reviewer cannot approve a sample or unverified document', async () => {
  const response = await fetch(`${baseUrl}/api/v1/documents/draft-atomic-1/status`, {
    method: 'PATCH', headers: headers('reviewer'),
    body: JSON.stringify({ status: 'معتبر' })
  })
  assert.equal(response.status, 409)
  const current = await pool.query('SELECT effective_status FROM legal_documents WHERE id = $1', ['draft-atomic-1'])
  assert.equal(current.rows[0].effective_status, 'در انتظار بررسی')
})

test('only admin can read audit events', async () => {
  const denied = await fetch(`${baseUrl}/api/v1/audit-events`, { headers: headers('reviewer') })
  assert.equal(denied.status, 403)
  const allowed = await fetch(`${baseUrl}/api/v1/audit-events`, { headers: headers('admin') })
  assert.equal(allowed.status, 200)
  const body = await allowed.json()
  assert.ok(body.items.some(item => item.document_id === 'draft-atomic-1'))
})

test('invalid document payload is rejected before persistence', async () => {
  const response = await fetch(`${baseUrl}/api/v1/documents`, {
    method: 'POST', headers: headers('editor'),
    body: JSON.stringify({ ...documentPayload('invalid-doc'), unexpected: true })
  })
  assert.equal(response.status, 400)
  const row = await pool.query('SELECT id FROM legal_documents WHERE id = $1', ['invalid-doc'])
  assert.equal(row.rowCount, 0)
})
