import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildServer } from '../src/api/server.js'
import { query } from '../src/db/index.js'
import { closeDb, resetDb } from './db.js'

// Issue #668: GET /api/events' ?decode_error= filter used to only recognize
// the literal string 'true' as "add a filter" — any other value, including
// the natural '?decode_error=false', was silently treated as "no filter",
// so a client could never ask for the common case (successfully-decoded
// rows only, decode failures excluded).
describe('API: GET /api/events ?decode_error= tri-state filter (issue #668)', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    await resetDb()
    app = await buildServer()
    await app.ready()

    await query(`
      INSERT INTO events (id, ledger, closed_at, contract_id, symbol, topics, data, decode_error) VALUES
      ('1', 100, now(), 'C1', 'loan_req', '[]', '[]', NULL),
      ('2', 100, now(), 'C1', 'loan_req', '[]', '[]', 'bad topic'),
      ('3', 101, now(), 'C1', 'loan_req', '[]', '[]', NULL)
    `)
  })
  afterAll(closeDb)

  it('omitted: returns every row regardless of decode_error', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/events' })
    expect(res.statusCode).toBe(200)
    expect(res.json().events).toHaveLength(3)
  })

  it('?decode_error=true: only rows with a decode error', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/events?decode_error=true' })
    expect(res.statusCode).toBe(200)
    const events = res.json().events
    expect(events).toHaveLength(1)
    expect(events[0].id).toBe('2')
    expect(events[0].decode_error).toBe('bad topic')
  })

  it('?decode_error=false: only rows without a decode error, distinct from omitting the param', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/events?decode_error=false' })
    expect(res.statusCode).toBe(200)
    const events = res.json().events
    expect(events).toHaveLength(2)
    expect(events.map((e: { id: string }) => e.id).sort()).toEqual(['1', '3'])
    for (const e of events) expect(e.decode_error).toBeNull()
  })

  it('rejects an invalid decode_error value with 400', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/events?decode_error=maybe' })
    expect(res.statusCode).toBe(400)
  })
})
