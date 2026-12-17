// Issue #560: registerRoutes's `const { nonceStore, authFailureTracker }`
// destructuring had no initializer (the trailing `= opts` was missing) —
// invalid JavaScript syntax, not merely a type error, so
// src/api/routes/index.ts could not be parsed at all. That broke every
// route the module registers and every test that imports it.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { registerRoutes } from '../src/api/routes/index.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const routesSource = readFileSync(`${root}/src/api/routes/index.ts`, 'utf8')

describe('registerRoutes destructuring (issue #560)', () => {
  it('destructures nonceStore and authFailureTracker from opts', () => {
    expect(routesSource).toMatch(/const\s*\{\s*nonceStore,\s*authFailureTracker\s*\}\s*=\s*opts/)
  })

  it('the module parses and registerRoutes is importable as a function', () => {
    expect(typeof registerRoutes).toBe('function')
  })
})
