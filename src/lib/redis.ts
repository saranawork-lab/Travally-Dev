import Redis, { RedisOptions } from "ioredis";
import { env, isRedisConfigured } from "./env";

declare global {
  var _travallyRedis: Redis | undefined;
  var _travallyRedisReady: boolean | undefined;
  var _travallyRedisConnectPromise: Promise<void> | undefined;
}

function buildRedisOptions(url: string): RedisOptions {
  const isTls = url.startsWith("rediss://");
  return {
    connectTimeout: 3000,
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    lazyConnect: true,
    keepAlive: 30000,
    retryStrategy(times: number) {
      if (times > 3) {
        return null;
      }
      return Math.min(times * 250, 1000);
    },
    ...(isTls ? { tls: { rejectUnauthorized: true } } : {}),
  };
}

/**
 * Returns the shared Redis client if REDIS_ENABLED=true and REDIS_URL is configured.
 * Returns null when disabled or unconfigured so callers gracefully bypass Redis.
 */
export function getRedisClient(): Redis | null {
  if (!isRedisConfigured()) {
    return null;
  }

  if (!global._travallyRedis) {
    const client = new Redis(env.redisUrl, buildRedisOptions(env.redisUrl));

    client.on("ready", () => {
      global._travallyRedisReady = true;
    });

    client.on("error", (err) => {
      global._travallyRedisReady = false;
      if (env.nodeEnv !== "test") {
        console.warn("[Redis] Connection/command error:", err?.message || err);
      }
    });

    client.on("close", () => {
      global._travallyRedisReady = false;
      global._travallyRedisConnectPromise = undefined;
    });

    global._travallyRedis = client;
  }

  return global._travallyRedis;
}

/**
 * Deduplicates concurrent initial connect() calls on the shared Redis client.
 */
export async function ensureRedisConnected(client: Redis): Promise<void> {
  if (client.status === "ready") return;
  if (client.status === "wait" || client.status === "close" || client.status === "end") {
    if (!global._travallyRedisConnectPromise) {
      global._travallyRedisConnectPromise = client.connect().finally(() => {
        global._travallyRedisConnectPromise = undefined;
      });
    }
    await global._travallyRedisConnectPromise;
  }
}

export async function pingRedis(): Promise<{
  enabled: boolean;
  configured: boolean;
  ok: boolean;
  connectionReused: boolean;
  coldConnectMs: number;
  latencyMs: number;
  error?: string;
}> {
  if (!env.redisEnabled) {
    return {
      enabled: false,
      configured: Boolean(env.redisUrl),
      ok: true,
      connectionReused: false,
      coldConnectMs: 0,
      latencyMs: 0,
    };
  }
  if (!env.redisUrl) {
    return {
      enabled: true,
      configured: false,
      ok: false,
      connectionReused: false,
      coldConnectMs: 0,
      latencyMs: 0,
      error: "REDIS_URL is not configured",
    };
  }

  const client = getRedisClient();
  if (!client) {
    return {
      enabled: true,
      configured: false,
      ok: false,
      connectionReused: false,
      coldConnectMs: 0,
      latencyMs: 0,
      error: "Redis client unavailable",
    };
  }

  const wasReady = client.status === "ready";
  const connectStart = Date.now();
  try {
    await ensureRedisConnected(client);
    const coldConnectMs = wasReady ? 0 : Date.now() - connectStart;

    const opStart = Date.now();
    const res = await client.ping();
    const latencyMs = Date.now() - opStart;

    return {
      enabled: true,
      configured: true,
      ok: res === "PONG",
      connectionReused: wasReady,
      coldConnectMs,
      latencyMs,
    };
  } catch (err: any) {
    return {
      enabled: true,
      configured: true,
      ok: false,
      connectionReused: wasReady,
      coldConnectMs: wasReady ? 0 : Date.now() - connectStart,
      latencyMs: 0,
      error: err?.message || "Redis ping failed",
    };
  }
}

export const REDIS_KEYS = {
  session: (tokenHash: string) => `travally:session:${tokenHash}`,
  userSessionVersion: (userId: string) => `travally:user:${userId}:session_ver`,
  profile: (userId: string, viewerId: string = "anon") => `travally:user:${userId}:profile:${viewerId}`,
  profileVersion: (userId: string) => `travally:user:${userId}:profile_ver`,
  activity: (activityId: string) => `travally:activity:${activityId}`,
  travel: (travelId: string) => `travally:travel:${travelId}`,
  feedInstants: (userId: string, pageKey: string) => `travally:feed:instants:${userId}:${pageKey}`,
  feedInstantsVersion: () => `travally:feed:instants:ver`,
  chatsList: (userId: string) => `travally:chats:${userId}`,
  presence: (userId: string) => `travally:presence:${userId}`,
  typing: (conversationId: string) => `travally:typing:${conversationId}`,
  unreadConv: (userId: string, conversationId: string) => `travally:unread:${userId}:${conversationId}`,
  unreadUserConvs: (userId: string) => `travally:unread:${userId}:convs`,
  notificationsUnread: (userId: string) => `travally:notifications:${userId}:unread`,
  rateLimit: (identifier: string, route: string) => `travally:ratelimit:${identifier}:${route}`,
  searchCache: (scope: string, hash: string) => `travally:search:${scope}:${hash}`,
};
