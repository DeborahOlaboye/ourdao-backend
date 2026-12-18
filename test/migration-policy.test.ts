import { readFile, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { pool } from '../src/db/index.js'
import { breakingReasons, checkMigration, parseCompat, parseNoTransaction } from '../src/db/migration-policy.js'
import { closeDb } from './db.js'

afterAll(closeDb)

const dir = join(dirname(fileURLToPath(import.meta.url)), '../src/db/migrations')

async function migrations(): Promise<Array<{ name: string; sql: string }>> {
  const names = (await readdir(dir)).filter((f) => /^\d+_.*\.sql$/.test(f)).sort()
  return Promise.all(names.map(async (name) => ({ name, sql: await readFile(join(dir, name), 'utf8') })))
}

describe('migration reversibility policy (issue #197)', () => {
  it('every migration declares its compatibility and conforms to the policy', async () => {
    const violations = (await migrations()).flatMap(({ name, sql }) => checkMigration(name, sql))
    expect(violations).toEqual([])
  })

  it('the audited set of breaking migrations is exactly the documented one', async () => {
    const breaking = (await migrations())
      .filter(({ sql }) => parseCompat(sql)?.kind === 'breaking')
      .map(({ name }) => name.slice(0, 4))
    // Keep in sync with docs/DEPLOYMENT.md "Rolling back a bad deploy".
    expect(breaking).toEqual(['0001', '0012', '0017', '0022', '0024', '0026', '0027', '0031', '0033'])
  })

  it('rejects a missing annotation and an unannotated destructive change', () => {
    expect(checkMigration('0099_x.sql', 'ALTER TABLE t ADD COLUMN c INT;')).toHaveLength(1)
    expect(
      checkMigration('0099_x.sql', '-- compat: backward-compatible\nALTER TABLE t DROP COLUMN c;')
    ).toHaveLength(1)
    expect(
      checkMigration('0099_x.sql', '-- compat: backward-compatible\nALTER TABLE t ALTER COLUMN c TYPE BIGINT;')
    ).toHaveLength(1)
    expect(
      checkMigration('0099_x.sql', '-- compat: backward-compatible\nALTER TABLE t ADD CONSTRAINT k CHECK (c > 0);')
    ).toHaveLength(1)
  })

  it('rejects a CREATE UNIQUE INDEX annotated backward-compatible (issue #569)', () => {
    expect(
      checkMigration(
        '0099_x.sql',
        '-- compat: backward-compatible\nCREATE UNIQUE INDEX IF NOT EXISTS t_c_uniq ON t (c);'
      )
    ).toHaveLength(1)
    expect(
      checkMigration(
        '0099_x.sql',
        '-- compat: backward-compatible\nCREATE UNIQUE INDEX CONCURRENTLY t_c_uniq ON t (c);'
      )
    ).toHaveLength(1)
    expect(
      checkMigration('0099_x.sql', '-- compat: breaking (duplicates may exist)\nCREATE UNIQUE INDEX t_c_uniq ON t (c);')
    ).toEqual([])
  })

  it('accepts additive changes and an honestly annotated breaking one', () => {
    const additive = '-- compat: backward-compatible\nALTER TABLE t ADD COLUMN c INT NOT NULL DEFAULT 0;\nCREATE INDEX i ON t (c);'
    expect(checkMigration('0099_x.sql', additive)).toEqual([])
    expect(breakingReasons('-- ALTER TABLE t DROP COLUMN c;\nSELECT 1;')).toEqual([])
    expect(
      checkMigration('0099_x.sql', '-- compat: breaking (drops c)\nALTER TABLE t DROP COLUMN c;')
    ).toEqual([])
  })

  it('every migration file is recorded in schema_migrations with a unique version', async () => {
    const files = await migrations()
    const { rows } = await pool.query<{ version: number }>('SELECT version FROM schema_migrations')
    const recorded = new Set(rows.map((r) => r.version))
    for (const { name } of files) expect(recorded.has(Number.parseInt(name.slice(0, 4), 10)), name).toBe(true)
  })
})

describe('parseNoTransaction and CONCURRENTLY policy (issue #703)', () => {
  it('parseNoTransaction returns true only when -- no-transaction is present', () => {
    expect(parseNoTransaction('-- compat: backward-compatible\n-- no-transaction\nCREATE INDEX CONCURRENTLY i ON t (c);')).toBe(true)
    expect(parseNoTransaction('-- compat: backward-compatible\nCREATE INDEX i ON t (c);')).toBe(false)
    // marker anywhere in the file is accepted
    expect(parseNoTransaction('-- compat: backward-compatible\nSELECT 1;\n-- no-transaction\n')).toBe(true)
  })

  it('rejects a CONCURRENTLY statement in a transactional (non-opted-out) migration', () => {
    const sql = '-- compat: backward-compatible\nCREATE INDEX CONCURRENTLY i ON t (c);'
    const violations = checkMigration('0099_x.sql', sql)
    expect(violations).toHaveLength(1)
    expect(violations[0]).toMatch(/no-transaction/)
  })

  it('accepts a CONCURRENTLY statement when -- no-transaction is present', () => {
    const sql = '-- compat: backward-compatible\n-- no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS i ON t (c);'
    expect(checkMigration('0099_x.sql', sql)).toEqual([])
  })

  it('a normal migration (no CONCURRENTLY) is unaffected by the new check', () => {
    const sql = '-- compat: backward-compatible\nCREATE INDEX IF NOT EXISTS i ON t (c);'
    expect(checkMigration('0099_x.sql', sql)).toEqual([])
  })
})
