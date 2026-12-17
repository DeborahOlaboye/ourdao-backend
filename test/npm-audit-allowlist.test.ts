// Issue #547: CI's `npm audit --audit-level=high` had no allowlist
// mechanism, unlike the container-image scan side (`.trivyignore`,
// documented in docs/DEPLOYMENT.md's "Container security and image
// scanning" section). This adds `.nsprc.cjs` (read by `better-npm-audit`,
// wired in via the `audit:npm` script and CI's "Audit dependencies" step)
// as the npm-audit equivalent — see docs/DEPENDENCY-LICENSES.md's
// "npm-audit allowlist" section for the full policy.
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)

describe('npm-audit allowlist wiring (issue #547)', () => {
  it('package.json runs better-npm-audit with the documented notes/expiry policy', () => {
    const pkg = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'))
    expect(pkg.scripts['audit:npm']).toMatch(/\bbetter-npm-audit audit\b/)
    expect(pkg.scripts['audit:npm']).toMatch(/--level high\b/)
    expect(pkg.scripts['audit:npm']).toMatch(/--require-notes\b/)
    expect(pkg.scripts['audit:npm']).toMatch(/--require-expiry\b/)
    expect(pkg.devDependencies['better-npm-audit']).toBeTruthy()
  })

  it("CI's \"Audit dependencies\" step runs the new allowlist-aware script", () => {
    const ci = readFileSync(`${root}/.github/workflows/ci.yml`, 'utf8')
    const stepIndex = ci.indexOf('Audit dependencies')
    expect(stepIndex).toBeGreaterThan(-1)
    const stepBlock = ci.slice(stepIndex, stepIndex + 200)
    expect(stepBlock).toMatch(/run:\s*npm run audit:npm/)
  })

  it('.nsprc.cjs loads as a plain object with no stray allowlist entries today', async () => {
    const nsprc = (await import(`${root}/.nsprc.cjs`)).default
    expect(typeof nsprc).toBe('object')
    expect(Object.keys(nsprc)).toEqual([])
  })

  it("docs/DEPENDENCY-LICENSES.md documents the policy, mirroring .trivyignore's notes+expiry requirement", () => {
    const doc = readFileSync(`${root}/docs/DEPENDENCY-LICENSES.md`, 'utf8')
    expect(doc).toMatch(/\.nsprc\.cjs/)
    expect(doc).toMatch(/--require-notes/)
    expect(doc).toMatch(/--require-expiry/)
    expect(doc).toMatch(/no separate expired-entry check/i)
  })

  // Issue #547's acceptance criteria calls for "the equivalent of the
  // expired-entry CI check" tracked separately for .trivyignore. These two
  // tests prove better-npm-audit's own mechanism already provides that
  // equivalent for .nsprc.cjs, so no extra script is needed: an exclusion
  // missing notes/expiry is rejected up front, and one whose expiry has
  // passed stops being treated as active — exercised directly against the
  // installed `better-npm-audit` dependency's policy/date utilities (no
  // network access or real `npm audit` call required).
  describe("better-npm-audit's policy flags actually enforce notes + expiry", () => {
    const { getExclusionPolicyErrors } = require('better-npm-audit/src/utils/exclusionPolicy.js') as {
      getExclusionPolicyErrors: (
        nsprc: Record<string, unknown>,
        policy: { requireNotes?: boolean; requireExpiry?: boolean },
        now?: number
      ) => string[]
    }

    it('rejects an exclusion with no notes and no expiry', () => {
      const errors = getExclusionPolicyErrors(
        { 'GHSA-xxxx-xxxx-xxxx': { active: true } },
        { requireNotes: true, requireExpiry: true }
      )
      expect(errors).toEqual(
        expect.arrayContaining([expect.stringMatching(/missing notes/), expect.stringMatching(/missing an expiry/)])
      )
    })

    it('accepts an exclusion that has both notes and an expiry', () => {
      const errors = getExclusionPolicyErrors(
        { 'GHSA-xxxx-xxxx-xxxx': { active: true, notes: 'Why this is acceptable. Tracking: #000', expiry: '2099-01-01' } },
        { requireNotes: true, requireExpiry: true }
      )
      expect(errors).toEqual([])
    })
  })

  it("better-npm-audit's analyzeExpiry treats a past expiry as expired, re-surfacing the advisory on its own", () => {
    const { analyzeExpiry } = require('better-npm-audit/src/utils/date.js') as {
      analyzeExpiry: (expiry: string, now?: number) => { valid: boolean; expired?: boolean }
    }
    const now = new Date('2026-06-01').valueOf()
    expect(analyzeExpiry('2020-01-01', now).expired).toBe(true)
    expect(analyzeExpiry('2099-01-01', now).expired).toBe(false)
  })
})
