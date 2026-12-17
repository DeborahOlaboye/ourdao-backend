// Issue #559: src/api/server.ts declared STELLAR_LEDGER_CLOSE_TIME_SECONDS
// as a module-scope const twice (TS2451: Cannot redeclare block-scoped
// variable), which failed npm run typecheck / npm run build outright. The
// constant that survived was also a hardcoded local 5, not
// config.stellar.ledgerCloseTimeSeconds, so even once the duplicate was
// removed, /ready's estimatedLagSeconds silently ignored the documented
// STELLAR_LEDGER_CLOSE_TIME_SECONDS env var. This guards against both
// regressing back to a stray local declaration in server.ts.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))
const serverSource = readFileSync(`${root}/src/api/server.ts`, 'utf8')

describe('src/api/server.ts ledger close time (issue #559)', () => {
  it('does not redeclare STELLAR_LEDGER_CLOSE_TIME_SECONDS as a local constant', () => {
    expect(serverSource).not.toMatch(/const\s+STELLAR_LEDGER_CLOSE_TIME_SECONDS/)
  })

  it("/ready's lag estimate reads config.stellar.ledgerCloseTimeSeconds, not a hardcoded literal", () => {
    expect(serverSource).toMatch(/config\.stellar\.ledgerCloseTimeSeconds/)
  })
})
