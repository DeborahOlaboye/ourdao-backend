#!/usr/bin/env tsx
/**
 * Concurrent-load latency benchmark for GET /api/members/:address/activity
 * (issue #555).
 *
 * docs/member-activity-query-plan.md measured this route's query plan at a
 * single-connection, warm-cache scale — useful for plan *shape*, but not for
 * how the route behaves under the kind of concurrent request load
 * docs/API-LATENCY-BASELINE.md's benchmark applies to the other hot
 * endpoints. That benchmark (scripts/bench-api-latency.ts) also runs its
 * requests one at a time, warmup included — sufficient for per-request cost,
 * but it never exercises multiple in-flight requests against this route at
 * once, which is what a member's dashboard loading alongside other traffic
 * actually looks like. This script fires a fixed number of requests with a
 * bounded number in flight concurrently, for the unfiltered feed and the
 * `?symbol=` filtered one, and reports the same p50/p95 figures.
 */

import { performance } from 'perf_hooks'

// Issue #555: this benchmark fires TOTAL_REQUESTS in quick succession, well
// above the default RATE_LIMIT_MAX (100/minute) the real API applies to every
// route. Bumped here, before anything that transitively imports src/config.ts
// (which reads process.env once, at import time) gets a chance to load — a
// static top-level import would run first regardless of where this line sits
// in the file, so every module touching config below is dynamically
// imported instead, inside main(), after this is set.
process.env.RATE_LIMIT_MAX ??= String(100_000)

const CONCURRENCY = 20
const TOTAL_REQUESTS = 200
const WARMUP_REQUESTS = 20

export interface ConcurrentBenchmarkResult {
  endpoint: string
  concurrency: number
  requests: number
  totalMs: number
  throughputPerSec: number
  p50: number
  p95: number
  min: number
  max: number
  mean: number
}

/**
 * Runs `total` calls to `makeRequest`, holding at most `concurrency` of them
 * in flight at once (a fixed-size worker pool, not a single
 * `Promise.all(array.map(...))` burst — the latter would let every request
 * start at once regardless of `concurrency`). Each worker pulls the next
 * request as soon as its previous one settles, so the in-flight count stays
 * at `concurrency` until requests run out.
 */
export async function runConcurrentBenchmark(
  endpoint: string,
  makeRequest: () => Promise<unknown>,
  concurrency: number,
  total: number
): Promise<ConcurrentBenchmarkResult> {
  const latencies: number[] = []
  let dispatched = 0

  async function worker(): Promise<void> {
    for (;;) {
      const i = dispatched++
      if (i >= total) return
      const start = performance.now()
      await makeRequest()
      latencies.push(performance.now() - start)
    }
  }

  const start = performance.now()
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  const totalMs = performance.now() - start

  latencies.sort((a, b) => a - b)
  const p50Index = Math.floor(latencies.length * 0.5)
  const p95Index = Math.floor(latencies.length * 0.95)

  return {
    endpoint,
    concurrency,
    requests: latencies.length,
    totalMs,
    throughputPerSec: (latencies.length / totalMs) * 1000,
    p50: latencies[p50Index]!,
    p95: latencies[p95Index]!,
    min: latencies[0]!,
    max: latencies[latencies.length - 1]!,
    mean: latencies.reduce((a, b) => a + b, 0) / latencies.length,
  }
}

function printResults(results: ConcurrentBenchmarkResult[]) {
  console.log('\n' + '='.repeat(100))
  console.log(`Concurrent API Latency Benchmark Results (concurrency=${CONCURRENCY})`)
  console.log('='.repeat(100))
  console.log()

  console.log(
    '| Endpoint | Reqs/s | p50 (ms) | p95 (ms) | Min (ms) | Max (ms) | Mean (ms) |'
  )
  console.log(
    '|----------|--------|----------|----------|----------|----------|-----------|'
  )

  for (const r of results) {
    console.log(
      `| ${r.endpoint.padEnd(55)} | ${r.throughputPerSec.toFixed(1).padStart(6)} | ${r.p50.toFixed(2).padStart(8)} | ${r.p95.toFixed(2).padStart(8)} | ${r.min.toFixed(2).padStart(8)} | ${r.max.toFixed(2).padStart(8)} | ${r.mean.toFixed(2).padStart(9)} |`
    )
  }
  console.log()
}

async function main() {
  console.log('[bench] GET /api/members/:address/activity concurrent-load benchmark')
  console.log('[bench] Issue #555\n')

  const { buildServer } = await import('../src/api/server.js')
  const { pool } = await import('../src/db/index.js')
  const { migrate } = await import('../src/db/migrate.js')
  const { seedDatabase, MEMBER_ACTIVITY_BENCH_ADDRESS } = await import('./bench-api-latency.js')

  await migrate()
  await seedDatabase()

  const app = await buildServer({ logger: { level: 'silent' } })
  await app.listen({ port: 0, host: '127.0.0.1' })

  const results: ConcurrentBenchmarkResult[] = []

  try {
    async function warmup(url: string): Promise<void> {
      for (let i = 0; i < WARMUP_REQUESTS; i++) {
        await app.inject({ method: 'GET', url })
      }
    }

    const unfilteredUrl = `/api/members/${MEMBER_ACTIVITY_BENCH_ADDRESS}/activity`
    console.log(`[bench] Warming up ${unfilteredUrl}...`)
    await warmup(unfilteredUrl)
    console.log(`[bench] Benchmarking ${unfilteredUrl} (${TOTAL_REQUESTS} requests, concurrency ${CONCURRENCY})...`)
    results.push(
      await runConcurrentBenchmark(
        `GET /api/members/:address/activity`,
        async () => {
          const response = await app.inject({ method: 'GET', url: unfilteredUrl })
          if (response.statusCode !== 200) throw new Error(`Activity returned ${response.statusCode}`)
          return response.json()
        },
        CONCURRENCY,
        TOTAL_REQUESTS
      )
    )

    const filteredUrl = `/api/members/${MEMBER_ACTIVITY_BENCH_ADDRESS}/activity?symbol=loan_vote`
    console.log(`[bench] Warming up ${filteredUrl}...`)
    await warmup(filteredUrl)
    console.log(`[bench] Benchmarking ${filteredUrl} (${TOTAL_REQUESTS} requests, concurrency ${CONCURRENCY})...`)
    results.push(
      await runConcurrentBenchmark(
        `GET /api/members/:address/activity?symbol=loan_vote`,
        async () => {
          const response = await app.inject({ method: 'GET', url: filteredUrl })
          if (response.statusCode !== 200) throw new Error(`Activity returned ${response.statusCode}`)
          return response.json()
        },
        CONCURRENCY,
        TOTAL_REQUESTS
      )
    )

    printResults(results)
  } finally {
    await app.close()
    await pool.end()
  }
}

if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[bench] fatal:', err)
    process.exit(1)
  })
}
