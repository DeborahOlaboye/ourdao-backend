/**
 * Categorization coverage over the EVENT_FIELDS catalog (issue #697).
 *
 * EVENT_FIELDS is the master catalog of contract event symbols; four separate
 * hand-curated lists read from it to power the read API:
 *
 *   - LOAN_TIMELINE_SYMBOLS — every symbol whose first data tuple entry is a
 *     loan/proposal id (`id`/`proposal_id`/`loan_id`, all the same id by the
 *     loans.id == loan_proposals.id contract invariant), consumed by
 *     `GET /api/loans/:id/timeline`.
 *   - TREASURY_TIMELINE_SYMBOLS — the same shape for treasury proposals (first
 *     tuple entry is the proposal id), consumed by
 *     `GET /api/proposals/treasury/:id/timeline`.
 *   - MEMBER_ACTIVITY_SYMBOLS — every symbol whose data tuple names a member
 *     address as a participant somewhere (at any position), consumed by
 *     `GET /api/members/:address/activity`.
 *   - ADMIN_EVENT_SYMBOLS — governance/admin actions rather than member
 *     activity, consumed by the admin audit log endpoint.
 *
 * Each list was grown feature by feature with nothing tying it back to the
 * catalog, so a symbol added to EVENT_FIELDS could be fully decoded and
 * persisted yet appear in none of the four lists — under-exposed in every
 * read API with no CI signal. These tests make that drift a failure: every
 * EVENT_FIELDS key must land in at least one list or in the explicit
 * UNCATEGORIZED_EVENT_SYMBOLS allow-list, each entry of which carries its
 * own reason in src/stellar/events.ts.
 *
 * A future contributor adding a symbol: pick the list(s) whose membership
 * rule (entity-id-first timeline, member-address participant, admin action)
 * the new event actually satisfies; only if none applies, add it to
 * UNCATEGORIZED_EVENT_SYMBOLS with a comment saying why.
 */

import { describe, test, expect } from 'vitest'
import {
  EVENT_FIELDS,
  LOAN_TIMELINE_SYMBOLS,
  TREASURY_TIMELINE_SYMBOLS,
  MEMBER_ACTIVITY_SYMBOLS,
  ADMIN_EVENT_SYMBOLS,
  UNCATEGORIZED_EVENT_SYMBOLS,
} from '../src/stellar/events.js'

const CATEGORIZATION_LISTS = {
  loanTimeline: LOAN_TIMELINE_SYMBOLS,
  treasuryTimeline: TREASURY_TIMELINE_SYMBOLS,
  memberActivity: MEMBER_ACTIVITY_SYMBOLS,
  adminEvents: ADMIN_EVENT_SYMBOLS,
} as const

describe('event-symbol categorization coverage (issue #697)', () => {
  test('every EVENT_FIELDS symbol appears in a categorization list or the uncategorized allow-list', () => {
    const covered = new Set<string>([
      ...LOAN_TIMELINE_SYMBOLS,
      ...TREASURY_TIMELINE_SYMBOLS,
      ...MEMBER_ACTIVITY_SYMBOLS,
      ...ADMIN_EVENT_SYMBOLS,
      ...UNCATEGORIZED_EVENT_SYMBOLS,
    ])

    const uncovered: string[] = []
    for (const symbol of Object.keys(EVENT_FIELDS)) {
      if (!covered.has(symbol)) uncovered.push(symbol)
    }

    expect(
      uncovered,
      `EVENT_FIELDS symbols accounted for by no categorization list and not on the ` +
        `UNCATEGORIZED_EVENT_SYMBOLS allow-list: ${uncovered.join(', ')}. Add the symbol to whichever of ` +
        `LOAN_TIMELINE_SYMBOLS / TREASURY_TIMELINE_SYMBOLS / MEMBER_ACTIVITY_SYMBOLS / ` +
        `ADMIN_EVENT_SYMBOLS its data tuple satisfies (see src/stellar/events.ts), or — only if it ` +
        `genuinely fits none — add it to UNCATEGORIZED_EVENT_SYMBOLS with a comment explaining why.`
    ).toEqual([])
  })

  test('the uncategorized allow-list stays honest: entries are real catalog symbols absent from every list', () => {
    const listed = new Set<string>([
      ...LOAN_TIMELINE_SYMBOLS,
      ...TREASURY_TIMELINE_SYMBOLS,
      ...MEMBER_ACTIVITY_SYMBOLS,
      ...ADMIN_EVENT_SYMBOLS,
    ])

    const stale: string[] = []
    for (const symbol of UNCATEGORIZED_EVENT_SYMBOLS) {
      if (!(symbol in EVENT_FIELDS) || listed.has(symbol)) stale.push(symbol)
    }

    expect(
      stale,
      `UNCATEGORIZED_EVENT_SYMBOLS entries that are not catalog symbols or that are already ` +
        `categorized elsewhere: ${stale.join(', ')}. The allow-list exists only to record deliberate ` +
        `exclusions (see the per-entry comments in src/stellar/events.ts) — remove anything that no ` +
        `longer qualifies.`
    ).toEqual([])
  })

  test('no categorization list contains a symbol outside EVENT_FIELDS', () => {
    const unknown: string[] = []
    for (const [listName, symbols] of Object.entries(CATEGORIZATION_LISTS)) {
      for (const symbol of symbols) {
        if (!(symbol in EVENT_FIELDS)) unknown.push(`${listName}: ${symbol}`)
      }
    }

    expect(
      unknown,
      `Categorization-list entries with no EVENT_FIELDS entry: ${unknown.join(', ')}. ` +
        `Either the symbol was removed from the catalog, or it was misspelled when added to a list.`
    ).toEqual([])
  })
})
