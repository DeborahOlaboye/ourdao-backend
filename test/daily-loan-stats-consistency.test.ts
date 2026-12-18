import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PoolClient } from 'pg'
import { pool, query } from '../src/db/index.js'
import { applyEvent } from '../src/indexer/handlers.js'
import { reindexFromEventLog } from '../src/indexer/reindex.js'
import { closeDb, resetDb } from './db.js'
import { decodedEvent } from './fixtures.js'
import type { DecodedEvent } from '../src/stellar/events.js'

// Issue #713: daily_loan_stats is a derived rollup with no consistency check
// against the authoritative loans table. This test seeds a realistic
// multi-day loan lifecycle through the real handlers against a real
// Postgres instance and asserts the rollup never drifts — both after the
// incremental fold and after a reindex rebuild from the raw event log.
describe('daily_loan_stats consistency with the loans table (issue #713)', () => {
  let client: PoolClient
  beforeEach(async () => {
    await resetDb()
    client = await pool.connect()
  })
  afterEach(() => {
    try { client.release() } catch { /* already released */ }
  })
  afterAll(closeDb)

  /** Simulate one ingested event: raw log row + derived fold, the way
   *  poller.ingestPage does. */
  async function ingest(client: PoolClient, ev: DecodedEvent): Promise<void> {
    await client.query(
      `INSERT INTO events (id, ledger, closed_at, contract_id, symbol, topics, data, tx_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
      [ev.id, ev.ledger, ev.closedAt, ev.contractId, ev.symbol,
       JSON.stringify(ev.topics), JSON.stringify(ev.data), ev.txHash]
    )
    await applyEvent(client, ev)
  }

  async function assertRollupMatchesLoans(): Promise<void> {
    const rollup = await query<{ originated: string; defaults: string }>(
      'SELECT coalesce(sum(loans_originated), 0)::text AS originated, coalesce(sum(defaults_count), 0)::text AS defaults FROM daily_loan_stats'
    )
    const loans = await query<{ total: string; defaulted: string }>(
      "SELECT count(*)::text AS total, count(*) FILTER (WHERE status = 'defaulted')::text AS defaulted FROM loans"
    )
    expect(rollup[0]!.originated).toBe(loans[0]!.total)
    expect(rollup[0]!.defaults).toBe(loans[0]!.defaulted)
  }

  function at(day: string, ev: DecodedEvent): DecodedEvent {
    return { ...ev, closedAt: `${day}T12:00:00Z` }
  }

  it('sum(daily_loan_stats) matches the loans table across a multi-day lifecycle, before and after reindex', async () => {
    const events = [
      // Day 1: loan 1 originated.
      at('2026-01-01', decodedEvent('joined', { member: 'GB', fee: '10' })),
      at('2026-01-01', decodedEvent('loan_req', { id: 1, borrower: 'GB', amount: '1000', total_repayment: '1100' })),
      at('2026-01-01', decodedEvent('loan_appr', { id: 1, borrower: 'GB', amount: '1000' })),
      // Day 2: loan 2 originated; loan 1 partially repaid (cross-day originations vs defaults).
      at('2026-01-02', decodedEvent('joined', { member: 'GC', fee: '10' })),
      at('2026-01-02', decodedEvent('loan_req', { id: 2, borrower: 'GC', amount: '500', total_repayment: '550' })),
      at('2026-01-02', decodedEvent('loan_appr', { id: 2, borrower: 'GC', amount: '500' })),
      at('2026-01-02', decodedEvent('loan_rpy', { loan_id: 1, borrower: 'GB', outstanding: '600' })),
      // Day 3: loan 1 fully repaid; loan 2 defaults (a default on a loan originated on day 2).
      at('2026-01-03', decodedEvent('loan_rpy', { loan_id: 1, borrower: 'GB', outstanding: '0' })),
      at('2026-01-03', decodedEvent('loan_dflt', { loan_id: 2, borrower: 'GC', penalty: '50' })),
      // Day 4: loan 3 originated and defaults the same day.
      at('2026-01-04', decodedEvent('loan_req', { id: 3, borrower: 'GB', amount: '200', total_repayment: '220' })),
      at('2026-01-04', decodedEvent('loan_appr', { id: 3, borrower: 'GB', amount: '200' })),
      at('2026-01-04', decodedEvent('loan_dflt', { loan_id: 3, borrower: 'GB', penalty: '20' })),
    ]
    for (const ev of events) await ingest(client, ev)

    // 3 loans originated across 3 different days, 2 of them defaulted.
    await assertRollupMatchesLoans()
    const days = await query<{ day: string; loans_originated: number; defaults_count: number }>(
      'SELECT day::text, loans_originated, defaults_count FROM daily_loan_stats ORDER BY day'
    )
    expect(days).toHaveLength(4)
    expect(days[0]).toMatchObject({ loans_originated: 1, defaults_count: 0 })
    expect(days[1]).toMatchObject({ loans_originated: 1, defaults_count: 0 })
    expect(days[2]).toMatchObject({ loans_originated: 0, defaults_count: 1 })
    expect(days[3]).toMatchObject({ loans_originated: 1, defaults_count: 1 })

    // The incremental fold and a rebuild from the raw event log must agree.
    client.release()
    await reindexFromEventLog()
    client = await pool.connect()

    await assertRollupMatchesLoans()
    const rebuilt = await query<{ day: string; loans_originated: number; defaults_count: number }>(
      'SELECT day::text, loans_originated, defaults_count FROM daily_loan_stats ORDER BY day'
    )
    expect(rebuilt).toEqual(days)
  })
})
