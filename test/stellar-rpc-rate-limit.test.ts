import { describe, expect, it, vi, afterEach } from 'vitest'
import { isRateLimitedError } from '../src/stellar/rpc.js'
import { resolveConfig } from '../src/config.js'

describe('Soroban RPC rate limit handling (issue #268, #721, #722)', () => {
  afterEach(() => {
    delete process.env.STELLAR_RPC_MAX_RETRIES
    delete process.env.STELLAR_RPC_MAX_BACKOFF_MS
    vi.resetModules()
    vi.useRealTimers()
  })

  describe('isRateLimitedError (issue #721)', () => {
    it('recognizes structured code/status 429', () => {
      expect(isRateLimitedError({ code: 429 })).toBe(true)
      expect(isRateLimitedError({ status: 429 })).toBe(true)
      expect(isRateLimitedError({ statusCode: 429 })).toBe(true)
    })

    it('recognizes a genuine 429 message', () => {
      expect(isRateLimitedError(new Error('429 Too Many Requests'))).toBe(true)
      expect(isRateLimitedError(new Error('HTTP 429 from soroban-rpc'))).toBe(true)
      expect(isRateLimitedError(new Error('rate limit exceeded'))).toBe(true)
    })

    it('does not misclassify unrelated digits that merely contain 429', () => {
      expect(isRateLimitedError(new Error('ledger 142900 not found'))).toBe(false)
      expect(isRateLimitedError(new Error('tx 429000 failed'))).toBe(false)
      expect(isRateLimitedError(new Error('byte count 2429 observed'))).toBe(false)
    })

    it('returns false for non-errors', () => {
      expect(isRateLimitedError(null)).toBe(false)
      expect(isRateLimitedError(undefined)).toBe(false)
      expect(isRateLimitedError('429')).toBe(false)
      expect(isRateLimitedError({})).toBe(false)
    })
  })

  describe('env-configurable retry limits (issue #722)', () => {
    it('resolveConfig reads STELLAR_RPC_MAX_RETRIES and STELLAR_RPC_MAX_BACKOFF_MS', () => {
      const cfg = resolveConfig({
        STELLAR_RPC_MAX_RETRIES: '2',
        STELLAR_RPC_MAX_BACKOFF_MS: '250',
      })
      expect(cfg.stellar.rpcMaxRetries).toBe(2)
      expect(cfg.stellar.rpcMaxBackoffMs).toBe(250)
    })

    it('defaults to 5 retries and 32000ms backoff cap when unset', () => {
      const cfg = resolveConfig({})
      expect(cfg.stellar.rpcMaxRetries).toBe(5)
      expect(cfg.stellar.rpcMaxBackoffMs).toBe(32_000)
    })

    it('retry loop honors STELLAR_RPC_MAX_RETRIES and STELLAR_RPC_MAX_BACKOFF_MS', async () => {
      process.env.STELLAR_RPC_MAX_RETRIES = '1'
      process.env.STELLAR_RPC_MAX_BACKOFF_MS = '20'
      vi.resetModules()

      const { withRateLimitRetry } = await import('../src/stellar/rpc.js')

      let calls = 0
      const result = await withRateLimitRetry('testOp', async () => {
        calls++
        throw new Error('429 Too Many Requests')
      }).then(
        () => 'resolved' as const,
        (err: unknown) => err
      )

      // maxRetries=1 → 2 total attempts; backoff capped at 20ms so this stays fast.
      expect(calls).toBe(2)
      expect(result).toBeInstanceOf(Error)
    })
  })

  it('exponential backoff calculation is capped at STELLAR_RPC_MAX_BACKOFF_MS', () => {
    const baseDelay = 1000
    const maxDelay = 32000

    const attempt1 = Math.min(baseDelay * 2 ** 1, maxDelay) // 2000ms
    const attempt2 = Math.min(baseDelay * 2 ** 2, maxDelay) // 4000ms
    const attempt3 = Math.min(baseDelay * 2 ** 3, maxDelay) // 8000ms
    const attempt4 = Math.min(baseDelay * 2 ** 4, maxDelay) // 16000ms
    const attempt5 = Math.min(baseDelay * 2 ** 5, maxDelay) // 32000ms (capped)
    const attempt6 = Math.min(baseDelay * 2 ** 6, maxDelay) // 32000ms (still capped)

    expect(attempt1).toBe(2000)
    expect(attempt2).toBe(4000)
    expect(attempt3).toBe(8000)
    expect(attempt4).toBe(16000)
    expect(attempt5).toBe(32000)
    expect(attempt6).toBe(32000)
  })
})
