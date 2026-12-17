// Issue #550: src/api/stream.ts's SharedListener re-seeds `knownLedger.value`
// from `indexer_cursor.last_ledger` on every reconnect (issue #370's
// auto-reconnect, on top of issue #152's shared LISTEN connection), guarded
// by an inline "Guard against moving the frontier backwards" comment in
// connect(). That guard had no dedicated test proving a reconnect racing an
// already-advanced in-memory frontier can't regress it. Separately,
// docs/REALTIME-NOTIFICATIONS.md's "Delivery Guarantees" section documents
// NOTIFY as fire-and-forget: a notification sent while nobody is LISTENing
// (such as during the gap mid-reconnect) is expected to be lost, not queued
// or redelivered. Both are exercised here against a real Postgres, driving
// the actual reconnect path via pg_terminate_backend (matching the pattern
// already used by the issue #370 tests in test/api-stream-db-disconnect.test.ts)
// rather than re-implementing SharedListener's private connect() logic.
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { buildServer } from '../src/api/server.js'
import { closeDb, resetDb } from './db.js'
import { pool } from '../src/db/index.js'
import {
  knownLedger,
  resetConnectedStreamsForTests,
  sharedListenerReconnect,
  shutdownSharedListener,
  streamLimits,
  STREAM_CHANNELS,
} from '../src/api/stream.js'

