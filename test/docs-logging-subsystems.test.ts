// Issue #572: docs/LOGGING.md's "Subsystems not yet using Pino" section
// omitted src/api/stream.ts even though it logs through console.* at well
// over a dozen call sites, the same gap already called out for poller.ts.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))
const loggingDoc = readFileSync(`${root}/docs/LOGGING.md`, 'utf8')
const streamSource = readFileSync(`${root}/src/api/stream.ts`, 'utf8')
const pollerSource = readFileSync(`${root}/src/indexer/poller.ts`, 'utf8')

const subsystemsSection = loggingDoc.slice(
  loggingDoc.indexOf('## Subsystems not yet using Pino'),
  loggingDoc.indexOf('## Stable event names for alerting')
)

describe('docs/LOGGING.md documents every subsystem still logging via console.* (issue #572)', () => {
  it('has a "Subsystems not yet using Pino" section', () => {
    expect(subsystemsSection).not.toBe('')
  })

  it('names src/api/stream.ts, with a representative call site', () => {
    expect(subsystemsSection).toContain('src/api/stream.ts')
    expect(subsystemsSection).toMatch(/console\.\w+/)
  })

  it('names src/indexer/poller.ts', () => {
    expect(subsystemsSection).toContain('src/indexer/poller.ts')
  })

  it('src/api/stream.ts still logs via console.*, so the doc entry is not stale', () => {
    expect(streamSource).toMatch(/console\.(log|warn|error)\(/)
  })

  it('src/indexer/poller.ts still logs via console.*, so the doc entry is not stale', () => {
    expect(pollerSource).toMatch(/console\.(log|warn|error)\(/)
  })
})
