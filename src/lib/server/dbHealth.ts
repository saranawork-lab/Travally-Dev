import { pingMongo } from "@/lib/mongo";
import { pingRedis } from "@/lib/redis";
import { pingElasticsearch } from "@/lib/elasticsearch";

export interface ServiceHealth {
  enabled: boolean;
  configured?: boolean;
  ok: boolean;
  status: "connected" | "disabled" | "degraded" | "disconnected";
  connectionReused: boolean;
  coldConnectMs: number;
  latencyMs: number;
  error?: string;
}

export interface DatabaseHealthResult {
  ok: boolean;
  status: "connected" | "degraded" | "disconnected";
  latencyMs: number;
  provider: string;
  services: {
    mongodb: ServiceHealth;
    redis: ServiceHealth;
    elasticsearch: ServiceHealth;
  };
  timestamp: string;
}

export async function verifyDatabaseConnection(): Promise<DatabaseHealthResult> {
  const startTime = Date.now();
  const timestamp = new Date().toISOString();

  const [mongoRes, redisRes, esRes] = await Promise.all([
    pingMongo(),
    pingRedis(),
    pingElasticsearch(),
  ]);

  const mongodb: ServiceHealth = {
    enabled: true,
    configured: Boolean(process.env.DATABASE_URL || process.env.MONGODB_URI),
    ok: mongoRes.ok,
    status: mongoRes.ok ? "connected" : "disconnected",
    connectionReused: mongoRes.connectionReused,
    coldConnectMs: mongoRes.coldConnectMs,
    latencyMs: mongoRes.latencyMs,
    ...(mongoRes.ok ? {} : { error: "MongoDB unreachable" }),
  };

  const redis: ServiceHealth = {
    enabled: redisRes.enabled,
    configured: redisRes.configured,
    ok: redisRes.ok,
    status: !redisRes.enabled
      ? "disabled"
      : redisRes.ok
      ? "connected"
      : "disconnected",
    connectionReused: redisRes.connectionReused,
    coldConnectMs: redisRes.coldConnectMs,
    latencyMs: redisRes.latencyMs,
    ...(redisRes.error ? { error: "Redis unreachable or misconfigured" } : {}),
  };

  const elasticsearch: ServiceHealth = {
    enabled: esRes.enabled,
    configured: esRes.configured,
    ok: esRes.ok,
    status: !esRes.enabled
      ? "disabled"
      : esRes.ok
      ? "connected"
      : "disconnected",
    connectionReused: esRes.connectionReused,
    coldConnectMs: esRes.coldConnectMs,
    latencyMs: esRes.latencyMs,
    ...(esRes.error ? { error: "Elasticsearch unreachable or misconfigured" } : {}),
  };

  const totalLatencyMs = Date.now() - startTime;
  const allEnabledOk =
    mongodb.ok &&
    (!redis.enabled || redis.ok) &&
    (!elasticsearch.enabled || elasticsearch.ok);

  const status: "connected" | "degraded" | "disconnected" = !mongodb.ok
    ? "disconnected"
    : allEnabledOk
    ? "connected"
    : "degraded";

  return {
    ok: mongodb.ok,
    status,
    latencyMs: totalLatencyMs,
    provider: "mongodb+redis+elasticsearch",
    services: {
      mongodb,
      redis,
      elasticsearch,
    },
    timestamp,
  };
}
