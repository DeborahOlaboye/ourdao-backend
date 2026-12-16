import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildServer } from '../src/api/server.js'
import { query } from '../src/db/index.js'
import { closeDb, resetDb } from './db.js'

// Issue #667: nextCursor alone doesn't tell a client whether to resubmit it
// as ?before= or ?after= — that depends on the request's own `order`, which
// a generic client has no reason to have hardcoded a mapping from.
// nextCursorParam makes the pairing explicit in the response itself.
describe('API: GET /api/events nextCursorParam (issue #667)', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    await resetDb()
    app = await buildServer()
    await app.ready()

    await query(`
      INSERT INTO events (id, ledger, closed_at, contract_id, symbol, topics, data) VALUES
      ('100-1', 100, now(), 'C1', 'staked', '[]', '[]'),
      ('100-2', 100, now(), 'C1', 'staked', '[]', '[]'),
      ('101-1', 101, now(), 'C1', 'staked', '[]', '[]'),
      ('101-2', 101, now(), 'C1', 'staked', '[]', '[]'),
      ('102-1', 102, now(), 'C1', 'staked', '[]', '[]')
    `)
  })
  afterAll(closeDb)

  it('defaults to order=desc and pairs nextCursor with "before"', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/events?limit=2' })
    const body = res.json()
    expect(body.nextCursorParam).toBe('before')
    expect(body.nextCursor).toBe(body.events[body.events.length - 1].id)
  })

  it('order=asc pairs nextCursor with "after"', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/events?order=asc&limit=2' })
    const body = res.json()
    expect(body.nextCursorParam).toBe('after')
    expect(body.nextCursor).toBe(body.events[body.events.length - 1].id)
  })

  it('omits nextCursor and nextCursorParam together when a page is empty', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/events?symbol=loan_req' })
    const body = res.json()
    expect(body.events).toHaveLength(0)
    expect(body.nextCursor).toBeUndefined()
    expect(body.nextCursorParam).toBeUndefined()
  })

  it('walks the full ?order=asc feed using only nextCursor/nextCursorParam from the response, never a hardcoded param name', async () => {
    const seen: string[] = []
    let url = '/api/events?order=asc&limit=2'

    for (let i = 0; i < 10; i++) {
      const res = await app.inject({ method: 'GET', url })
      const body = res.json()
      seen.push(...body.events.map((e: { id: string }) => e.id))

      if (!body.nextCursor) break
      expect(body.nextCursorParam).toBe('after')
      url = `/api/events?order=asc&limit=2&${body.nextCursorParam}=${body.nextCursor}`
    }

    expect(seen).toEqual(['100-1', '100-2', '101-1', '101-2', '102-1'])
  })

  it('walks the full default (?order=desc) feed using only nextCursor/nextCursorParam from the response', async () => {
    const seen: string[] = []
    let url = '/api/events?limit=2'

    for (let i = 0; i < 10; i++) {
      const res = await app.inject({ method: 'GET', url })
      const body = res.json()
      seen.push(...body.events.map((e: { id: string }) => e.id))

      if (!body.nextCursor) break
      expect(body.nextCursorParam).toBe('before')
      url = `/api/events?limit=2&${body.nextCursorParam}=${body.nextCursor}`
    }

    expect(seen).toEqual(['102-1', '101-2', '101-1', '100-2', '100-1'])
  })
})
