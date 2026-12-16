// Issue #664: issue #263 normalized address casing on
// GET /members/:address/activity only (test/api-member-activity-case-insensitive.test.ts
// covers that route). Every other address-keyed route still did an
// exact-match lookup against the canonical uppercase form Postgres stores,
// so a lowercase or mixed-case (but StrKey-valid) address silently behaved
// like "no match" instead of being normalized first. This file covers the
// other routes a shared normalizeAddress() helper was added for.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { Keypair } from '@stellar/stellar-sdk'
import { buildServer } from '../src/api/server.js'
import { query } from '../src/db/index.js'
import { closeDb, resetDb } from './db.js'

const MEMBER_UPPER = Keypair.random().publicKey()
const MEMBER_LOWER = MEMBER_UPPER.toLowerCase()
const MEMBER_MIXED = MEMBER_UPPER.substring(0, 10).toLowerCase() + MEMBER_UPPER.substring(10)

describe('address-casing normalization beyond /activity (issue #664)', () => {
  let app: FastifyInstance

  beforeEach(async () => {
    await resetDb()
    app = await buildServer()
    await app.ready()
    await query(
      `INSERT INTO members (address, joined_ledger, contribution, stake, exited) VALUES ($1, 1, '1000', '500', false)`,
      [MEMBER_UPPER]
    )
    await query(
      `INSERT INTO loan_proposals (id, borrower, amount, total_repayment, status, created_ledger) VALUES (1, $1, '1000', '1100', 'approved', 1)`,
      [MEMBER_UPPER]
    )
    await query(
      `INSERT INTO loans (id, borrower, amount, outstanding, total_repayment, status) VALUES (1, $1, '1000', '1000', '1100', 'active')`,
      [MEMBER_UPPER]
    )
  })
  afterAll(closeDb)

  it('GET /members/:address finds the member with lowercase and mixed-case addresses', async () => {
    for (const addr of [MEMBER_UPPER, MEMBER_LOWER, MEMBER_MIXED]) {
      const res = await app.inject({ method: 'GET', url: `/api/members/${addr}` })
      expect(res.statusCode, addr).toBe(200)
      expect(res.json().address).toBe(MEMBER_UPPER)
    }
  })

  it('GET /members/:address/summary finds the member with lowercase and mixed-case addresses', async () => {
    for (const addr of [MEMBER_UPPER, MEMBER_LOWER, MEMBER_MIXED]) {
      const res = await app.inject({ method: 'GET', url: `/api/members/${addr}/summary` })
      expect(res.statusCode, addr).toBe(200)
    }
  })

  it('GET /loans?borrower= finds loans with lowercase and mixed-case addresses', async () => {
    for (const addr of [MEMBER_UPPER, MEMBER_LOWER, MEMBER_MIXED]) {
      const res = await app.inject({ method: 'GET', url: `/api/loans?borrower=${addr}` })
      expect(res.statusCode, addr).toBe(200)
      expect(res.json()).toHaveLength(1)
      expect(res.json()[0].borrower).toBe(MEMBER_UPPER)
    }
  })

  it('GET /proposals/loan?borrower= finds proposals with lowercase and mixed-case addresses', async () => {
    for (const addr of [MEMBER_UPPER, MEMBER_LOWER, MEMBER_MIXED]) {
      const res = await app.inject({ method: 'GET', url: `/api/proposals/loan?borrower=${addr}` })
      expect(res.statusCode, addr).toBe(200)
      expect(res.json()).toHaveLength(1)
      expect(res.json()[0].borrower).toBe(MEMBER_UPPER)
    }
  })

  it('GET /notifications?address= accepts lowercase and mixed-case addresses', async () => {
    for (const addr of [MEMBER_UPPER, MEMBER_LOWER, MEMBER_MIXED]) {
      const res = await app.inject({ method: 'GET', url: `/api/notifications?address=${addr}` })
      expect(res.statusCode, addr).toBe(200)
    }
  })
})
