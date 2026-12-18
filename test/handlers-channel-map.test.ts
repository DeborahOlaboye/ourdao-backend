// Regression tests for channelMap in handlers.ts (issue #481).
//
// These tests verify:
//  - Every key in channelMap exists in EVENT_FIELDS
//  - channelMap has no duplicate keys
//  - Dead entries (loan_reject, loan_disburse) have been removed
//  - loan_appr, loan_rpy, and loan_dflt each include STREAM_CHANNELS.members (issue #698)
import { describe, expect, it } from 'vitest'
import { EVENT_FIELDS } from '../src/stellar/events.js'
import { channelMap } from '../src/indexer/handlers.js'
import { STREAM_CHANNELS } from '../src/api/stream.js'

describe('channelMap regression tests (issue #481)', () => {
  it('every key in channelMap is a valid event symbol in EVENT_FIELDS', () => {
    const eventSymbols = Object.keys(EVENT_FIELDS)
    for (const symbol of Object.keys(channelMap)) {
      expect(eventSymbols).toContain(symbol)
    }
  })

  it('channelMap has no duplicate keys', () => {
    const keys = Object.keys(channelMap)
    const uniqueKeys = new Set(keys)
    expect(keys.length).toBe(uniqueKeys.size)
  })

  it('dead entries loan_reject and loan_disburse have been removed from channelMap', () => {
    expect('loan_reject' in channelMap).toBe(false)
    expect('loan_disburse' in channelMap).toBe(false)
  })

  it('all expected event symbols are present in channelMap', () => {
    // These are the events that are actually handled (have fold functions in handlers.ts)
    const expectedSymbols = [
      'joined', 'exited', 'staked', 'unstaked', 'claimed', 'name_reg',
      'loan_req', 'loan_edit', 'loan_vote', 'loan_wait', 'loan_rej', 'loan_appr', 'loan_exp', 'loan_rpy', 'loan_dflt',
      'tre_prop', 'tre_vote', 'committed', 'revealed', 'tre_exec', 'tre_wait', 'tre_rej',
      'interest',
      'doc_attn',
    ]
    for (const symbol of expectedSymbols) {
      expect(symbol in channelMap).toBe(true)
    }
  })

  // Issue #698: loan_appr, loan_rpy, and loan_dflt each mutate the members
  // table (has_active_loan / contribution / defaults_count), so their
  // channelMap entries must include STREAM_CHANNELS.members so a
  // GET /api/stream?channels=members subscriber receives the signal.

  it('loan_appr channelMap entry includes members, loan_proposals, and loans (issue #698)', () => {
    const entry = channelMap['loan_appr']
    expect(Array.isArray(entry)).toBe(true)
    expect(entry).toContain(STREAM_CHANNELS.members)
    expect(entry).toContain(STREAM_CHANNELS.loans)
    expect(entry).toContain(STREAM_CHANNELS.loan_proposals)
  })

  it('loan_rpy channelMap entry includes members alongside loans (issue #698)', () => {
    const entry = channelMap['loan_rpy']
    expect(Array.isArray(entry)).toBe(true)
    expect(entry).toContain(STREAM_CHANNELS.members)
    expect(entry).toContain(STREAM_CHANNELS.loans)
  })

  it('loan_dflt channelMap entry includes members alongside loans (issue #698)', () => {
    const entry = channelMap['loan_dflt']
    expect(Array.isArray(entry)).toBe(true)
    expect(entry).toContain(STREAM_CHANNELS.members)
    expect(entry).toContain(STREAM_CHANNELS.loans)
  })
})
