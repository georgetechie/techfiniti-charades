// Fixed-window rate limiting for the Pages Function. Kept free of Workers/DOM types so it
// can be shared with the function bundle and unit tested.

export interface RateLimitStore {
  /** Increment the counter for `key` in the current window and return the new count. */
  incr(key: string, windowMs: number, now: number): Promise<number>;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

const MAX_MEMORY_KEYS = 5000;

/**
 * Per-isolate counters. Needs no setup, but each Worker isolate has its own map, so this is a
 * best-effort brake, not a hard global limit. Bind a KV namespace for a shared (still approximate) one.
 */
export const createMemoryStore = (): RateLimitStore => {
  const counters = new Map<string, { count: number; resetAt: number }>();
  return {
    async incr(key, windowMs, now) {
      if (counters.size > MAX_MEMORY_KEYS) {
        for (const [k, v] of counters) if (v.resetAt <= now) counters.delete(k);
        // Still too big (a flood of distinct keys): start over rather than grow without bound
        if (counters.size > MAX_MEMORY_KEYS) counters.clear();
      }
      const entry = counters.get(key);
      if (!entry || entry.resetAt <= now) {
        // Aligned windows, matching the Retry-After computed in checkRateLimit
        counters.set(key, { count: 1, resetAt: (Math.floor(now / windowMs) + 1) * windowMs });
        return 1;
      }
      entry.count += 1;
      return entry.count;
    },
  };
};

/** The subset of Cloudflare's KVNamespace this needs. */
export interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/**
 * KV-backed counters shared across isolates and locations. KV is eventually consistent and the
 * read-then-write is not atomic, so concurrent bursts can slightly exceed the limit.
 */
export const createKvStore = (kv: KVLike): RateLimitStore => ({
  async incr(key, windowMs, now) {
    const windowKey = `rl:${key}:${Math.floor(now / windowMs)}`;
    const count = (Number(await kv.get(windowKey)) || 0) + 1;
    // KV requires a TTL of at least 60 seconds
    await kv.put(windowKey, String(count), { expirationTtl: Math.max(60, Math.ceil(windowMs / 1000) * 2) });
    return count;
  },
});

export const checkRateLimit = async (
  store: RateLimitStore,
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): Promise<RateLimitResult> => {
  const count = await store.incr(key, windowMs, now);
  if (count <= limit) return { allowed: true, retryAfterSec: 0 };
  const windowEnd = (Math.floor(now / windowMs) + 1) * windowMs;
  return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((windowEnd - now) / 1000)) };
};

/**
 * Use `primary` but fall back to `fallback` if it throws (for example KV write quota exhausted or an
 * outage), so a storage problem degrades the limiter instead of failing the request.
 */
export const withFallback = (primary: RateLimitStore, fallback: RateLimitStore): RateLimitStore => ({
  async incr(key, windowMs, now) {
    try {
      return await primary.incr(key, windowMs, now);
    } catch (err) {
      console.warn('Rate limit store failed, using in-memory fallback', err);
      return fallback.incr(key, windowMs, now);
    }
  },
});