describe('API: shared listener reconnect regressions (issue #550)', () => {
  let app: FastifyInstance
  const originalLimits = { ...streamLimits }
  const originalReconnect = { ...sharedListenerReconnect }

  async function listenerPids(): Promise<number[]> {
    const res = await pool.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity WHERE application_name LIKE '%-listener' AND pid <> pg_backend_pid()`
    )
    return res.rows.map((r) => r.pid)
  }

  async function waitFor<T>(fn: () => Promise<T | undefined>, ms = 5_000): Promise<T> {
    const deadline = Date.now() + ms
    for (;;) {
      const v = await fn()
      if (v) return v
      if (Date.now() > deadline) throw new Error('waitFor timed out')
      await new Promise((r) => setTimeout(r, 25))
    }
  }

  async function startListener(before: number[]): Promise<number[]> {
    void app.inject({ method: 'GET', url: '/api/stream' })
    return waitFor(async () => {
      const added = (await listenerPids()).filter((p) => !before.includes(p))
      return added.length > 0 ? added : undefined
    })
  }

  async function notify(ledger: number): Promise<void> {
    await pool.query('SELECT pg_notify($1, $2)', [
      STREAM_CHANNELS.members,
      JSON.stringify({ type: 'members_changed', ledger }),
    ])
  }

  beforeEach(async () => {
    // The listener is a process-wide singleton; earlier test files may have
    // left one running, so start each test from a stopped one.
    await shutdownSharedListener()
    await resetDb()
    resetConnectedStreamsForTests()
    Object.assign(streamLimits, originalLimits)
    sharedListenerReconnect.initialMs = 50
    sharedListenerReconnect.maxMs = 200
    knownLedger.value = null
    app = await buildServer()
    await app.ready()
  })

  afterEach(async () => {
    await shutdownSharedListener()
    await app.close()
    resetConnectedStreamsForTests()
    Object.assign(streamLimits, originalLimits)
    Object.assign(sharedListenerReconnect, originalReconnect)
    await closeDb()
  })

  it("a reconnect's indexer_cursor re-seed never moves knownLedger.value backwards", async () => {
    const before = await listenerPids()
    const own = await startListener(before)

    // Advance the in-memory frontier past anything indexer_cursor records.
    await waitFor(async () => {
      await notify(5000)
      return knownLedger.value === 5000 ? true : undefined
    })

    // indexer_cursor lags behind — on a real system this is the ordinary
    // case (the cursor row is written after the fold, not before), so a
    // reconnect's SELECT MAX(last_ledger) must not be allowed to regress
    // the frontier back down to it.
    await pool.query(
      `INSERT INTO indexer_cursor (contract_id, last_ledger) VALUES ('CSTREAM550TEST', 100)
       ON CONFLICT (contract_id) DO UPDATE SET last_ledger = EXCLUDED.last_ledger`
    )

    // Force a real reconnect (same technique as the issue #370 tests):
    // kill the LISTEN connection server-side and let SharedListener's own
    // error handler + scheduleReconnect() bring up a fresh one, re-running
    // connect()'s indexer_cursor seed.
    await pool.query('SELECT pg_terminate_backend(pid) FROM unnest($1::int[]) AS pid', [own])
    await waitFor(async () => {
      const now = await listenerPids()
      return now.some((p) => !before.includes(p) && !own.includes(p)) ? true : undefined
    })

    // Give connect()'s indexer_cursor SELECT a moment to run (it happens
    // before the LISTENs, so the reconnected pid appearing doesn't itself
    // prove the seed step has completed) — confirmed indirectly below by
    // observing the frontier never dips to 100 at any point, then settling.
    await new Promise((r) => setTimeout(r, 200))
    expect(knownLedger.value).toBe(5000)

    // And the reconnected listener is fully live: a fresh, higher NOTIFY
    // still advances the frontier normally.
    await waitFor(async () => {
      await notify(5001)
      return knownLedger.value === 5001 ? true : undefined
    })
  })

  it(
    'a NOTIFY sent while no listener is connected is lost, not queued or redelivered (fire-and-forget per docs/REALTIME-NOTIFICATIONS.md)',
    async () => {
      const before = await listenerPids()
      const own = await startListener(before)

      await waitFor(async () => {
        await notify(1000)
        return knownLedger.value === 1000 ? true : undefined
      })

      // Widen the reconnect gap so there's room to act inside it.
      sharedListenerReconnect.initialMs = 2_000
      sharedListenerReconnect.maxMs = 2_000

      await pool.query('SELECT pg_terminate_backend(pid) FROM unnest($1::int[]) AS pid', [own])

      // Wait for the dead connection's own error handler to run (it sets
      // this.client = null and only then schedules the reconnect timer) —
      // i.e. confirm the old listener pid is actually gone — without yet
      // waiting for a new one, so the NOTIFY below lands in the real gap.
      await waitFor(async () => {
        const now = await listenerPids()
        return now.some((p) => own.includes(p)) ? undefined : true
      })

      // Nobody is LISTENing right now: Postgres drops this NOTIFY on the
      // floor. This is the fire-and-forget behavior
      // docs/REALTIME-NOTIFICATIONS.md documents as expected and acceptable,
      // not a bug to fix here.
      await notify(1001)
      await new Promise((r) => setTimeout(r, 300))
      expect(knownLedger.value).toBe(1000)

      // Once reconnected (scheduleReconnect's timer fires at up to maxMs,
      // well after the above — issue #552 added full jitter to that delay,
      // so it's no longer exactly initialMs), normal delivery resumes — the
      // gap doesn't leave the listener permanently broken. A new pid
      // existing doesn't itself prove its LISTEN is registered yet
      // (connect() seeds the cursor first), so this retries notify(1002)
      // rather than sending it once right after the pid appears — and both
      // waits are generous because issue #554 made shutdown() in afterEach
      // actually wait out any in-flight reconnect from a previous test
      // instead of racing past it, which is more correct but can add real
      // latency under load.
      await waitFor(async () => {
        const now = await listenerPids()
        return now.some((p) => !before.includes(p) && !own.includes(p)) ? true : undefined
      }, 10_000)
      await waitFor(async () => {
        await notify(1002)
        return knownLedger.value === 1002 ? true : undefined
      }, 10_000)
    },
    // Needs more than the default testTimeout (10s, vitest.config.ts): the
    // two waitFor()s above are 10s each - see their own comment for why
    // they're that wide (issues #552/#554 changed SharedListener's timing).
    25_000
  )
})
