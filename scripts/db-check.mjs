#!/usr/bin/env node
/**
 * Connectivity verification script for MongoDB, Redis, and Elasticsearch.
 * Usage:
 *   node --env-file=.env scripts/db-check.mjs [--target=all|mongo|redis|elasticsearch]
 */
import { MongoClient } from "mongodb";
import Redis from "ioredis";
import { Client as EsClient } from "@elastic/elasticsearch";

const targetArg = process.argv.find((a) => a.startsWith("--target="));
const target = targetArg ? targetArg.split("=")[1] : "all";

async function checkMongo() {
  const uri = process.env.DATABASE_URL || process.env.MONGODB_URI;
  if (!uri) return { ok: false, error: "DATABASE_URL / MONGODB_URI not set" };
  const t0 = Date.now();
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
  try {
    await client.connect();
    const connectMs = Date.now() - t0;
    const t1 = Date.now();
    await client.db("travally").command({ ping: 1 });
    return { ok: true, connectMs, pingMs: Date.now() - t1 };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    await client.close().catch(() => {});
  }
}

async function checkRedis() {
  const enabled = (process.env.REDIS_ENABLED || "false").toLowerCase() === "true";
  const url = (process.env.REDIS_URL || "").trim();
  if (!enabled && target === "all") return { ok: true, status: "disabled" };
  if (!url) return { ok: false, status: enabled ? "misconfigured" : "disabled", error: "REDIS_URL is empty" };

  const t0 = Date.now();
  const redis = new Redis(url, {
    connectTimeout: 3000,
    commandTimeout: 2000,
    maxRetriesPerRequest: 1,
    lazyConnect: true,
    ...(url.startsWith("rediss://") ? { tls: { rejectUnauthorized: true } } : {}),
  });
  try {
    await redis.connect();
    const pong = await redis.ping();
    return { ok: pong === "PONG", status: "connected", latencyMs: Date.now() - t0 };
  } catch (err) {
    return { ok: false, status: "error", error: err.message };
  } finally {
    redis.disconnect();
  }
}

async function checkEs() {
  const enabled = (process.env.ELASTICSEARCH_ENABLED || "false").toLowerCase() === "true";
  const node = (process.env.ELASTICSEARCH_URL || "").trim();
  const apiKey = (process.env.ELASTICSEARCH_API_KEY || "").trim();
  if (!enabled && target === "all") return { ok: true, status: "disabled" };
  if (!node) return { ok: false, status: enabled ? "misconfigured" : "disabled", error: "ELASTICSEARCH_URL is empty" };

  const t0 = Date.now();
  const es = new EsClient({
    node,
    requestTimeout: 5000,
    ...(apiKey ? { auth: { apiKey } } : {}),
  });
  try {
    const alive = await es.ping();
    return { ok: Boolean(alive), status: "connected", latencyMs: Date.now() - t0 };
  } catch (err) {
    return { ok: false, status: "error", error: err.message };
  }
}

async function main() {
  const results = {};
  if (target === "all" || target === "mongo") results.mongodb = await checkMongo();
  if (target === "all" || target === "redis") results.redis = await checkRedis();
  if (target === "all" || target === "elasticsearch") results.elasticsearch = await checkEs();

  console.log(JSON.stringify(results, null, 2));
  const anyFailed = Object.values(results).some((r) => !r.ok);
  if (anyFailed) process.exit(1);
}

main();
