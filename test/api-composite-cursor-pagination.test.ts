import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildServer } from '../src/api/server.js'
import { query } from '../src/db/index.js'
import { closeDb, resetDb } from './db.js'

// Issue #665: GET /api/interest, GET /api/admin/log, and GET /api/documents
// each paginated with a bare `ledger < $N` comparison. When a page boundary
// fell in the middle of a ledger with more than one matching row, the
// remaining rows at that ledger were silently skipped — the same defect
// issue #377 already fixed for GET /members/:address/activity's eventCursor
// pattern, just unfixed here. Each of these three tables seeds two rows
// sharing a ledger straddling the page boundary and walks the whole feed
// with a small ?limit=, asserting every row is returned exactly once.
describe('API: composite (ledger, id) cursor pagination (issue #665)', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    await resetDb()
    app = await buildServer()
    await app.ready()
  })
  afterAll(closeDb)

  async function walkPages(
    basePath: string,
    cursorParam = 'before'
  ): Promise<string[]> {
    const seenIds: string[] = []
    let url = basePath
    for (let i = 0; i < 20; i++) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode).toBe(200)
      const rows: { id: number | string, ledger: number }[] = res.json()
      if (rows.length === 0) break
      for (const row of rows) seenIds.push(`${row.ledger}-${row.id}`)
      const last = rows[rows.length - 1]!
      url = `${basePath}${basePath.includes('?') ? '&' : '?'}${cursorParam}=${last.ledger}-${last.id}`
    }
    return seenIds
  }

  it('GET /api/interest pages through two rows sharing a ledger without dropping either', async () => {
    await query(`
      INSERT INTO interest_distributions (event_id, ledger, amount, active_members) VALUES
      ('ev-1', 100, '1000', 5),
      ('ev-2', 100, '2000', 5),
      ('ev-3', 101, '3000', 5)
    `)

    const seen = await walkPages('/api/interest?limit=1')
    expect(seen.sort()).toEqual(['100-1', '100-2', '101-3'].sort())
    expect(new Set(seen).size).toBe(3)
  })

  it('GET /api/documents pages through two rows sharing a ledger without dropping either', async () => {
    await query(`
      INSERT INTO documents (event_id, proposal_id, kind, caller, ledger) VALUES
      ('ev-1', 1, 'loan', 'GABORROWER1', 100),
      ('ev-2', 2, 'loan', 'GABORROWER2', 100),
      ('ev-3', 3, 'loan', 'GABORROWER3', 101)
    `)

    const seen = await walkPages('/api/documents?limit=1')
    expect(seen).toHaveLength(3)
    expect(new Set(seen).size).toBe(3)
  })

  it('GET /api/admin/log pages through two rows sharing a ledger without dropping either', async () => {
    await query(`
      INSERT INTO events (id, ledger, closed_at, contract_id, symbol, topics, data) VALUES
      ('100-1', 100, now(), 'C1', 'init', '[]', '[]'),
      ('100-2', 100, now(), 'C1', 'init', '[]', '[]'),
      ('101-1', 101, now(), 'C1', 'init', '[]', '[]')
    `)

    const seenIds: string[] = []
    let url = '/api/admin/log?limit=1'
    for (let i = 0; i < 20; i++) {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode).toBe(200)
      const rows: { id: string }[] = res.json()
      if (rows.length === 0) break
      for (const row of rows) seenIds.push(row.id)
      const last = rows[rows.length - 1]!
      url = `/api/admin/log?limit=1&before=${last.id}`
    }

    expect(seenIds.sort()).toEqual(['100-1', '100-2', '101-1'].sort())
    expect(new Set(seenIds).size).toBe(3)
  })

  it('GET /api/interest still accepts a bare ledger cursor (backward compatibility)', async () => {
    await query(`
      INSERT INTO interest_distributions (event_id, ledger, amount, active_members) VALUES
      ('ev-1', 100, '1000', 5),
      ('ev-2', 101, '2000', 5)
    `)
    const res = await app.inject({ method: 'GET', url: '/api/interest?before=101' })
    expect(res.statusCode).toBe(200)
    const rows = res.json()
    expect(rows).toHaveLength(1)
    expect(rows[0].ledger).toBe(100)
  })

  it('GET /api/documents still accepts a bare ledger cursor (backward compatibility)', async () => {
    await query(`
      INSERT INTO documents (event_id, proposal_id, kind, caller, ledger) VALUES
      ('ev-1', 1, 'loan', 'GABORROWER1', 100),
      ('ev-2', 2, 'loan', 'GABORROWER2', 101)
    `)
    const res = await app.inject({ method: 'GET', url: '/api/documents?before=101' })
    expect(res.statusCode).toBe(200)
    const rows = res.json()
    expect(rows).toHaveLength(1)
    expect(rows[0].ledger).toBe(100)
  })

  it('GET /api/interest rejects a malformed cursor with 400', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/interest?before=not-a-cursor' })
    expect(res.statusCode).toBe(400)
  })

  it('GET /api/documents rejects a malformed cursor with 400', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/documents?before=not-a-cursor' })
    expect(res.statusCode).toBe(400)
  })
})
