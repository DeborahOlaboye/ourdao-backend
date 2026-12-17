import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { query } from '../src/db/index.js'
import { MEMBER_ACTIVITY_BENCH_ADDRESS, SEED_SCALE, seedDatabase } from '../scripts/bench-api-latency.js'
import { closeDb, resetDb } from './db.js'

async function count(table: string): Promise<number> {
  const rows = await query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM ${table}`)
  return Number(rows[0]?.n ?? 0)
}

// Issue #471: the benchmark's seeding step was a TODO, so `npm run bench:api`
// measured whatever happened to be in the database.
describe('bench:api seeding (issue #471)', () => {
  beforeEach(resetDb)
  afterAll(closeDb)

  it('seeds an empty database to the documented scale', async () => {
    await seedDatabase()

    expect(await count('members')).toBeGreaterThanOrEqual(100)
    expect(await count('loan_proposals')).toBeGreaterThanOrEqual(50)
    expect(await count('loans')).toBeGreaterThanOrEqual(30)
    expect(await count('treasury_proposals')).toBe(SEED_SCALE.treasuryProposals)
    expect(await count('interest_distributions')).toBe(SEED_SCALE.interestDistributions)
    expect(await count('events')).toBe((SEED_SCALE.members + 1) * SEED_SCALE.activityEventsPerAddress)
  })

  it('seeds events for MEMBER_ACTIVITY_BENCH_ADDRESS covering both the unfiltered and symbol-filtered activity shapes', async () => {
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

  it('is idempotent: a second run tops up nothing', async () => {
    await seedDatabase()
    const before = await count('members')
    await seedDatabase()

    expect(await count('members')).toBe(before)
    expect(await count('loans')).toBe(SEED_SCALE.loans)
  })

  it('events seeding is also idempotent', async () => {
    await seedDatabase()
    const before = await count('events')
    await seedDatabase()

    expect(await count('events')).toBe(before)
  })
})
