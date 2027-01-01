/** The RPC server kept answering 429 (too many requests) for as long as we were willing to wait. */
export class RpcRateLimitedError extends Error {
  constructor() {
    super('The Solana RPC server is refusing requests: too many requests. Wait a minute and try again, or use your own Devnet RPC address (SOLANA_RPC_URL)');
    this.name = 'RpcRateLimitedError';
  }
}

export interface RateLimitFetchOptions {
  /** Longest total wait for one request. Solana's public Devnet server counts over 10 seconds. */
  maxWaitMs?: number;
  /** Called each time a request starts waiting. */
  onWait?: (waitMs: number) => void;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const FIRST_WAIT_MS = 500;
const LONGEST_WAIT_MS = 10_000;

/** `Retry-After` in seconds, when the server sent one. */
function retryAfterMs(response: Response): number | null {
  const seconds = Number(response.headers.get('retry-after') ?? NaN);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

/**
 * `fetch` for a Solana RPC that waits and asks again on HTTP 429, then throws {@link RpcRateLimitedError}.
 * Safe for `sendTransaction`: a request answered 429 was refused before it ran. Every other answer,
 * and every network error, is returned to the caller unchanged and never repeated.
 */
export function rateLimitFetch(options: RateLimitFetchOptions = {}): typeof fetch {
  const maxWaitMs = options.maxWaitMs ?? 60_000;
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const sleep = options.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  return async (input, init) => {
    let waited = 0;
    let backoff = FIRST_WAIT_MS;
    for (;;) {
      const response = await doFetch(input, init);
      if (response.status !== 429) return response;
      await response.body?.cancel();
      const wait = retryAfterMs(response) ?? backoff;
      if (waited + wait > maxWaitMs) throw new RpcRateLimitedError();
      options.onWait?.(wait);
      await sleep(wait);
      waited += wait;
      backoff = Math.min(backoff * 2, LONGEST_WAIT_MS);
    }
  };
}
