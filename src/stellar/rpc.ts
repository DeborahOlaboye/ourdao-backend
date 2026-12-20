import { rpc } from '@stellar/stellar-sdk'
import { config } from '../config.js'
import { rpcRateLimitRetriesCounter } from '../api/metrics.js'
import { getTracer, type Span } from '../telemetry.js'

// Allow http:// for local/standalone RPC while defaulting to secure transport.
// `headers` (issue #284) lets a managed/private RPC provider (QuickNode and
// similar) require an API key or bearer token — only set when
// STELLAR_RPC_HEADERS is non-empty, since passing `headers: {}` is harmless
// but passing `undefined` more clearly reflects "not configured" if the SDK
// ever branches on the option's presence rather than its contents.
const rpcHeaders = config.stellar.rpcHeaders
export const server = new rpc.Server(config.stellar.rpcUrl, {
  allowHttp: config.stellar.rpcUrl.startsWith('http://'),
  ...(Object.keys(rpcHeaders).length > 0 ? { headers: rpcHeaders } : {}),
})

/**
 * Issue #721: classify an error as a rate limit (HTTP 429). Structured
 * `code`/`status`/`statusCode` fields take priority. The message fallback
 * uses a word-boundary match on '429' so digits that merely contain 429
 * (e.g. 'ledger 142900 not found') are not misclassified and retried with
 * a long backoff that delays the real error.
 */
export function isRateLimitedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; status?: unknown; statusCode?: unknown; message?: unknown }
  if (e.code === 429 || e.status === 429 || e.statusCode === 429) return true
  if (typeof e.message !== 'string') return false
  return /\b429\b/.test(e.message) || e.message.toLowerCase().includes('rate limit')
}

/**
 * Issue #528: Retry wrapper for RPC calls that hit rate limits (429 responses).
 *
 * Retries up to `config.stellar.rpcMaxRetries` times with exponential backoff
 * (capped at `config.stellar.rpcMaxBackoffMs`, issue #722) when a 429 is
 * detected. Increments the ourdao_rpc_rate_limit_retries_total counter
 * (labeled by operation) on each retry attempt.
 *
 * @param operation - Human-readable operation name for logging and metrics (e.g., 'getLatestLedger', 'getEvents')
 * @param fn - The async function to execute (should be an RPC call)
 * @returns The result of fn
 */
export async function withRateLimitRetry<T>(operation: string, fn: () => Promise<T>): Promise<T> {
  const maxRetries = config.stellar.rpcMaxRetries
  const maxBackoffMs = config.stellar.rpcMaxBackoffMs
  const BASE_DELAY_MS = 1000

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn()
    } catch (err: unknown) {
      if (!isRateLimitedError(err)) {
        throw err
      }

      if (attempt === maxRetries) {
        // Issue #548: distinct, higher-severity line marking that the retry
        // budget itself was exhausted — without this, the caller's generic
        // "poll error" log is indistinguishable from any other RPC failure,
        // so an operator can't tell "brief rate-limit blip" from "sustained
        // rate limiting" without manually counting the per-attempt warnings
        // above.
        console.error(
          `[rpc] ${operation} exhausted rate-limit retry budget: giving up after ${attempt + 1} attempt(s) (${maxRetries} retries)`
        )
        throw err
      }

      // Rate limit detected — increment counter and retry with exponential backoff
      rpcRateLimitRetriesCounter.inc({ operation })

      const delay = Math.min(BASE_DELAY_MS * 2 ** attempt, maxBackoffMs)
      console.warn(
        `[rpc] ${operation} rate-limited (429), retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`
      )

      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }

  // This line is unreachable due to the throw in the loop, but TypeScript needs it
  throw new Error(`[rpc] ${operation} failed after ${maxRetries} retries`)
}

export async function getLatestLedger(): Promise<number> {
  return withRateLimitRetry('getLatestLedger', async () => {
    const res = await server.getLatestLedger()
    return res.sequence
  })
}

/** Latest-ledger sequence plus its hash (`id`) — used for the coarse rewind
 *  signal in reorg detection (issue #23). */
export async function getLatestLedgerInfo(): Promise<{ sequence: number; hash: string }> {
  return withRateLimitRetry('getLatestLedgerInfo', async () => {
    const res = await server.getLatestLedger()
    return { sequence: res.sequence, hash: res.id }
  })
}

/**
 * Issue #745: `getLedgers` behind the same 429 retry as getLatestLedger.
 * Exported so the retry path can be exercised directly — through
 * getLedgerHash alone, a retry that gave up and a retry that was never
 * applied both surface as the same `null`.
 *
 * `limit` defaults to 10. `operation` labels the retry log lines and the
 * rate-limit counter; getLedgerHash passes its own name so existing series
 * keep their label.
 */
export async function getLedgers(
  startLedger: number,
  limit = 10,
  operation = 'getLedgers'
): Promise<Awaited<ReturnType<typeof server.getLedgers>>> {
  return withRateLimitRetry(operation, () => server.getLedgers({ startLedger, pagination: { limit } }))
}

/**
 * Issues #127/#128: the ledger hash at `sequence`, for poller.ts's
 * hash-based reorg check. Never rejects. Distinguishes a genuine
 * "ledger not found in the response" (retention expiry) from a thrown
 * RPC/network error — the latter is logged before being reported as
 * unverifiable, so a silently broken endpoint isn't mistaken for an
 * aged-out ledger.
 */
export type LedgerHashLookup =
  | { ok: true; hash: string }
  | { ok: false; reason: 'retention' }
  | { ok: false; reason: 'error'; message: string }

export async function getLedgerHash(sequence: number): Promise<LedgerHashLookup> {
  try {
    const res = await getLedgers(sequence, 1, 'getLedgerHash')
    const ledger = res.ledgers?.[0]
    if (!ledger || ledger.sequence !== sequence) return { ok: false, reason: 'retention' }
    return { ok: true, hash: ledger.hash }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(
      `[rpc] getLedgerHash(${sequence}) failed (not a retention expiry): ${message}`
    )
    return { ok: false, reason: 'error', message }
  }
}

/**
 * Issue #585: wraps `fn` in a `rpc.<spanName>` child span (so RPC latency
 * shows up separately from the caller's own span in a trace) combined with
 * `withRateLimitRetry`. Manages the span's full lifecycle itself, since call
 * sites otherwise get just the RPC call as a one-liner.
 */
export async function withRpcSpan<T>(
  spanName: string,
  operation: string,
  fn: (span: Span) => Promise<T>
): Promise<T> {
  return getTracer().startActiveSpan(`rpc.${spanName}`, async (span) => {
    try {
      return await withRateLimitRetry(operation, () => fn(span))
    } catch (err) {
      span.recordException(err instanceof Error ? err : String(err))
      span.setStatus('ERROR')
      throw err
    } finally {
      span.end()
    }
  })
}
