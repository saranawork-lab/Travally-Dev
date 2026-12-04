#!/usr/bin/env node
/**
 * Travally Comprehensive 3-Database Performance Benchmark
 * Measures MongoDB, Redis, and Elasticsearch cold & warm latencies (50 iterations for lightweight ops),
 * reporting min, max, avg, p50, p95, p99.
 * Uses isolated temporary Redis keys with expiration and read-only ES queries.
 */
import { MongoClient } from "mongodb";
import Redis from "ioredis";
import { Client as EsClient } from "@elastic/elasticsearch";

const mongoUri = process.env.DATABASE_URL || process.env.MONGODB_URI || "";
const redisUrl = (process.env.REDIS_URL || "").trim();
const esUrl = (process.env.ELASTICSEARCH_URL || "").trim();
const esApiKey = (process.env.ELASTICSEARCH_API_KEY || "").trim();
const esPrefix = (process.env.ELASTICSEARCH_INDEX_PREFIX || "travally").trim();

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function bench(label, fn, iterations = 50) {
  const times = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await fn(i);
    times.push(Number((performance.now() - t0).toFixed(2)));
  }
  const sorted = [...times].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    label,
    iterations,
    minMs: sorted[0],
    avgMs: Number((sum / sorted.length).toFixed(2)),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted[sorted.length - 1],
  };
}

async function benchmarkMongo() {
  if (!mongoUri) return { skipped: true };
  const t0 = performance.now();
  const client = new MongoClient(mongoUri, {
    maxPoolSize: 20,
    minPoolSize: 2,
    serverSelectionTimeoutMS: 8000,
    compressors: ["zlib"],
  });
  await client.connect();
  const coldConnectMs = Math.round(performance.now() - t0);
  const db = client.db("travally");

  // Warm up pool
  await db.command({ ping: 1 });

  const results = [
    await bench("MongoDB warm ping", () => db.command({ ping: 1 }), 50),
    await bench("MongoDB User.findOne by _id", () => db.collection("User").findOne({}, { projection: { _id: 1, email: 1 } }), 50),
    await bench("MongoDB Activity OPEN feed", () => db.collection("Activity").find({ status: "OPEN", date: { $gte: new Date(Date.now() - 86400000) } }).limit(20).toArray(), 30),
    await bench("MongoDB community_posts latest 20", () => db.collection("community_posts").find({}).sort({ createdAt: -1 }).limit(20).toArray(), 30),
    await bench("MongoDB Conversation DIRECT lookup", () => db.collection("Conversation").find({ type: "DIRECT" }).sort({ updatedAt: -1 }).limit(10).toArray(), 30),
  ];

  await client.close();
  return { coldConnectMs, benchmarks: results };
}

async function benchmarkRedis() {
  if (!redisUrl) return { skipped: true, reason: "REDIS_URL not set" };
  const t0 = performance.now();
  const redis = new Redis(redisUrl, {
    connectTimeout: 5000,
    commandTimeout: 3000,
    lazyConnect: true,
    keepAlive: 30000,
    ...(redisUrl.startsWith("rediss://") ? { tls: { rejectUnauthorized: true } } : {}),
  });
  await redis.connect();
  const coldConnectMs = Math.round(performance.now() - t0);

  const benchKey = `travally:bench:kv:${Date.now()}`;
  const benchHash = `travally:bench:hash:${Date.now()}`;
  const missKey = `travally:bench:miss:${Date.now()}`;

  // Warm up
  await redis.ping();
  await redis.set(benchKey, JSON.stringify({ ok: true, ts: Date.now() }), "EX", 60);
  await redis.hset(benchHash, "conv1", "2", "conv2", "1");
  await redis.expire(benchHash, 60);

  const results = [
    await bench("Redis warm PING", () => redis.ping(), 50),
    await bench("Redis SET (TTL 60s)", (i) => redis.set(benchKey, `val_${i}`, "EX", 60), 50),
    await bench("Redis GET (cache hit)", () => redis.get(benchKey), 50),
    await bench("Redis GET (cache miss)", () => redis.get(missKey), 50),
    await bench("Redis HSET + HGETALL", async (i) => {
      const p = redis.pipeline();
      p.hset(benchHash, "conv1", String(i));
      p.hgetall(benchHash);
      await p.exec();
    }, 50),
    await bench("Redis HINCRBY unread counter", () => redis.hincrby(benchHash, "conv1", 1), 50),
  ];

  await redis.del(benchKey, benchHash).catch(() => {});
  redis.disconnect();
  return { coldConnectMs, benchmarks: results };
}

async function benchmarkElasticsearch() {
  if (!esUrl) return { skipped: true, reason: "ELASTICSEARCH_URL not set" };
  const es = new EsClient({
    node: esUrl,
    requestTimeout: 5000,
    ...(esApiKey ? { auth: { apiKey: esApiKey } } : {}),
  });

  const t0 = performance.now();
  await es.ping();
  const coldConnectMs = Math.round(performance.now() - t0);

  const results = [
    await bench("ES warm ping", () => es.ping(), 50),
    await bench("ES full-text Activity search", () => es.search({
      index: `${esPrefix}-activities`,
      size: 20,
      query: { multi_match: { query: "coffee walk", fields: ["title^3", "locationName^2", "description"], fuzziness: "AUTO" } },
    }), 30),
    await bench("ES filtered Activity search", () => es.search({
      index: `${esPrefix}-activities`,
      size: 20,
      query: { bool: { filter: [{ term: { status: "OPEN" } }] } },
    }), 30),
    await bench("ES Profile search", () => es.search({
      index: `${esPrefix}-users`,
      size: 20,
      query: { bool: { must: [{ multi_match: { query: "travel", fields: ["displayName^3", "city^2", "interests^2", "bio"], fuzziness: "AUTO" } }], filter: [{ term: { discoveryVisible: true } }] } },
    }), 30),
    await bench("ES TravelPlan search", () => es.search({
      index: `${esPrefix}-travel-plans`,
      size: 20,
      query: { bool: { must: [{ multi_match: { query: "goa", fields: ["destination^3", "departureCity^2", "interests"], fuzziness: "AUTO" } }], filter: [{ term: { status: "OPEN" } }] } },
    }), 30),
  ];

  return { coldConnectMs, benchmarks: results };
}

async function main() {
  const [mongodb, redis, elasticsearch] = await Promise.all([
    benchmarkMongo(),
    benchmarkRedis(),
    benchmarkElasticsearch(),
  ]);
  console.log(JSON.stringify({ mongodb, redis, elasticsearch }, null, 2));
}

main().catch((err) => {
  console.error("Benchmark failed:", err.message);
  process.exit(1);
});
