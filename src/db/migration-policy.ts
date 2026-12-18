// Migration reversibility policy (issue #197): migrations are forward-only,
// and every one must be backward-compatible with the PREVIOUS application
// release so an image rollback never meets a schema it cannot run against.
// A migration that cannot meet that rule must say so on its first line:
//
//   -- compat: backward-compatible
//   -- compat: breaking (<why the previous release cannot run against it>)
//
// Issue #703: a migration that must run outside a transaction (e.g. one that
// uses CREATE INDEX CONCURRENTLY) may add a second marker on the second line:
//
//   -- no-transaction
//
// migrate.ts skips the BEGIN/COMMIT wrapper for files that carry this marker.
// The compat annotation is still required on the first line regardless.
//
// Enforced by test/migration-policy.test.ts; the policy itself is written up
// in CONTRIBUTING.md ("Schema changes") and docs/DEPLOYMENT.md ("Rolling back
// a bad deploy").

export type MigrationCompat = { kind: 'backward-compatible' } | { kind: 'breaking'; reason: string }

export function parseCompat(sql: string): MigrationCompat | null {
  const first = sql.split('\n', 1)[0]?.trim() ?? ''
  if (first === '-- compat: backward-compatible') return { kind: 'backward-compatible' }
  const m = /^-- compat: breaking \((.+)\)$/.exec(first)
  return m ? { kind: 'breaking', reason: m[1]! } : null
}

// Issue #703: returns true when the migration opts out of the transactional
// wrapper. The marker must appear as a comment line anywhere in the file
// (conventionally the second line, right after the compat annotation).
export function parseNoTransaction(sql: string): boolean {
  return sql.split('\n').some((line) => line.trim() === '-- no-transaction')
}

// Statement shapes that change or remove something the previous release may
// still depend on, or reject data it still writes. Additive changes
// (ADD COLUMN with a default or nullable, CREATE TABLE, CREATE INDEX) are not
// listed. A migration matching one of these must be annotated `breaking`.
const BREAKING_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\bDROP\s+(COLUMN|TABLE)\b/i, 'drops a column or table'],
  [/\bRENAME\b/i, 'renames a column, table or constraint'],
  [/\bALTER\s+COLUMN\s+\w+\s+(SET\s+DATA\s+)?TYPE\b/i, 'changes a column type'],
  [/\bSET\s+NOT\s+NULL\b/i, 'adds NOT NULL to an existing column'],
  [/\bADD\s+CONSTRAINT\b/i, 'adds a constraint to an existing table'],
  [/\bADD\s+COLUMN\b[^;]*\bNOT\s+NULL\b(?![^;]*\bDEFAULT\b)/i, 'adds a NOT NULL column without a default'],
  // Same risk as ADD CONSTRAINT: fails to create if existing rows already
  // violate the uniqueness, and a previous release inserting without
  // ON CONFLICT handling for it can start erroring on a duplicate it
  // previously accepted silently (issue #569).
  [/\bCREATE\s+UNIQUE\s+INDEX\b/i, 'adds a unique index to an existing table'],
]

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '')
}

/** Returns the reasons `sql` needs a `breaking` annotation (empty if none). */
export function breakingReasons(sql: string): string[] {
  const body = stripComments(sql)
  return BREAKING_PATTERNS.filter(([re]) => re.test(body)).map(([, why]) => why)
}

// Issue #703: CONCURRENTLY operations fail inside a transaction block at
// apply time. Catch them at policy-check time instead with an actionable
// message pointing to the -- no-transaction marker.
const CONCURRENTLY_RE = /\bCONCURRENTLY\b/i

/** Returns policy violations for one migration file (empty if it conforms). */
export function checkMigration(name: string, sql: string): string[] {
  const compat = parseCompat(sql)
  if (!compat) return [`${name}: first line must be "-- compat: backward-compatible" or "-- compat: breaking (<reason>)"`]
  const reasons = breakingReasons(sql)
  if (compat.kind === 'backward-compatible' && reasons.length > 0) {
    return [`${name}: annotated backward-compatible but ${reasons.join('; ')} — annotate it "breaking (...)" or split it (expand/contract)`]
  }
  // A CONCURRENTLY statement inside a transactional migration will fail at
  // apply time with "cannot run inside a transaction block". Flag it here.
  if (!parseNoTransaction(sql) && CONCURRENTLY_RE.test(stripComments(sql))) {
    return [
      `${name}: contains a CONCURRENTLY statement but is not marked -- no-transaction. ` +
        'Add "-- no-transaction" on the second line (after the compat annotation) so migrate() runs it outside BEGIN/COMMIT.',
    ]
  }
  return []
}
