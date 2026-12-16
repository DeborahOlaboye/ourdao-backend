import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildServer } from '../src/api/server.js'
import { closeDb, resetDb } from './db.js'
import { STREAM_CHANNELS, resetConnectedStreamsForTests } from '../src/api/stream.js'
import { pool } from '../src/db/index.js'

// Issue #666: registerStreamEndpoint's handler writes SSE frames straight to
// reply.raw via StreamClient and never calls reply.send() — the handler's own
// async function resolves as soon as the first frame is written (inside
// StreamClient#start), long before the connection actually closes.
// reply.hijack() is the documented, explicit way to tell Fastify this route
// has taken over the raw response and opt out of its own send/onSend
// lifecycle once the handler returns.
//
// As src/api/stream.ts's comment on the hijack() call explains, under the
// Fastify version this project pins, omitting it does not currently
// misbehave either — fastify/lib/wrap-thenable.js already skips its own
// `reply.send(undefined)` once `reply.raw.headersSent` is true, which it
// always is by the time start()'s promise resolves (it writes the initial
// "Connected" frame synchronously, before any `await`). This test suite
// therefore passes with or without hijack() today; it exists to pin the
// behavior hijack() makes an explicit guarantee rather than an incidental
// one, so a future Fastify version changing that internal check is caught
// here.
describe('API: /api/stream reply.hijack() (issue #666)', () => {
  let app: FastifyInstance
  let base: string | null = null
  const logLines: string[] = []

  beforeEach(async () => {
    await resetDb()
    resetConnectedStreamsForTests()
    base = null
    logLines.length = 0
    app = await buildServer({
      logger: { level: 'warn', stream: { write: (s: string) => void logLines.push(s) } },
    })
    await app.ready()
  })

  afterEach(async () => {
    await app.close()
    resetConnectedStreamsForTests()
    await closeDb()
  })

  async function openStream(path: string): Promise<import('node:http').IncomingMessage> {
    if (!base) {
      await app.listen({ port: 0, host: '127.0.0.1' })
      const address = app.server.address()
      if (!address || typeof address === 'string') throw new Error('expected TCP address')
      base = `http://127.0.0.1:${address.port}`
    }
    const http = await import('node:http')
    return new Promise((resolve, reject) => {
      const req = http.get(`${base}${path}`, (res) => resolve(res))
      req.on('error', reject)
    })
  }

  function collectSseFrames(
    res: import('node:http').IncomingMessage,
    count: number,
    timeoutMs = 5000
  ): Promise<string[]> {
    return new Promise((resolve, reject) => {
      let buffer = ''
      const frames: string[] = []
      const timer = setTimeout(
        () => reject(new Error(`timed out waiting for ${count} SSE frame(s), got ${frames.length}`)),
        timeoutMs
      )
      res.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        let idx: number
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          frames.push(buffer.slice(0, idx))
          buffer = buffer.slice(idx + 2)
          if (frames.length >= count) {
            clearTimeout(timer)
            resolve(frames)
            return
          }
        }
      })
      res.on('error', reject)
    })
  }

  it('keeps delivering frames well after the route handler itself has returned, with no warning/error from Fastify\'s reply lifecycle', async () => {
    const res = await openStream('/api/stream?channels=loans')
    expect(res.statusCode).toBe(200)

    // The initial "Connected" frame — this is where, pre-#666, the route
    // handler's own async function already resolves (StreamClient#start
    // returns right after writing it), well before the connection closes.
    const [connected] = await collectSseFrames(res, 1)
    expect(connected).toBeDefined()

    // Three more notifications, each only requested well after the handler
    // already returned. Every one arriving proves Fastify never tore down
    // or otherwise finalized this reply out from under the still-open
    // connection.
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 30))
      const framesPromise = collectSseFrames(res, 1)
      await pool.query(
        'SELECT pg_notify($1, $2)',
        [STREAM_CHANNELS.loans, JSON.stringify({ symbol: 'loan_disburse', ledger: 100 + i })]
      )
      const [frame] = await framesPromise
      expect(frame).toContain('notification')
    }

    expect(res.destroyed).toBe(false)
    expect(res.complete).toBe(false)

    // Fastify logs a warning (FST_ERR_REP_ALREADY_SENT) whenever something
    // tries to finalize a reply that's already sent/hijacked — none of that
    // belongs on a route that correctly opted out via hijack().
    const warnOrError = logLines.filter((l) => {
      try {
        return JSON.parse(l).level >= 40
      } catch {
        return false
      }
    })
    expect(warnOrError).toEqual([])

    res.destroy()
  })

  it('a rejected connection over the connection cap still gets a normal, non-hijacked JSON 503 response', async () => {
    const { streamLimits } = await import('../src/api/stream.js')
    const original = { ...streamLimits }
    streamLimits.maxConnections = 0
    try {
      const res = await openStream('/api/stream')
      expect(res.statusCode).toBe(503)
      const body: string = await new Promise((resolve) => {
        let data = ''
        res.on('data', (c) => (data += c))
        res.on('end', () => resolve(data))
      })
      expect(JSON.parse(body)).toMatchObject({ error: expect.any(String) })
    } finally {
      Object.assign(streamLimits, original)
    }
  })
})
