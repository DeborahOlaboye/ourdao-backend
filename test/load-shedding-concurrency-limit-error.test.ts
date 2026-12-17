// Issue #561: ConcurrencyLimitError defined its own async run() that called
// this.tryAcquire()/this.release(), but the class extends Error, not
// ConcurrencyGate, and declared no such members of its own. Calling
// `new ConcurrencyLimitError().run(fn)` threw "TypeError: this.tryAcquire is
// not a function" before fn ever ran. Nothing in src/ or test/ called it, but
// it was exported public API that any future caller could reasonably expect
// to behave like the gate's run().
import { describe, expect, it } from 'vitest'
import { ConcurrencyGate, ConcurrencyLimitError } from '../src/api/load-shedding.js'

describe('ConcurrencyLimitError has no gate-like run() of its own (issue #561)', () => {
  it('does not define its own run method', () => {
    const err = new ConcurrencyLimitError()
    expect('run' in err).toBe(false)
  })

  it('is a plain Error used to signal a full gate, not a gate itself', () => {
    const err = new ConcurrencyLimitError()
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(ConcurrencyGate)
  })
})
