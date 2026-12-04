import { cache } from "react";
import { env } from "./env";

export interface PerfMetrics {
  authMs: number;
  redisOps: number;
  redisMs: number;
  redisHits: number;
  redisMisses: number;
  mongoQueries: number;
  mongoMs: number;
  esQueries: number;
  esMs: number;
  blockCheckMs: number;
  serializeMs: number;
  startTime: number;
}

/**
 * Request-scoped performance tracker using React cache() so Server Components
 * and API route handlers share one metrics instance per request without leaking across requests.
 */
export const getRequestPerf = cache((): PerfMetrics => ({
  authMs: 0,
  redisOps: 0,
  redisMs: 0,
  redisHits: 0,
  redisMisses: 0,
  mongoQueries: 0,
  mongoMs: 0,
  esQueries: 0,
  esMs: 0,
  blockCheckMs: 0,
  serializeMs: 0,
  startTime: performance.now(),
}));

export function recordPerfHeader(headers: Headers, metrics: PerfMetrics): void {
  if (!env.perfLogging && env.isProd) return;
  const totalMs = Math.round((performance.now() - metrics.startTime) * 10) / 10;
  const summary = [
    `total;dur=${totalMs}`,
    `auth;dur=${Math.round(metrics.authMs * 10) / 10}`,
    `redis;dur=${Math.round(metrics.redisMs * 10) / 10};desc="ops=${metrics.redisOps},hit=${metrics.redisHits},miss=${metrics.redisMisses}"`,
    `mongo;dur=${Math.round(metrics.mongoMs * 10) / 10};desc="q=${metrics.mongoQueries}"`,
    `es;dur=${Math.round(metrics.esMs * 10) / 10};desc="q=${metrics.esQueries}"`,
    `block;dur=${Math.round(metrics.blockCheckMs * 10) / 10}`,
  ].join(", ");
  headers.set("Server-Timing", summary);
}
