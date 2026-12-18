import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it, vi } from 'vitest'
import {
  assertContractConfigured,
  bool,
  int,
  nonceStore,
  nonNegativeInt,
  parseContractIds,
  parseStellarRpcHeaders,
  positiveInt,
  resolveConfig,
  str,
  validateTimingInvariants,
} from '../src/config.js'

describe('config helpers', () => {
  it('str uses the fallback only for missing or empty values', () => {
    expect(str({}, 'MISSING', 'fallback')).toBe('fallback')
    expect(str({ VALUE: '' }, 'VALUE', 'fallback')).toBe('fallback')
    expect(str({ VALUE: 'configured' }, 'VALUE', 'fallback')).toBe('configured')
  })

  it('int uses the fallback for missing, empty, malformed, and non-integer values', () => {
    expect(int({}, 'MISSING', 7)).toBe(7)
    expect(int({ VALUE: '' }, 'VALUE', 7)).toBe(7)
    expect(int({ VALUE: 'not-a-number' }, 'VALUE', 7)).toBe(7)
    expect(int({ VALUE: '12ms' }, 'VALUE', 7)).toBe(7)
    expect(int({ VALUE: '1.5' }, 'VALUE', 7)).toBe(7)
    expect(int({ VALUE: '42' }, 'VALUE', 7)).toBe(42)
    expect(int({ VALUE: '-3' }, 'VALUE', 7)).toBe(-3)
  })

  it('positiveInt keeps positive integers and falls back with a warning for zero/negative (issue #504)', () => {
    expect(positiveInt({}, 'MISSING', 3600)).toBe(3600)
    expect(positiveInt({ TTL: '60' }, 'TTL', 3600)).toBe(60)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(positiveInt({ TTL: '0' }, 'TTL', 3600)).toBe(3600)
      expect(positiveInt({ TTL: '-5' }, 'TTL', 3600)).toBe(3600)
      expect(positiveInt({ TTL: 'nope' }, 'TTL', 3600)).toBe(3600)
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('nonNegativeInt keeps zero and positive integers but falls back with a warning for negative values (issue #568)', () => {
    expect(nonNegativeInt({}, 'MISSING', 30000)).toBe(30000)
    expect(nonNegativeInt({ VALUE: '0' }, 'VALUE', 30000)).toBe(0)
    expect(nonNegativeInt({ VALUE: '5000' }, 'VALUE', 30000)).toBe(5000)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(nonNegativeInt({ VALUE: '-1' }, 'VALUE', 30000)).toBe(30000)
      expect(nonNegativeInt({ VALUE: '-16384' }, 'VALUE', 30000)).toBe(30000)
      expect(warn).toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('bool uses the fallback for missing and empty values and recognizes true/1', () => {
    expect(bool({}, 'MISSING')).toBe(false)
    expect(bool({ VALUE: '' }, 'VALUE', true)).toBe(true)
    expect(bool({ VALUE: 'true' }, 'VALUE')).toBe(true)
    expect(bool({ VALUE: '1' }, 'VALUE')).toBe(true)
    expect(bool({ VALUE: 'false' }, 'VALUE', true)).toBe(false)
    expect(bool({ VALUE: 'unexpected' }, 'VALUE', true)).toBe(false)
  })

  it('nonceStore accepts postgres/memory (any case, trimmed) and falls back with a warning otherwise (issue #118)', () => {
    expect(nonceStore({}, 'NONCE_STORE')).toBe('postgres')
    expect(nonceStore({ NONCE_STORE: '' }, 'NONCE_STORE')).toBe('postgres')
    expect(nonceStore({ NONCE_STORE: 'memory' }, 'NONCE_STORE')).toBe('memory')
    expect(nonceStore({ NONCE_STORE: ' Postgres ' }, 'NONCE_STORE')).toBe('postgres')

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(nonceStore({ NONCE_STORE: 'redis' }, 'NONCE_STORE')).toBe('postgres')
      expect(nonceStore({ NONCE_STORE: 'typo' }, 'NONCE_STORE', 'memory')).toBe('memory')
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('parseStellarRpcHeaders (#284)', () => {
  it('returns an empty object when unset or empty', () => {
    expect(parseStellarRpcHeaders(undefined)).toEqual({})
    expect(parseStellarRpcHeaders('')).toEqual({})
    expect(parseStellarRpcHeaders('   ')).toEqual({})
  })

  it('parses a single Name:Value header', () => {
    expect(parseStellarRpcHeaders('X-API-Key:abc123')).toEqual({ 'X-API-Key': 'abc123' })
  })

  it('parses multiple comma-separated headers, trimming whitespace', () => {
    expect(parseStellarRpcHeaders(' X-API-Key : abc123 , Authorization:Bearer xyz ')).toEqual({
      'X-API-Key': 'abc123',
      Authorization: 'Bearer xyz',
    })
  })

  it('treats only the first colon as the name/value separator', () => {
    expect(parseStellarRpcHeaders('Authorization:Bearer abc:def:ghi')).toEqual({
      Authorization: 'Bearer abc:def:ghi',
    })
  })

  it('skips a malformed entry with no colon and warns, keeping valid entries', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(parseStellarRpcHeaders('X-API-Key:abc123,not-a-header,Authorization:Bearer xyz')).toEqual({
        'X-API-Key': 'abc123',
        Authorization: 'Bearer xyz',
      })
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('skips an entry with an empty header name and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(parseStellarRpcHeaders(':no-name')).toEqual({})
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('keeps a colon inside the value and skips malformed entries among padded ones (#489)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(parseStellarRpcHeaders('Authorization:Bearer abc:def')).toEqual({ Authorization: 'Bearer abc:def' })
      expect(parseStellarRpcHeaders('  X-API-Key :  k1  ,  : empty-name ,  junk  ,  Authorization  :  Bearer abc:def  ')).toEqual({
        'X-API-Key': 'k1',
        Authorization: 'Bearer abc:def',
      })
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('resolveConfig', () => {
  it('matches every documented default', () => {
    const resolved = resolveConfig({})
    expect(resolved).toEqual({
      http: {
        port: 4000,
        host: '0.0.0.0',
        corsOrigin: 'http://localhost:3000',
        rateLimitMax: 100,
        rateLimitWindowMs: 60000,
        rateLimitEventsMax: 30,
        trustProxy: 'false',
        statsCacheMs: 5000,
        statsMaxConcurrent: 1,
        statsRetryAfterSeconds: 1,
        streamMaxConnections: 100,
        streamMaxConnectionsPerIp: 10,
        streamIdleTimeoutMs: 60000,
        streamRetryAfterSeconds: 30,
        logLevel: 'info',
        readyCheckTimeoutMs: 3000,
        bodyLimitBytes: 16384,
        requestTimeoutMs: 30000,
        connectionTimeoutMs: 60000,
        keepAliveTimeoutMs: 72000,
      },
      db: {
        connectionString: undefined,
        nonceStore: 'postgres',
        nonceTtlMs: 300000,
        nonceMaxEntries: 10000,
        nonceSweepIntervalMs: 60000,
        poolMax: 10,
        statementTimeoutMs: 10000,
        connectionTimeoutMs: 5000,
        idleTimeoutMs: 30000,
        applicationName: 'ourdao-api',
        migrationLockTimeoutMs: 30000,
      },
      stellar: {
        contractId: '',
        contractIds: [],
  parseContractIds,
  parseStellarRpcHeaders,
        rpcUrl: 'https://soroban-testnet.stellar.org',
        networkPassphrase: 'Test SDF Network ; September 2015',
        ledgerCloseTimeSeconds: 5,
      },
      indexer: {
        startLedger: 0,
        startLookbackLedgers: 17280,
        pollIntervalMs: 5000,
        pageLimit: 100,
        maxBackoffMs: 60000,
        maxDrainPages: 20,
        maxDrainMs: 30000,
        staleAfterMs: 120000,
        quarantineAfterFailures: 3,
        resetOnContractChange: false,
      },
      cache: {
        redisUrl: undefined,
        memberCacheTtlSeconds: 30,
        historyCacheTtlSeconds: 3600,
      },
      workerDiagnostics: {
        host: '127.0.0.1',
        port: 4010,
      },
      maintenance: {
        intervalMs: 7 * 24 * 60 * 60 * 1000,
        failedEventsRetentionDays: 30,
      },
      otel: {
        enabled: false,
        exporterOtlpEndpoint: 'http://localhost:4318/v1/traces',
        serviceName: 'ourdao-backend',
      },
    })
  })

  it('resolves HISTORY_CACHE_TTL_SECONDS, defaulting to 3600 seconds (issue #504)', () => {
    expect(resolveConfig({}).cache.historyCacheTtlSeconds).toBe(3600)
    expect(resolveConfig({ HISTORY_CACHE_TTL_SECONDS: '120' }).cache.historyCacheTtlSeconds).toBe(120)
    expect(resolveConfig({ HISTORY_CACHE_TTL_SECONDS: '0' }).cache.historyCacheTtlSeconds).toBe(3600)
  })

  it('resolves FAILED_EVENTS_RETENTION_DAYS, defaulting to 30 days (issue #578)', () => {
    expect(resolveConfig({}).maintenance.failedEventsRetentionDays).toBe(30)
    expect(resolveConfig({ FAILED_EVENTS_RETENTION_DAYS: '7' }).maintenance.failedEventsRetentionDays).toBe(7)
    expect(resolveConfig({ FAILED_EVENTS_RETENTION_DAYS: '0' }).maintenance.failedEventsRetentionDays).toBe(30)
    expect(resolveConfig({ FAILED_EVENTS_RETENTION_DAYS: '-5' }).maintenance.failedEventsRetentionDays).toBe(30)
  })

  it('resolves supplied values and falls back from malformed integers', () => {
    const resolved = resolveConfig({
      PORT: '4100',
      HOST: '127.0.0.1',
      CORS_ORIGIN: ' https://app.example ',
      DATABASE_URL: 'postgres://example',
      CONTRACT_ID: 'C123',
      POLL_INTERVAL_MS: 'bad',
      INDEXER_RESET_ON_CONTRACT_CHANGE: '1',
      STELLAR_LEDGER_CLOSE_TIME_SECONDS: '6',
      DB_POOL_MAX: '25',
    })
    expect(resolved.http.port).toBe(4100)
    expect(resolved.http.host).toBe('127.0.0.1')
    expect(resolved.http.corsOrigin).toBe('https://app.example')
    expect(resolved.db.connectionString).toBe('postgres://example')
    expect(resolved.stellar.contractId).toBe('C123')
    expect(resolved.indexer.pollIntervalMs).toBe(5000)
    expect(resolved.indexer.resetOnContractChange).toBe(true)
    expect(resolved.stellar.ledgerCloseTimeSeconds).toBe(6)
    expect(resolved.db.poolMax).toBe(25)
  })

  it('rejects negative/zero values for settings where neither is ever legitimate, falling back with a warning (issue #568)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const resolved = resolveConfig({
        DB_POOL_MAX: '-5',
        RATE_LIMIT_MAX: '0',
        STREAM_MAX_CONNECTIONS: '-1',
        STREAM_MAX_CONNECTIONS_PER_IP: '0',
        HTTP_BODY_LIMIT_BYTES: '-16384',
        EVENTS_PAGE_LIMIT: '-100',
        INDEXER_QUARANTINE_AFTER_FAILURES: '0',
        NONCE_MAX_ENTRIES: '-10000',
      })
      expect(resolved.db.poolMax).toBe(10)
      expect(resolved.http.rateLimitMax).toBe(100)
      expect(resolved.http.streamMaxConnections).toBe(100)
      expect(resolved.http.streamMaxConnectionsPerIp).toBe(10)
      expect(resolved.http.bodyLimitBytes).toBe(16 * 1024)
      expect(resolved.indexer.pageLimit).toBe(100)
      expect(resolved.indexer.quarantineAfterFailures).toBe(3)
      expect(resolved.db.nonceMaxEntries).toBe(10000)
      expect(warn.mock.calls.length).toBe(8)
    } finally {
      warn.mockRestore()
    }
  })

  it('rejects negative values but keeps zero for the documented 0-disables settings (issue #568)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const zeroed = resolveConfig({
        STATS_CACHE_MS: '0',
        DB_STATEMENT_TIMEOUT_MS: '0',
        HTTP_REQUEST_TIMEOUT_MS: '0',
        HTTP_CONNECTION_TIMEOUT_MS: '0',
        HTTP_KEEP_ALIVE_TIMEOUT_MS: '0',
        DB_IDLE_TIMEOUT_MS: '0',
      })
      expect(zeroed.http.statsCacheMs).toBe(0)
      expect(zeroed.db.statementTimeoutMs).toBe(0)
      expect(zeroed.http.requestTimeoutMs).toBe(0)
      expect(zeroed.http.connectionTimeoutMs).toBe(0)
      expect(zeroed.http.keepAliveTimeoutMs).toBe(0)
      expect(zeroed.db.idleTimeoutMs).toBe(0)
      expect(warn).not.toHaveBeenCalled()

      const negative = resolveConfig({
        STATS_CACHE_MS: '-1',
        DB_STATEMENT_TIMEOUT_MS: '-1',
        HTTP_REQUEST_TIMEOUT_MS: '-1',
        HTTP_CONNECTION_TIMEOUT_MS: '-1',
        HTTP_KEEP_ALIVE_TIMEOUT_MS: '-1',
        DB_IDLE_TIMEOUT_MS: '-1',
      })
      expect(negative.http.statsCacheMs).toBe(5_000)
      expect(negative.db.statementTimeoutMs).toBe(10_000)
      expect(negative.http.requestTimeoutMs).toBe(30_000)
      expect(negative.http.connectionTimeoutMs).toBe(60_000)
      expect(negative.http.keepAliveTimeoutMs).toBe(72_000)
      expect(negative.db.idleTimeoutMs).toBe(30_000)
      expect(warn.mock.calls.length).toBe(6)
    } finally {
      warn.mockRestore()
    }
  })

  it('falls back to postgres and warns when NONCE_STORE is unrecognized (issue #118)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const resolved = resolveConfig({ NONCE_STORE: 'redis' })
      expect(resolved.db.nonceStore).toBe('postgres')
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('assertContractConfigured', () => {
  it('throws the documented error when CONTRACT_ID is missing', () => {
    expect(() => assertContractConfigured(resolveConfig({}))).toThrow(
      'CONTRACT_ID is not set. The indexer needs the deployed OurDAO contract id to poll events.'
    )
  })

  it('returns the configured contract id', () => {
    expect(assertContractConfigured(resolveConfig({ CONTRACT_ID: 'C123' }))).toBe('C123')
  })
})

describe('.env.example completeness (issue #226)', () => {
  it('documents every environment variable read by src/config.ts', () => {
    const root = resolve(import.meta.dirname, '..')
    const configSource = readFileSync(resolve(root, 'src/config.ts'), 'utf8')
    const envExample = readFileSync(resolve(root, '.env.example'), 'utf8')
    const helperReads = [...configSource.matchAll(/\b(?:int|str|bool|logLevel|nonceStore)\(env,\s*'([A-Z0-9_]+)'/g)].map(
      (m) => m[1]!
    )
    const directReads = [...configSource.matchAll(/\benv\.([A-Z0-9_]+)\b/g)].map((m) => m[1]!)
    const allConfigVars = [...new Set([...helperReads, ...directReads])]
    expect(allConfigVars.length).toBeGreaterThan(0)
    const definedInExample = new Set(
      [...envExample.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]!)
    )
    const missing = allConfigVars.filter((name) => !definedInExample.has(name))
    expect(missing).toEqual([])
  })
})

describe('parseContractIds (issue #375)', () => {
  it('returns an empty array when unset', () => {
    expect(parseContractIds(undefined)).toEqual([])
  })
  it('returns an empty array for a blank string', () => {
    expect(parseContractIds('')).toEqual([])
    expect(parseContractIds('   ')).toEqual([])
  })
  it('parses a single contract id', () => {
    expect(parseContractIds('CABC')).toEqual(['CABC'])
  })
  it('parses a comma-separated list', () => {
    expect(parseContractIds('CA,CB,CC')).toEqual(['CA', 'CB', 'CC'])
  })
  it('trims whitespace around each id', () => {
    expect(parseContractIds(' CA , CB , CC ')).toEqual(['CA', 'CB', 'CC'])
  })
  it('drops empty entries', () => {
    expect(parseContractIds('CA,,CB,')).toEqual(['CA', 'CB'])
  })
  it('de-duplicates identical ids', () => {
    expect(parseContractIds('CA,CB,CA')).toEqual(['CA', 'CB'])
  })
  it('resolveConfig reads CONTRACT_IDS into contractIds', () => {
    const resolved = resolveConfig({ CONTRACT_IDS: 'CA,CB' })
    expect(resolved.stellar.contractIds).toEqual(['CA', 'CB'])
  })
  it('resolveConfig defaults contractIds to empty array when CONTRACT_IDS is unset', () => {
    const resolved = resolveConfig({ CONTRACT_ID: 'CA' })
    expect(resolved.stellar.contractIds).toEqual([])
  })
})

describe('validateTimingInvariants (issue #715)', () => {
  it('warns when HTTP_CONNECTION_TIMEOUT_MS is at or below the SSE heartbeat interval', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      validateTimingInvariants(resolveConfig({ HTTP_CONNECTION_TIMEOUT_MS: '10000' }))
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP_CONNECTION_TIMEOUT_MS'))
    } finally {
      warn.mockRestore()
    }
  })

  it('warns when STATS_CACHE_MS is not comfortably under INDEXER_STALE_AFTER_MS', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      validateTimingInvariants(resolveConfig({ STATS_CACHE_MS: '90000', INDEXER_STALE_AFTER_MS: '120000' }))
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('STATS_CACHE_MS'))
    } finally {
      warn.mockRestore()
    }
  })

  it('does not warn on the default configuration', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      validateTimingInvariants(resolveConfig({}))
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})
