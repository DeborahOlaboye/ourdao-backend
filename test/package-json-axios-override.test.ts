// Issue #546: package.json's `overrides` field pins `axios` to `^1.20.0`
// even though axios isn't a direct dependency — it forces a safe version of
// a transitive dependency pulled in by @stellar/stellar-sdk, which declares
// an exact, vulnerable `axios@1.18.0`. This was previously undocumented, so
// it risked being removed as "unused" or left in place forever without
// anyone checking whether it still applied. See docs/DEPENDENCY-LICENSES.md's
// "The axios override" section for the full writeup.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))

describe('package.json axios override is documented (issue #546)', () => {
  it('package.json still overrides axios to >=1.20.0', () => {
    const pkg = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'))
    expect(pkg.overrides?.axios).toBe('^1.20.0')
    // Confirms the override is still necessary: axios is not declared as a
    // direct dependency, so without the override nothing in package.json's
    // own dependencies/devDependencies would otherwise pull it in or pin it.
    expect(pkg.dependencies?.axios).toBeUndefined()
    expect(pkg.devDependencies?.axios).toBeUndefined()
  })

  it("package-lock.json resolves @stellar/stellar-sdk's axios to the overridden, non-vulnerable version", () => {
    const lock = JSON.parse(readFileSync(`${root}/package-lock.json`, 'utf8'))
    const sdk = lock.packages['node_modules/@stellar/stellar-sdk']
    expect(sdk).toBeTruthy()
    // @stellar/stellar-sdk's own declared dependency is the exact vulnerable
    // 1.18.0 (GHSA-j8rh-479h-cp32 / CVE-2026-101904, fixed in 1.20.0) — the
    // override exists specifically to stop this from being what's installed.
    expect(sdk.dependencies?.axios).toBe('1.18.0')
    const resolvedAxios = lock.packages['node_modules/axios']?.version
    expect(resolvedAxios).toBeTruthy()
    const [major, minor] = resolvedAxios.split('.').map(Number)
    expect(major > 1 || (major === 1 && minor >= 20)).toBe(true)
  })

  it('docs/DEPENDENCY-LICENSES.md documents why the override exists and when it can be removed', () => {
    const doc = readFileSync(`${root}/docs/DEPENDENCY-LICENSES.md`, 'utf8')
    expect(doc).toMatch(/axios.*override|override.*axios/is)
    expect(doc).toMatch(/GHSA-j8rh-479h-cp32|CVE-2026-101904/)
    expect(doc).toMatch(/@stellar\/stellar-sdk/)
    // Names the actual removal condition (upgrading past stellar-sdk 16.x),
    // not just "remove when no longer needed".
    expect(doc).toMatch(/17\.x/)
  })
})
