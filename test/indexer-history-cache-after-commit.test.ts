// Issue #577: incrementDailyLoanStats used to invalidate the
// /api/stats/history cache inline, inside the still-open fold transaction —
// before the row it was invalidating for had actually committed. A reader
// hitting the cache in that window could repopulate it with pre-update
// numbers and have that stale value served for the full cache TTL.
//
// This test drives a real loan_appr fold through fetchOnce (the same path
// poller.ts's production fold runs) and asserts that by the time
// createHistoryCache().invalidate() is called, the daily_loan_stats row it
// is invalidating for is already visible to a *separate* connection — i.e.
// the write is durable, not just pending in an open transaction.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { queryOne } from '../src/db/index.js'
import { fetchOnce } from '../src/indexer/poller.js'
import { closeDb, resetDb } from './db.js'
import { decodedEvent } from './fixtures.js'
import type { DecodedEvent } from '../src/stellar/events.js'

vi.mock('../src/stellar/events.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/stellar/events.js')>()
  return { ...actual, decodeEvent: (raw: unknown) => raw as DecodedEvent }
})

const getEventsMock = vi.fn()
vi.mock('../src/stellar/rpc.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/stellar/rpc.js')>()
  return {
    ...actual,
    server: { getEvents: (...args: unknown[]) => getEventsMock(...(args as [unknown])) },
    getLatestLedger: vi.fn().mockResolvedValue(100_000),
    getLatestLedgerInfo: vi.fn().mockResolvedValue({ sequence: 100_000, hash: 'HASH_TIP' }),
    getLedgerHash: vi.fn().mockResolvedValue('HASH_FOR_LEDGER'),
  }
})

const invalidateMock = vi.fn(async () => {
  // Called from poller.ts, after the fold's own transaction has committed
  // (or it shouldn't have been called at all) — a fresh connection from the
  // pool must already see the row the fold just wrote.
  const row = await queryOne<{ loans_originated: number }>(
    'SELECT loans_originated FROM daily_loan_stats WHERE loans_originated > 0'
  )
  visibleAtInvalidateTime = row?.loans_originated ?? null
})
let visibleAtInvalidateTime: number | null = null

vi.mock('../src/api/history-cache.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api/history-cache.js')>()
  return { ...actual, createHistoryCache: () => ({ ...actual.createHistoryCache(), invalidate: invalidateMock }) }
})

describe('indexer: history cache invalidation happens after commit (issue #577)', () => {
  beforeEach(async () => {
    await resetDb()
    getEventsMock.mockReset()
    invalidateMock.mockClear()
    visibleAtInvalidateTime = null
  })
  afterAll(closeDb)

  it('invalidates the history cache only once the fold transaction has committed', async () => {
    const page = [
      decodedEvent('joined', { member: 'GB', fee: '10' }),
      decodedEvent('loan_req', { id: 1, borrower: 'GB', amount: '1000', total_repayment: '1100' }),
      decodedEvent('loan_appr', { id: 1, borrower: 'GB', amount: '1000' }),
    ]
    getEventsMock.mockResolvedValue({ events: page, cursor: 'tok-after', latestLedger: 100_000 })

    await fetchOnce('CTESTCONTRACT')

    expect(invalidateMock).toHaveBeenCalledTimes(1)
    // The whole point of the fix: a separate connection could already see
    // the committed daily_loan_stats row at the moment invalidate() ran.
    expect(visibleAtInvalidateTime).toBe(1)

    const row = await queryOne<{ loans_originated: number; principal_lent: string }>(
      'SELECT loans_originated, principal_lent FROM daily_loan_stats WHERE loans_originated > 0'
    )
    expect(row).toMatchObject({ loans_originated: 1, principal_lent: '1000' })
  })

  it('does not invalidate the history cache for events that never touch daily_loan_stats', async () => {
    const page = [decodedEvent('joined', { member: 'GC', fee: '10' })]
    getEventsMock.mockResolvedValue({ events: page, cursor: 'tok-after-2', latestLedger: 100_000 })

    await fetchOnce('CTESTCONTRACT')

    expect(invalidateMock).not.toHaveBeenCalled()
  })
})
