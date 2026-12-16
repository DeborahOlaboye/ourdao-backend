// Issue #576: reindexFromEventLog() (src/indexer/reindex.ts) truncates and
// rebuilds every derived table from the raw `events` log, which can
// legitimately change a member's derived state (contribution/stake/
// has_active_loan/etc.) — but it never invalidated that member's
// `GET /api/members/:address/summary` Redis cache entry, only the
// members-list cache. Any address whose `/summary` was cached before a
// rebuild kept serving the pre-rebuild value for up to
// MEMBER_CACHE_TTL_SECONDS afterward, defeating the point of the rebuild
// for exactly the cached-read path.
//
// Mocks ioredis (matching this repo's existing convention — see
// test/cache-redis.test.ts — of never requiring a real Redis instance) but
// runs the fold itself against a real Postgres, so this exercises the
// actual `events` → `applyEvent` → `reindexFromEventLog` → cache-invalidate
// path end to end.
//
// `test/setup.ts` (a global setupFile) statically imports `../src/cache/
// redis.js` for its own `closeRedis()` cleanup hook, which resolves the real
// `ioredis` before this file's hoisted `vi.mock('ioredis', ...)` can
// intercept it. `vi.resetModules()` + dynamic re-imports below (the same
// fix test/cache-redis.test.ts already uses) discards that stale module
// graph so every module touched here re-resolves against the mock.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PoolClient } from 'pg'

const store = new Map<string, string>()

class FakeRedis {
  constructor(_url: string, _opts?: unknown) {}
  on(): this {
    return this
  }
  async get(key: string): Promise<string | null> {
    return store.has(key) ? store.get(key)! : null
  }
  async set(key: string, value: string): Promise<'OK'> {
    store.set(key, value)
    return 'OK'
  }
  async del(...keys: string[]): Promise<number> {
    let n = 0
    for (const k of keys) if (store.delete(k)) n++
    return n
  }
  async scan(_cursor: string, _match: 'MATCH', pattern: string): Promise<[string, string[]]> {
    const re = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$')
    return ['0', [...store.keys()].filter((k) => re.test(k))]
  }
  disconnect(): void {}
}

vi.mock('ioredis', () => ({ default: FakeRedis }))

vi.mock('../src/stellar/rpc.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/stellar/rpc.js')>()
  return {
    ...actual,
    server: { getEvents: vi.fn().mockResolvedValue({ events: [] }), getLatestLedger: vi.fn() },
    getLatestLedger: vi.fn().mockResolvedValue(40),
    getLatestLedgerInfo: vi.fn().mockResolvedValue({ sequence: 40, hash: 'HASH_LOW' }),
  }
})

type DecodedEvent = import('../src/stellar/events.js').DecodedEvent

let config: typeof import('../src/config.js').config
let pool: typeof import('../src/db/index.js').pool
let applyEvent: typeof import('../src/indexer/handlers.js').applyEvent
let reindexFromEventLog: typeof import('../src/indexer/reindex.js').reindexFromEventLog
let closeDb: typeof import('./db.js').closeDb
let resetDb: typeof import('./db.js').resetDb
let decodedEvent: typeof import('./fixtures.js').decodedEvent
let getOrSetCache: typeof import('../src/cache/redis.js').getOrSetCache
let memberSummaryCacheKey: typeof import('../src/cache/redis.js').memberSummaryCacheKey

async function ingest(client: PoolClient, ev: DecodedEvent): Promise<void> {
  await client.query(
    `INSERT INTO events (id, ledger, closed_at, contract_id, symbol, topics, data, tx_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
    [ev.id, ev.ledger, ev.closedAt, ev.contractId, ev.symbol, JSON.stringify(ev.topics), JSON.stringify(ev.data), ev.txHash]
  )
  await applyEvent(client, ev)
}

describe('reindexFromEventLog invalidates per-address member-summary cache (issue #576)', () => {
  let originalRedisUrl: string | undefined

  beforeAll(async () => {
    vi.resetModules()
    ;({ config } = await import('../src/config.js'))
    ;({ pool } = await import('../src/db/index.js'))
    ;({ applyEvent } = await import('../src/indexer/handlers.js'))
    ;({ reindexFromEventLog } = await import('../src/indexer/reindex.js'))
    ;({ closeDb, resetDb } = await import('./db.js'))
    ;({ decodedEvent } = await import('./fixtures.js'))
    ;({ getOrSetCache, memberSummaryCacheKey } = await import('../src/cache/redis.js'))
    originalRedisUrl = (config.cache as { redisUrl: string | undefined }).redisUrl
  })

  beforeEach(async () => {
    await resetDb()
    store.clear()
    ;(config.cache as { redisUrl: string | undefined }).redisUrl = 'redis://fake:6379'
  })
  afterEach(() => {
    ;(config.cache as { redisUrl: string | undefined }).redisUrl = originalRedisUrl
  })
  afterAll(() => closeDb())

  it('invalidates a cached /summary entry for a member touched by the rebuild', async () => {
    const address = 'GMEMBER1'

    const client = await pool.connect()
    try {
      await ingest(client, decodedEvent('joined', { member: address, fee: '10' }))
    } finally {
      client.release()
    }

    // Simulate the route caching this member's summary before the rebuild.
    const staleValue = { stale: true }
    await getOrSetCache(memberSummaryCacheKey(address), 30, async () => staleValue)
    expect(await getOrSetCache(memberSummaryCacheKey(address), 30, async () => ({ stale: true, refetched: true }))).toEqual(
      staleValue
    )

    await reindexFromEventLog()

    // Cache must have been cleared by the rebuild — the next read re-fetches
    // rather than returning the pre-rebuild value.
    const freshValue = { stale: false }
    const result = await getOrSetCache(memberSummaryCacheKey(address), 30, async () => freshValue)
    expect(result).toEqual(freshValue)
  })

  it('does not invalidate an unrelated address never touched by the rebuilt log', async () => {
    const touchedAddress = 'GMEMBER2'
    const untouchedAddress = 'GUNRELATED'

    const client = await pool.connect()
    try {
      await ingest(client, decodedEvent('joined', { member: touchedAddress, fee: '10' }))
    } finally {
      client.release()
    }

    const cachedValue = { untouched: true }
    await getOrSetCache(memberSummaryCacheKey(untouchedAddress), 30, async () => cachedValue)

    await reindexFromEventLog()

    const result = await getOrSetCache(memberSummaryCacheKey(untouchedAddress), 30, async () => ({ untouched: false }))
    expect(result).toEqual(cachedValue)
  })
})
