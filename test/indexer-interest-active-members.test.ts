import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PoolClient } from 'pg'
import { pool, query } from '../src/db/index.js'
import { applyEvent } from '../src/indexer/handlers.js'
import { closeDb, resetDb } from './db.js'
import { decodedEvent } from './fixtures.js'

// Issue #714: interest_distributions.active_members is NOT NULL — the
// contract publishes `active` on every `interest` event (EVENT_FIELDS), so
// the handler must never write NULL into the column.
describe('indexer: interest active_members (issue #714)', () => {
  let client: PoolClient
  beforeEach(async () => {
    await resetDb()
    client = await pool.connect()
  })
  afterEach(() => {
    try { client.release() } catch { /* already released */ }
  })
  afterAll(closeDb)

  it('writes the decoded active count and never NULL when the event carried `active`', async () => {
    await applyEvent(client, decodedEvent('interest', { interest: '300', active: 3 }))
    await applyEvent(client, decodedEvent('interest', { interest: '450', active: '5' }))

    const rows = await query<{ active_members: number | null }>(
      'SELECT active_members FROM interest_distributions ORDER BY ledger'
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]!.active_members).toBe(3)
    expect(rows[1]!.active_members).toBe(5)
    expect(rows.every((r) => r.active_members !== null)).toBe(true)
  })

  it('rejects an interest event with no `active` field instead of writing NULL', async () => {
    await expect(
      applyEvent(client, decodedEvent('interest', { interest: '300' }))
    ).rejects.toThrow(/field "active"/)
    expect(await query('SELECT * FROM interest_distributions')).toEqual([])
  })
})
