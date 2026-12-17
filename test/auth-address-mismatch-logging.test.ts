// Issue #562: authenticateRequest's target-address-mismatch check appeared
// twice, back to back, guarded by the exact same condition. The first
// (bare) copy always returned first, with no logging and no stats
// tracking, leaving the second copy — the one that logs
// `[auth] authentication failed: reason=address_mismatch` and increments
// authStats.verificationsFailed.addressMismatch — as unreachable dead code.
import { describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { authenticateRequest, getAuthStats, resetAuthStats, MemoryNonceStore } from '../src/auth.js'

describe('authenticateRequest address-mismatch logs and counts (issue #562)', () => {
  it('logs reason=address_mismatch and increments authStats.verificationsFailed.addressMismatch exactly once', async () => {
    resetAuthStats()
    const store = new MemoryNonceStore()
    const keypair = Keypair.random()
    const address = keypair.publicKey()
    const other = Keypair.random().publicKey()
    const nonce = await store.issue(address)
    const signature = keypair.sign(Buffer.from(`${nonce}:${address}`, 'utf8')).toString('base64')
    const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }

    const before = getAuthStats().verificationsFailed.addressMismatch
    const res = await authenticateRequest(
      { authorization: `StellarSignature ${address}:${signature}:${nonce}` },
      store,
      other,
      logger
    )

    expect(res).toMatchObject({ authenticated: false, status: 403 })
    expect(getAuthStats().verificationsFailed.addressMismatch).toBe(before + 1)
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('reason=address_mismatch'))

    await store.shutdown()
  })
})
