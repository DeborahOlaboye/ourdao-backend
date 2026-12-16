// Issue #578: delete_expired_failed_events() (src/db/schema.sql) reads its
// retention window from the `app.failed_events_retention_days` Postgres GUC,
// falling back to 30 days when it's unset. Nothing ever set that GUC, so the
// documented FAILED_EVENTS_RETENTION_DAYS env var had no effect. These tests
// run against a real Postgres to prove cleanupExpiredFailedEvents() (the
// function's only caller, src/indexer/poller.ts) now actually sets it from
// config.maintenance.failedEventsRetentionDays, so tuning the env var
// genuinely changes what gets pruned.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { config } from '../src/config.js'
import { query, queryOne } from '../src/db/index.js'
import { cleanupExpiredFailedEvents } from '../src/indexer/poller.js'
import { closeDb, resetDb } from './db.js'

async function seedResolvedFailedEvent(eventId: string, ageDays: number): Promise<void> {
  await query(
    `INSERT INTO failed_events (event_id, symbol, ledger, error, created_at, resolved_at)
     VALUES ($1, 'unknown_evt', 1, 'boom', now() - ($2 || ' days')::interval, now())`,
    [eventId, ageDays]
  )
}

async function countFailedEvents(eventId: string): Promise<number> {
  const row = await queryOne<{ count: string }>('SELECT count(*)::text AS count FROM failed_events WHERE event_id = $1', [
    eventId,
  ])
  return Number(row?.count ?? 0)
}

describe('cleanupExpiredFailedEvents honors FAILED_EVENTS_RETENTION_DAYS (issue #578)', () => {
  const maintenance = config.maintenance as { failedEventsRetentionDays: number }
  const originalRetentionDays = maintenance.failedEventsRetentionDays

  beforeEach(resetDb)
  afterEach(() => {
    maintenance.failedEventsRetentionDays = originalRetentionDays
  })
  afterAll(closeDb)

  it('prunes a resolved row older than the configured retention window', async () => {
    maintenance.failedEventsRetentionDays = 5
    await seedResolvedFailedEvent('short-retention', 10)

    await cleanupExpiredFailedEvents()

    expect(await countFailedEvents('short-retention')).toBe(0)
  })

  it('keeps a resolved row younger than the configured retention window, even though it would be pruned by the 30-day default', async () => {
    maintenance.failedEventsRetentionDays = 60
    await seedResolvedFailedEvent('long-retention', 45)

    await cleanupExpiredFailedEvents()

    expect(await countFailedEvents('long-retention')).toBe(1)
  })

  it('never prunes an unresolved row, regardless of age or configured retention', async () => {
    maintenance.failedEventsRetentionDays = 1
    await query(
      `INSERT INTO failed_events (event_id, symbol, ledger, error, created_at)
       VALUES ('unresolved', 'unknown_evt', 1, 'boom', now() - interval '100 days')`
    )

    await cleanupExpiredFailedEvents()

    expect(await countFailedEvents('unresolved')).toBe(1)
  })
})
