// Issue #574: eslint.config.js enables type-aware `@typescript-eslint/
// no-floating-promises` and `@typescript-eslint/no-misused-promises` (see
// the comment in eslint.config.js for why these two, and not the full
// `recommendedTypeChecked` set). These rules need real type information, so
// they're exercised here through ESLint's own Node API against disposable
// fixture files under `src/`, which is where `tsconfig.json`'s type-aware
// project picks them up — rather than against eslint.config.js's own AST,
// which can't tell whether the rules fire.
import { afterEach, describe, expect, it } from 'vitest'
import { ESLint } from 'eslint'
import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const fixturePaths: string[] = []

function writeFixture(code: string): string {
  const path = join(process.cwd(), 'src', `__eslint_fixture_${randomUUID()}__.ts`)
  writeFileSync(path, code)
  fixturePaths.push(path)
  return path
}

afterEach(() => {
  while (fixturePaths.length > 0) {
    const path = fixturePaths.pop()
    if (path) rmSync(path, { force: true })
  }
})

describe('eslint.config.js: type-aware promise rules (issue #574)', () => {
  it('flags a fire-and-forget async call with no-floating-promises', async () => {
    const path = writeFixture(`
      async function doWork(): Promise<void> {}
      function run(): void {
        doWork()
      }
    `)
    const eslint = new ESLint({ cwd: process.cwd() })
    const results = await eslint.lintFiles([path])
    expect(results[0]?.messages.map((m) => m.ruleId)).toContain(
      '@typescript-eslint/no-floating-promises'
    )
    // Building the type-aware program for the first lint of a run is slow.
  }, 30_000)

  it('flags an async callback passed where a void return is expected with no-misused-promises', async () => {
    const path = writeFixture(`
      async function handler(): Promise<void> {}
      function onEach(cb: () => void): void {
        cb()
      }
      onEach(async () => {
        await handler()
      })
    `)
    const eslint = new ESLint({ cwd: process.cwd() })
    const results = await eslint.lintFiles([path])
    expect(results[0]?.messages.map((m) => m.ruleId)).toContain(
      '@typescript-eslint/no-misused-promises'
    )
  }, 30_000)
})
