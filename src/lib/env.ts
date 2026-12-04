/**
 * Centralized server-side environment configuration & validation.
 * Never import this into client components if accessing secret fields.
 */

function parseBool(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value === "") return defaultValue;
  return value.toLowerCase() === "true" || value === "1";
}

function parseIntSafe(value: string | undefined, defaultValue: number): number {
  if (!value) return defaultValue;
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
}

export const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  isProd: process.env.NODE_ENV === "production",

  // MongoDB (Primary Source of Truth)
  databaseUrl: process.env.DATABASE_URL || process.env.MONGODB_URI || "",
  mongodbUri: process.env.MONGODB_URI || process.env.DATABASE_URL || "",
  mongoMaxPoolSize: parseIntSafe(process.env.MONGO_MAX_POOL_SIZE, 20),
  mongoMinPoolSize: parseIntSafe(process.env.MONGO_MIN_POOL_SIZE, 2),

  // Auth
  jwtSecret: process.env.JWT_SECRET || "travally-fallback-secret-for-dev",
  sessionExpiryDays: parseIntSafe(process.env.SESSION_EXPIRY_DAYS, 90),

  // Redis (Caching, Sessions, Presence, Typing, Unread Counters, Rate Limiting)
  redisEnabled: parseBool(process.env.REDIS_ENABLED, false),
  redisUrl: (process.env.REDIS_URL || "").trim(),

  // Elasticsearch (Search, Filtering, Matching, Discovery)
  elasticsearchEnabled: parseBool(process.env.ELASTICSEARCH_ENABLED, false),
  elasticsearchUrl: (process.env.ELASTICSEARCH_URL || "").trim(),
  elasticsearchApiKey: (process.env.ELASTICSEARCH_API_KEY || "").trim(),
  elasticsearchIndexPrefix: (process.env.ELASTICSEARCH_INDEX_PREFIX || "travally").trim(),

  // Performance instrumentation
  perfLogging: parseBool(process.env.PERF_LOGGING, false),
};

export function isRedisConfigured(): boolean {
  return env.redisEnabled && env.redisUrl.length > 0;
}

export function isElasticsearchConfigured(): boolean {
  return env.elasticsearchEnabled && env.elasticsearchUrl.length > 0;
}

export function validateServiceConfig(): {
  mongoOk: boolean;
  redisStatus: "disabled" | "configured" | "misconfigured";
  elasticsearchStatus: "disabled" | "configured" | "misconfigured";
  warnings: string[];
} {
  const warnings: string[] = [];
  const mongoOk = env.databaseUrl.length > 0;
  if (!mongoOk) {
    warnings.push("DATABASE_URL / MONGODB_URI is not configured.");
  }

  let redisStatus: "disabled" | "configured" | "misconfigured" = "disabled";
  if (env.redisEnabled) {
    if (!env.redisUrl) {
      redisStatus = "misconfigured";
      warnings.push("REDIS_ENABLED=true but REDIS_URL is empty.");
    } else {
      redisStatus = "configured";
    }
  }

  let elasticsearchStatus: "disabled" | "configured" | "misconfigured" = "disabled";
  if (env.elasticsearchEnabled) {
    if (!env.elasticsearchUrl) {
      elasticsearchStatus = "misconfigured";
      warnings.push("ELASTICSEARCH_ENABLED=true but ELASTICSEARCH_URL is empty.");
    } else {
      elasticsearchStatus = "configured";
    }
  }

  return { mongoOk, redisStatus, elasticsearchStatus, warnings };
}
