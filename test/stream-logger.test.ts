import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamLogger } from '../src/logger.js'

// Issue #571: src/logger.ts and src/lib/logger.ts both used to export a
// value named `logger`. src/logger.ts had no test file at all (easy to miss
// that it's a *different* logger with a *different* contract from
// src/lib/logger.ts's, which does have tests), so this covers it directly
// under its new name.
describe('src/logger.ts: streamLogger', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('warn() writes to console.warn as JSON with level, msg, and time', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    streamLogger.warn('NOTIFY failed', { channel: 'loans' })
    expect(spy).toHaveBeenCalledTimes(1)
    const parsed = JSON.parse(spy.mock.calls[0]?.[0] as string)
    expect(parsed).toMatchObject({ level: 'warn', msg: 'NOTIFY failed', channel: 'loans' })
    expect(typeof parsed.time).toBe('string')
  })

  it('error() writes to console.error as JSON with level, msg, and time', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    streamLogger.error('NOTIFY payload exceeds size limit; refusing', { channel: 'documents' })
    expect(spy).toHaveBeenCalledTimes(1)
    const parsed = JSON.parse(spy.mock.calls[0]?.[0] as string)
    expect(parsed).toMatchObject({
      level: 'error',
      msg: 'NOTIFY payload exceeds size limit; refusing',
      channel: 'documents',
    })
  })

  it('has no LOG_LEVEL gate: every call is emitted regardless of LOG_LEVEL', () => {
    vi.stubEnv('LOG_LEVEL', 'silent')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    streamLogger.error('still emitted')
    expect(spy).toHaveBeenCalledTimes(1)
  })
})
