import { ensureRedisConnected, getRedisClient, REDIS_KEYS } from "@/lib/redis";
import { getRequestPerf } from "@/lib/perf";

interface MemoryEntry {
  value: string;
  expiresAt: number;
}
const memoryFallback = new Map<string, MemoryEntry>();
const inFlightDedup = new Map<string, Promise<any>>();
const keyInvalidationEpoch = new Map<string, number>();
let globalPatternEpoch = 0;

function getEffectiveEpoch(key: string): string {
  return `${globalPatternEpoch}:${keyInvalidationEpoch.get(key) || 0}`;
}

function markKeyInvalidated(key: string): void {
  inFlightDedup.delete(key);
  keyInvalidationEpoch.set(key, (keyInvalidationEpoch.get(key) || 0) + 1);
  if (keyInvalidationEpoch.size > 5000) {
    keyInvalidationEpoch.clear();
  }
}

function jitterTtl(ttlSeconds: number): number {
  if (ttlSeconds <= 5) return ttlSeconds;
  const jitter = Math.floor(ttlSeconds * 0.1 * Math.random());
  return ttlSeconds + jitter;
}

export const CacheService = {
  async get<T>(key: string): Promise<T | null> {
    const perf = getRequestPerf();
    const redis = getRedisClient();
    if (redis) {
      const t0 = performance.now();
      try {
        await ensureRedisConnected(redis);
        const raw = await redis.get(key);
        perf.redisOps++;
        perf.redisMs += performance.now() - t0;
        if (raw !== null) {
          perf.redisHits++;
          return JSON.parse(raw) as T;
        }
        perf.redisMisses++;
        return null;
      } catch {
        perf.redisMs += performance.now() - t0;
        // Fall through to memory fallback on transient Redis failure
      }
    }

    const mem = memoryFallback.get(key);
    if (mem && mem.expiresAt > Date.now()) {
      try {
        return JSON.parse(mem.value) as T;
      } catch {
        return null;
      }
    }
    if (mem) memoryFallback.delete(key);
    return null;
  },

  /**
   * Batched MGET in a single Redis round-trip.
   */
  async mget<T extends any[]>(keys: string[]): Promise<{ [K in keyof T]: T[K] | null }> {
    const redis = getRedisClient();
    if (redis && keys.length > 0) {
      try {
        await ensureRedisConnected(redis);
        const raws = await redis.mget(...keys);
        return raws.map((r) => {
          if (r === null) return null;
          try {
            return JSON.parse(r);
          } catch {
            return null;
          }
        }) as any;
      } catch {
        // Fall through to memory fallback
      }
    }

    return keys.map((k) => {
      const mem = memoryFallback.get(k);
      if (mem && mem.expiresAt > Date.now()) {
        try {
          return JSON.parse(mem.value);
        } catch {
          return null;
        }
      }
      return null;
    }) as any;
  },

  async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    const serialized = JSON.stringify(value);
    const effectiveTtl = jitterTtl(ttlSeconds);

    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        await redis.set(key, serialized, "EX", effectiveTtl);
        return;
      } catch {
        // Fallback to bounded in-memory cache
      }
    }

    if (memoryFallback.size > 2000) {
      const now = Date.now();
      memoryFallback.forEach((v, k) => {
        if (v.expiresAt <= now) memoryFallback.delete(k);
      });
    }
    const memTtlMs = Math.min(effectiveTtl, 15) * 1000;
    memoryFallback.set(key, { value: serialized, expiresAt: Date.now() + memTtlMs });
  },

  /**
   * Pipelined multi-key SET in a single Redis round-trip.
   */
  async setMany(entries: Array<{ key: string; value: unknown; ttlSeconds: number }>): Promise<void> {
    if (entries.length === 0) return;
    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        const pipeline = redis.pipeline();
        for (const e of entries) {
          pipeline.set(e.key, JSON.stringify(e.value), "EX", jitterTtl(e.ttlSeconds));
        }
        await pipeline.exec();
        return;
      } catch {
        // Fallback
      }
    }
    for (const e of entries) {
      const memTtlMs = Math.min(e.ttlSeconds, 15) * 1000;
      memoryFallback.set(e.key, {
        value: JSON.stringify(e.value),
        expiresAt: Date.now() + memTtlMs,
      });
    }
  },

  async del(key: string): Promise<void> {
    markKeyInvalidated(key);
    memoryFallback.delete(key);
    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        await redis.del(key);
      } catch {
        // Ignore
      }
    }
  },

  async delPattern(pattern: string): Promise<void> {
    globalPatternEpoch++;
    const prefix = pattern.replace(/\*$/, "");
    Array.from(inFlightDedup.keys()).forEach((k) => {
      if (k.startsWith(prefix)) inFlightDedup.delete(k);
    });
    memoryFallback.forEach((_, k) => {
      if (k.startsWith(prefix)) memoryFallback.delete(k);
    });

    const redis = getRedisClient();
    if (!redis) return;
    try {
      await ensureRedisConnected(redis);
      let cursor = "0";
      do {
        const [nextCursor, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 100);
        cursor = nextCursor;
        if (keys.length > 0) {
          await redis.del(...keys);
        }
      } while (cursor !== "0");
    } catch {
      // Ignore
    }
  },

  async getOrSet<T>(
    key: string,
    ttlSeconds: number,
    fetcher: () => Promise<T>
  ): Promise<{ data: T; hit: boolean }> {
    const cached = await this.get<T>(key);
    if (cached !== null) {
      return { data: cached, hit: true };
    }

    const existing = inFlightDedup.get(key);
    if (existing) {
      const data = await existing;
      return { data, hit: true };
    }

    const startEpoch = getEffectiveEpoch(key);
    const promise = (async () => {
      const fresh = await fetcher();
      // Prevent stale cache repopulation if del()/delPattern() ran while fetcher() was in-flight
      if (fresh !== null && fresh !== undefined && getEffectiveEpoch(key) === startEpoch) {
        await Promise.race([
          this.set(key, fresh, ttlSeconds).catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 120)),
        ]);
      }
      return fresh;
    })().finally(() => {
      inFlightDedup.delete(key);
    });

    inFlightDedup.set(key, promise);
    const data = await promise;
    return { data, hit: false };
  },

  async bumpVersion(versionKey: string): Promise<number> {
    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        return await redis.incr(versionKey);
      } catch {
        // fallback
      }
    }
    const next = Date.now();
    memoryFallback.set(versionKey, { value: JSON.stringify(next), expiresAt: Date.now() + 86400_000 });
    return next;
  },

  async getVersion(versionKey: string): Promise<number> {
    const val = await this.get<number>(versionKey);
    return val ?? 1;
  },

  async checkRateLimit(
    identifier: string,
    route: string,
    maxRequests: number,
    windowSeconds: number
  ): Promise<{ allowed: boolean; remaining: number; resetInSeconds: number }> {
    const key = REDIS_KEYS.rateLimit(identifier, route);
    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        const pipeline = redis.pipeline();
        pipeline.incr(key);
        pipeline.ttl(key);
        const res = await pipeline.exec();
        const count = Number(res?.[0]?.[1] || 1);
        let ttl = Number(res?.[1]?.[1] || -1);
        if (count === 1 || ttl < 0) {
          await redis.expire(key, windowSeconds);
          ttl = windowSeconds;
        }
        return {
          allowed: count <= maxRequests,
          remaining: Math.max(0, maxRequests - count),
          resetInSeconds: ttl > 0 ? ttl : windowSeconds,
        };
      } catch {
        // Fail open on Redis outage for non-critical rate limits
      }
    }
    return { allowed: true, remaining: maxRequests, resetInSeconds: windowSeconds };
  },
};
