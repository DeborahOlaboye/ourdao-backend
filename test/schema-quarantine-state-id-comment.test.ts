/**
 * quarantine_state's vestigial `id` column documentation (issue #704).
 *
 * quarantine_state has the exact leftover shape indexer_cursor already
 * documents for its own `id`: a pre-multi-contract singleton design keyed the
 * table on a single `id = 1` row, and the later migration re-keyed it on
 * contract_id, leaving `id` behind as a nullable DEFAULT 1 column. Unlike
 * indexer_cursor, quarantine_state carried no comment saying so, so a reader
 * of the schema couldn't tell whether `id` was meaningful, safe to drop, or a
 * trap without digging through migration history by hand.
 *
 * These tests pin the comment (and the column shape it describes) so the
 * documentation can't silently drift or disappear again.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { pool } from '../src/db/index.js'
import { migrate } from '../src/db/migrate.js'
import { resetDb, closeDb } from './db.js'

const root = fileURLToPath(new URL('..', import.meta.url))

/** Extract the CREATE TABLE quarantine_state statement plus every SQL comment
 *  line immediately above it from schema.sql. */
function quarantineStateBlock(schema: string): string {
  const lines = schema.split('\n')
  const createIdx = lines.findIndex((l) => l.startsWith('CREATE TABLE IF NOT EXISTS quarantine_state'))
  expect(createIdx, 'quarantine_state CREATE TABLE not found in schema.sql').toBeGreaterThanOrEqual(0)

  // Walk back over the contiguous `--` comment lines that document the table.
  let first = createIdx
  for (let i = createIdx - 1; i >= 0 && lines[i]!.trim().startsWith('--'); i--) {
    first = i
  }

  const endIdx = lines.findIndex((l, i) => i >= createIdx && l.trimEnd().endsWith(');'))
  return lines.slice(first, endIdx + 1).join('\n')
}

describe('quarantine_state vestigial id documentation (issue #704)', () => {
  const schema = readFileSync(`${root}/src/db/schema.sql`, 'utf8')

  it('documents the id column as vestigial from the pre-#384 singleton design', () => {
    const block = quarantineStateBlock(schema)

    expect(block).toMatch(/id\s+SMALLINT DEFAULT 1/)
    expect(block, 'the id column must be documented as vestigial').toMatch(/vestigial/)
    expect(block, 'the comment must state current code never reads or writes id').toMatch(
      /never read or written by current code/
    )
    expect(block, 'the comment must reference the pre-#384 singleton design').toMatch(/pre-#384/)
  })

  it('cross-references migration 0033_multi_contract_quarantine_state.sql the way indexer_cursor does', () => {
    const block = quarantineStateBlock(schema)

    expect(block).toContain('0033_multi_contract_quarantine_state.sql')
    // The same block already cross-references the originating migration too.
    expect(block).toContain('0023_quarantine_state.sql')
    // And the rationale mirrors indexer_cursor's own vestigial-id comment.
    expect(block).toMatch(/indexer_cursor/)
  })

  describe('against a migrated Postgres', () => {
    beforeAll(async () => {
      await resetDb()
      await migrate()
    })

    afterAll(closeDb)

    it('still materializes id as a nullable column defaulting to 1, keyed on contract_id', async () => {
      const { rows } = await pool.query<{ column_name: string; is_nullable: string; column_default: string | null }>(
        `SELECT column_name, is_nullable, column_default
         FROM information_schema.columns
         WHERE table_name = 'quarantine_state'`
      )

      const byName = new Map(rows.map((r) => [r.column_name, r]))
      const id = byName.get('id')
      expect(id, 'quarantine_state.id column must exist').toBeDefined()
      expect(id!.is_nullable).toBe('YES')
      expect(id!.column_default).toBe('1')
      expect(byName.get('contract_id')).toBeDefined()
    })
  })
})
