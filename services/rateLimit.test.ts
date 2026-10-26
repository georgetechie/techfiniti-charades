import { describe, it, expect, vi } from 'vitest';
import { checkRateLimit, createKvStore, createMemoryStore, KVLike, withFallback } from './rateLimit';

const WINDOW = 60_000;
// Start of an aligned window, so test times are easy to reason about
const T0 = 1_000 * WINDOW;

describe('checkRateLimit (memory store)', () => {
  it('allows up to the limit then blocks', async () => {
    const store = createMemoryStore();
    for (let i = 0; i < 3; i++) {
      expect((await checkRateLimit(store, 'ip:1', 3, WINDOW, T0 + i)).allowed).toBe(true);
    }
    expect((await checkRateLimit(store, 'ip:1', 3, WINDOW, T0 + 10)).allowed).toBe(false);
  });

  it('tracks keys independently', async () => {
    const store = createMemoryStore();
    await checkRateLimit(store, 'ip:1', 1, WINDOW, T0);
    expect((await checkRateLimit(store, 'ip:1', 1, WINDOW, T0)).allowed).toBe(false);
    expect((await checkRateLimit(store, 'ip:2', 1, WINDOW, T0)).allowed).toBe(true);
  });

  it('resets in the next window', async () => {
    const store = createMemoryStore();
    await checkRateLimit(store, 'ip:1', 1, WINDOW, T0);
    expect((await checkRateLimit(store, 'ip:1', 1, WINDOW, T0 + 1)).allowed).toBe(false);
    expect((await checkRateLimit(store, 'ip:1', 1, WINDOW, T0 + WINDOW)).allowed).toBe(true);
  });

  it('reports seconds until the window ends as retryAfter', async () => {
    const store = createMemoryStore();
    await checkRateLimit(store, 'ip:1', 1, WINDOW, T0);
    const blocked = await checkRateLimit(store, 'ip:1', 1, WINDOW, T0 + 45_000);
    expect(blocked).toEqual({ allowed: false, retryAfterSec: 15 });
    const lastMs = await checkRateLimit(store, 'ip:1', 1, WINDOW, T0 + WINDOW - 1);
    expect(lastMs.retryAfterSec).toBe(1);
  });

  it('stays bounded under a flood of distinct keys', async () => {
    const store = createMemoryStore();
    for (let i = 0; i < 12_000; i++) await store.incr(`ip:${i}`, WINDOW, T0);
    // Still functions after the internal reset
    expect(await store.incr('ip:new', WINDOW, T0)).toBe(1);
    expect(await store.incr('ip:new', WINDOW, T0)).toBe(2);
  });
});

describe('createKvStore', () => {
  const fakeKv = () => {
    const data = new Map<string, string>();
    const ttls: number[] = [];
    const kv: KVLike = {
      get: async k => data.get(k) ?? null,
      put: async (k, v, o) => {
        data.set(k, v);
        if (o?.expirationTtl) ttls.push(o.expirationTtl);
      },
    };
    return { kv, data, ttls };
  };

  it('counts per window and blocks over the limit', async () => {
    const { kv } = fakeKv();
    const store = createKvStore(kv);
    expect((await checkRateLimit(store, 'ip:1', 2, WINDOW, T0)).allowed).toBe(true);
    expect((await checkRateLimit(store, 'ip:1', 2, WINDOW, T0 + 1)).allowed).toBe(true);
    expect((await checkRateLimit(store, 'ip:1', 2, WINDOW, T0 + 2)).allowed).toBe(false);
    expect((await checkRateLimit(store, 'ip:1', 2, WINDOW, T0 + WINDOW)).allowed).toBe(true);
  });

  it('always sets a TTL of at least 60 seconds, as KV requires', async () => {
    const { kv, ttls } = fakeKv();
    await createKvStore(kv).incr('k', 1_000, T0);
    expect(ttls[0]).toBeGreaterThanOrEqual(60);
  });
});

describe("withFallback", () => {
  it("uses the primary store when it works", async () => {
    const primary = { incr: async () => 7 };
    const fallback = { incr: async () => 99 };
    expect(await withFallback(primary, fallback).incr("k", WINDOW, T0)).toBe(7);
  });

  it("falls back to the secondary store when the primary throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const kv: KVLike = {
      get: async () => null,
      put: async () => { throw new Error("KV put() limit exceeded for the day."); },
    };
    const store = withFallback(createKvStore(kv), createMemoryStore());
    expect((await checkRateLimit(store, "ip:1", 1, WINDOW, T0)).allowed).toBe(true);
    expect((await checkRateLimit(store, "ip:1", 1, WINDOW, T0)).allowed).toBe(false);
    expect(warn).toHaveBeenCalled();
  });
});
