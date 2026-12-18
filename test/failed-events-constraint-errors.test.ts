// Issue #710: failed_events idempotent constraint blocks must stay narrow.
// These real-Postgres checks verify duplicate data propagates instead of being
// swallowed, while source assertions ensure the rerun guidance is not removed.
import { readFileSync } from 'node:fs'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { pool } from '../src/db/index.js'
import { closeDb, resetDb } from './db.js'

describe('failed_events constraint error handling (issue #710)', () => {
  beforeEach(resetDb)
  afterAll(closeDb)

  it('documents the narrow duplicate_object/duplicate_table exception pattern above both constraint blocks', () => {
    const schema = readFileSync('src/db/schema.sql', 'utf8')
    expect(schema).toContain(
      'Idempotent constraint add: swallow only duplicate_table/duplicate_object'
    )
    expect(schema).toContain(
      'Idempotent constraint add: duplicate_object means this constraint already'
    )
  })

  it('documents the narrow exception pattern in CONTRIBUTING.md', () => {
    const contributing = readFileSync('CONTRIBUTING.md', 'utf8')
    expect(contributing).toContain(
      'catch only'
    )
    expect(contributing).toContain(
      '`duplicate_table OR duplicate_object`'
    )
  })

  it('raises unique_violation instead of swallowing genuine duplicate event_id data', async () => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        'ALTER TABLE failed_events DROP CONSTRAINT IF EXISTS failed_events_event_id_unique'
      )
      await client.query(`
        INSERT INTO failed_events (event_id, symbol, ledger, error)
        VALUES
          ('duplicate-event', 'unknown_evt', 1, 'first'),
          ('duplicate-event', 'unknown_evt', 2, 'second')
      `)

      await expect(
        client.query(`
          DO $$ BEGIN
            ALTER TABLE failed_events
              ADD CONSTRAINT failed_events_event_id_unique UNIQUE (event_id);
          EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL;
          END $$;
        `)
      ).rejects.toMatchObject({ code: '23505' })
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })
})
