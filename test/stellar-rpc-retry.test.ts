import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getLatestLedger, getLedgers, server } from '../src/stellar/rpc.js'

const root = fileURLToPath(new URL('..', import.meta.url))

// Drives the real withRateLimitRetry through getLatestLedger (issue #268).
describe('withRateLimitRetry', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const ok = { sequence: 42 } as Awaited<ReturnType<typeof server.getLatestLedger>>

  it.each([
    ['{ code: 429 }', { code: 429 }],
    ['{ status: 429 }', { status: 429 }],
    ['an Error mentioning 429', new Error('429 Too Many Requests')],
    ['an Error mentioning rate limit', new Error('Rate Limit exceeded')],
  ])('retries on %s and returns the eventual result', async (_label, err) => {
    const spy = vi.spyOn(server, 'getLatestLedger').mockRejectedValueOnce(err).mockResolvedValueOnce(ok)
    const result = getLatestLedger()
    await vi.runAllTimersAsync()
    await expect(result).resolves.toBe(42)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a plain Error', new Error('boom')],
    ['an object with another code', { code: 500 }],
    ['null', null],
  ])('does not retry %s', async (_label, err) => {
    const spy = vi.spyOn(server, 'getLatestLedger').mockRejectedValue(err)
    await expect(getLatestLedger()).rejects.toBe(err)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('gives up after maxRetries and rethrows', async () => {
    const err = { status: 429 }
    const spy = vi.spyOn(server, 'getLatestLedger').mockRejectedValue(err)
    const result = getLatestLedger().catch((e) => e)
    await vi.runAllTimersAsync()
    expect(await result).toBe(err)
    expect(spy).toHaveBeenCalledTimes(6) // initial attempt + 5 retries
  })

  // Issue #548: once the retry budget is exhausted, a distinct console.error
  // line must mark it — otherwise an operator sees only the per-attempt
  // console.warn lines (indistinguishable from a brief, self-resolving
  // blip) plus the caller's generic "poll error", with no clear signal that
  // every retry was consumed.
  describe('escalation log on retry-budget exhaustion (issue #548)', () => {
    it('logs a distinct error naming the operation once all retries are exhausted', async () => {
      const err = new Error('429 Too Many Requests')
      vi.spyOn(server, 'getLatestLedger').mockRejectedValue(err)
      const errorSpy = vi.spyOn(console, 'error')
      const result = getLatestLedger().catch((e) => e)
      await vi.runAllTimersAsync()
      expect(await result).toBe(err)
      expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/\[rpc\] getLatestLedger .*exhausted.*retry/i))
      // Exactly once: not on every attempt, only when the budget runs out.
      const exhaustionCalls = errorSpy.mock.calls.filter(([msg]) => typeof msg === 'string' && /exhausted/i.test(msg))
      expect(exhaustionCalls).toHaveLength(1)
    })

    it('does not log the exhaustion error when a retry eventually succeeds', async () => {
      const ok = { sequence: 42 } as Awaited<ReturnType<typeof server.getLatestLedger>>
      vi.spyOn(server, 'getLatestLedger')
        .mockRejectedValueOnce(new Error('429 Too Many Requests'))
        .mockResolvedValueOnce(ok)
      const errorSpy = vi.spyOn(console, 'error')
      const result = getLatestLedger()
      await vi.runAllTimersAsync()
      await expect(result).resolves.toBe(42)
      expect(errorSpy).not.toHaveBeenCalled()
    })

    it('does not log the exhaustion error for a non-rate-limit failure', async () => {
      const err = new Error('boom')
      vi.spyOn(server, 'getLatestLedger').mockRejectedValue(err)
      const errorSpy = vi.spyOn(console, 'error')
      await expect(getLatestLedger()).rejects.toBe(err)
      expect(errorSpy).not.toHaveBeenCalled()
    })

    it("docs/LOGGING.md's alerting table documents the new escalation message pattern", () => {
      const doc = readFileSync(`${root}/docs/LOGGING.md`, 'utf8')
      expect(doc).toMatch(/\[rpc\].*exhausted rate-limit retry budget/)
      expect(doc).toMatch(/\|\s*`error`\s*\|/)
    })
  })
})

// Issue #745: getLedgers is the RPC call behind getLedgerHash. Driving it
// directly means a dropped retry wrapper fails here, instead of being hidden
// by getLedgerHash's catch-all that turns every failure into null.
describe('getLedgers retry and arguments (issue #745)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const response = {
    ledgers: [{ sequence: 123, hash: 'HASH_123' }],
  } as unknown as Awaited<ReturnType<typeof server.getLedgers>>

  it('retries a 429 and returns the eventual successful response', async () => {
    const spy = vi.spyOn(server, 'getLedgers').mockRejectedValueOnce({ code: 429 }).mockResolvedValueOnce(response)
    const result = getLedgers(123)
    await vi.runAllTimersAsync()
    await expect(result).resolves.toBe(response)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('passes startLedger and an explicit limit through to the RPC', async () => {
    const spy = vi.spyOn(server, 'getLedgers').mockResolvedValue(response)
    await getLedgers(500, 25)
    expect(spy).toHaveBeenCalledWith({ startLedger: 500, pagination: { limit: 25 } })
  })

  it('defaults limit to 10 when omitted', async () => {
    const spy = vi.spyOn(server, 'getLedgers').mockResolvedValue(response)
    await getLedgers(500)
    expect(spy).toHaveBeenCalledWith({ startLedger: 500, pagination: { limit: 10 } })
  })

  it('gives up after the retry budget and rethrows the 429', async () => {
    const err = { status: 429 }
    const spy = vi.spyOn(server, 'getLedgers').mockRejectedValue(err)
    const result = getLedgers(123).catch((e) => e)
    await vi.runAllTimersAsync()
    expect(await result).toBe(err)
    expect(spy).toHaveBeenCalledTimes(6) // initial attempt + 5 retries
  })
})
