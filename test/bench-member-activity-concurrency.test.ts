import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { query } from '../src/db/index.js'
import { MEMBER_ACTIVITY_BENCH_ADDRESS, SEED_SCALE, seedDatabase } from '../scripts/bench-api-latency.js'
import { runConcurrentBenchmark } from '../scripts/bench-member-activity-concurrency.js'
import { closeDb, resetDb } from './db.js'

// Issue #555: docs/member-activity-query-plan.md measured
// GET /api/members/:address/activity's query plan at a single-connection,
// warm-cache scale — never under the kind of concurrent request load
// docs/API-LATENCY-BASELINE.md applies to the other hot endpoints, and that
// benchmark itself only ever issues one request at a time. This exercises
// the new concurrent-load runner directly: that it actually bounds
// concurrency (rather than firing every request at once), and that its
// percentile math is correct — independent of real network/DB timing, which
// would make a benchmark's own numbers an unreliable thing to assert on.
describe('runConcurrentBenchmark (issue #555)', () => {
  it('never exceeds the configured concurrency limit', async () => {
    let inFlight = 0
    let maxInFlight = 0

    await runConcurrentBenchmark(
      'test',
      async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 5))
        inFlight--
      },
      4,
      40
    )

    expect(maxInFlight).toBeLessThanOrEqual(4)
    // The whole point of bounding concurrency: if every request fired at
    // once regardless of the limit, maxInFlight would hit 40, not 4.
    expect(maxInFlight).toBe(4)
  })

  it('runs concurrently, not sequentially — wall time reflects overlap', async () => {
    const perRequestMs = 30
    const total = 20
    const concurrency = 10

    const result = await runConcurrentBenchmark(
      'test',
      async () => {
        await new Promise((resolve) => setTimeout(resolve, perRequestMs))
      },
      concurrency,
      total
    )

    // Sequential would take total * perRequestMs = 600ms. With concurrency
    // 10, two waves of 10 should take roughly 2 * perRequestMs, with
    // generous headroom for scheduling overhead.
    expect(result.totalMs).toBeLessThan((total / concurrency) * perRequestMs * 4)
    expect(result.requests).toBe(total)
  })

  it('computes p50/p95 correctly from known latencies', async () => {
    // 100 requests with deterministic, increasing latencies (0ms, 1ms, ...,
    // 99ms) via a shared queue — concurrency doesn't affect which values are
    // recorded, only the order they settle in, and sorting before computing
    // percentiles makes the result independent of that order.
    const plannedDelaysMs = Array.from({ length: 100 }, (_, i) => i)
    let next = 0

    const result = await runConcurrentBenchmark(
      'test',
      async () => {
        const delay = plannedDelaysMs[next++]!
        await new Promise((resolve) => setTimeout(resolve, delay))
      },
      5,
      100
    )

    // p50 index = floor(100 * 0.5) = 50th smallest (0-indexed) ≈ 50ms;
    // p95 index = floor(100 * 0.95) = 95th smallest ≈ 95ms. Real setTimeout
    // jitter means these are approximate, not exact.
    expect(result.p50).toBeGreaterThanOrEqual(45)
    expect(result.p50).toBeLessThanOrEqual(56)
    expect(result.p95).toBeGreaterThanOrEqual(90)
    expect(result.p95).toBeLessThanOrEqual(101)
    expect(result.min).toBeLessThan(result.p50)
    expect(result.max).toBeGreaterThan(result.p95)
  })

  it('reports throughput consistent with total requests and wall time', async () => {
    const result = await runConcurrentBenchmark(
      'test',
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 2))
      },
      8,
      50
    )

    expect(result.throughputPerSec).toBeCloseTo((result.requests / result.totalMs) * 1000, 5)
  })
})

describe('bench:member-activity seed data (issue #555)', () => {
  beforeEach(resetDb)
  afterAll(closeDb)

  it('seeds enough activity for MEMBER_ACTIVITY_BENCH_ADDRESS to benchmark both the unfiltered feed and a ?symbol= filter', async () => {
    await seedDatabase()

    const unfiltered = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM events WHERE data @> to_jsonb($1::text)`,
      [MEMBER_ACTIVITY_BENCH_ADDRESS]
    )
    expect(Number(unfiltered[0]?.n)).toBe(SEED_SCALE.activityEventsPerAddress)

    const filtered = await query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM events WHERE symbol = 'loan_vote' AND data @> to_jsonb($1::text)`,
      [MEMBER_ACTIVITY_BENCH_ADDRESS]
    )
    expect(Number(filtered[0]?.n)).toBeGreaterThan(0)
  })
})
