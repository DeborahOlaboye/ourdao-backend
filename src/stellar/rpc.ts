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
 * Issue #528: Retry wrapper for RPC calls that hit rate limits (429 responses).
 *
 * Retries up to MAX_RETRIES times with exponential backoff when a 429 is detected.
 * Increments the ourdao_rpc_rate_limit_retries_total counter (labeled by operation)
 * on each retry attempt.
 *
 * @param operation - Human-readable operation name for logging and metrics (e.g., 'getLatestLedger', 'getEvents')
 * @param fn - The async function to execute (should be an RPC call)
 * @returns The result of fn
 */
async function withRateLimitRetry<T>(operation: string, fn: () => Promise<T>): Promise<T> {
  const MAX_RETRIES = 5
  const BASE_DELAY_MS = 1000

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await fn()
    } catch (err: unknown) {
      const isRateLimit =
        err &&
        typeof err === 'object' &&
        'message' in err &&
        typeof err.message === 'string' &&
        (err.message.includes('429') || err.message.toLowerCase().includes('rate limit'))

      if (!isRateLimit) {
        throw err
      }

      if (attempt === MAX_RETRIES) {
        // Issue #548: distinct, higher-severity line marking that the retry
        // budget itself was exhausted — without this, the caller's generic
        // "poll error" log is indistinguishable from any other RPC failure,
        // so an operator can't tell "brief rate-limit blip" from "sustained
        // rate limiting" without manually counting the per-attempt warnings
        // above.
        console.error(
          `[rpc] ${operation} exhausted rate-limit retry budget: giving up after ${attempt + 1} attempt(s) (${MAX_RETRIES} retries)`
        )
        throw err
      }

      // Rate limit detected — increment counter and retry with exponential backoff
      rpcRateLimitRetriesCounter.inc({ operation })

      const delay = BASE_DELAY_MS * Math.pow(2, attempt)
      console.warn(
        `[rpc] ${operation} rate-limited (429), retrying in ${delay}ms (attempt ${attempt + 1}/${MAX_RETRIES})`
      )

      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }

  // This line is unreachable due to the throw in the loop, but TypeScript needs it
  throw new Error(`[rpc] ${operation} failed after ${MAX_RETRIES} retries`)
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
    const res = await withRateLimitRetry('getLedgerHash', () =>
      server.getLedgers({ startLedger: sequence, pagination: { limit: 1 } })
    )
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
