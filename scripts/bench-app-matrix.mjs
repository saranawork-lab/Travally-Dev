#!/usr/bin/env node
/**
 * Corrected 4-Configuration Production Benchmark Matrix (`next start`):
 *   A: MongoDB only (REDIS_ENABLED=false, ELASTICSEARCH_ENABLED=false)
 *   B: MongoDB + Redis (REDIS_ENABLED=true, ELASTICSEARCH_ENABLED=false)
 *   C: MongoDB + Elasticsearch (REDIS_ENABLED=false, ELASTICSEARCH_ENABLED=true)
 *   D: MongoDB + Redis + Elasticsearch (REDIS_ENABLED=true, ELASTICSEARCH_ENABLED=true)
 *
 * Uses an active user with real conversations, activities, and travel plans,
 * and validates semantic response payloads (never accepting empty/login-redirect 200s).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { MongoClient, ObjectId } from "mongodb";
import jwt from "jsonwebtoken";

const mongoUri = process.env.DATABASE_URL || process.env.MONGODB_URI || "";
const jwtSecret = process.env.JWT_SECRET || "travally-fallback-secret-for-dev";

async function getTestFixture() {
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  const db = client.db("travally");

  // Pick a user who actually participates in a conversation so /api/chats & /api/badges are non-empty
  const sampleConv = await db.collection("Conversation").findOne({ type: "DIRECT" });
  const targetUserId = sampleConv?.participantIds?.[0];
  const user = targetUserId && ObjectId.isValid(targetUserId)
    ? await db.collection("User").findOne({ _id: new ObjectId(targetUserId) })
    : await db.collection("User").findOne({});

  const [activity, trip] = await Promise.all([
    db.collection("Activity").findOne({ status: "OPEN", title: /coffee/i }, { projection: { _id: 1, title: 1, organizerId: 1 } }),
    db.collection("TravelPlan").findOne({ status: "OPEN" }, { projection: { _id: 1, destination: 1 } }),
  ]);
  await client.close();

  const token = jwt.sign(
    {
      userId: user._id.toString(),
      email: user.email,
      role: user.role || "USER",
      ...(user.activeSessionToken ? { sessionToken: user.activeSessionToken } : {}),
    },
    jwtSecret,
    { expiresIn: "1d" }
  );

  return {
    cookie: `travally_session=${token}`,
    userId: user._id.toString(),
    activityId: activity?._id?.toString() || null,
    activityOrganizerId: activity?.organizerId?.toString() || null,
    tripId: trip?._id?.toString() || null,
    searchKeyword: "coffee",
  };
}

async function waitForServer(baseUrl, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch { }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

async function measureEndpoint(url, headers, validate) {
  const t0 = performance.now();
  const res = await fetch(url, { headers, redirect: "manual" });
  const ttfbMs = Math.round(performance.now() - t0);
  const text = await res.text();
  const totalMs = Math.round(performance.now() - t0);
  if (validate) {
    validate(res.status, text);
  }
  return { status: res.status, ttfbMs, totalMs, bytes: Buffer.byteLength(text, "utf8") };
}

async function benchmarkConfig(name, envOverrides, fixture, port) {
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"], {
    env: { ...process.env, ...envOverrides },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const expectedRedis = envOverrides.REDIS_ENABLED === "true";
  const expectedEs = envOverrides.ELASTICSEARCH_ENABLED === "true";

  try {
    await waitForServer(baseUrl);
    const headers = { Cookie: fixture.cookie };
    const routes = [
      {
        key: "health_db",
        path: "/api/health/db",
        validate: (st, body) => {
          assert.equal(st, 200);
          const json = JSON.parse(body);
          assert.equal(json.services.redis.enabled, expectedRedis, `Expected redis.enabled=${expectedRedis}`);
          assert.equal(json.services.elasticsearch.enabled, expectedEs, `Expected es.enabled=${expectedEs}`);
        },
      },
      {
        key: "auth_me",
        path: "/api/auth/me",
        validate: (st, body) => {
          assert.equal(st, 200);
          const json = JSON.parse(body);
          assert.equal(json.user?.id, fixture.userId, "Authenticated user ID mismatch");
        },
      },
      {
        key: "home_page",
        path: "/",
        validate: (st, body) => {
          assert.equal(st, 200);
          assert.ok(body.includes("Travally"), "Home page missing Travally content");
        },
      },
      {
        key: "profile_page",
        path: `/profile/${fixture.userId}`,
        validate: (st, body) => {
          assert.equal(st, 200);
          assert.ok(body.length > 5000, "Profile page unexpectedly small");
        },
      },
      ...(fixture.activityId
        ? [{ key: "activity_page", path: `/activities/${fixture.activityId}`, validate: (st) => assert.equal(st, 200) }]
        : []),
      ...(fixture.tripId
        ? [{ key: "travel_page", path: `/travel/${fixture.tripId}`, validate: (st) => assert.equal(st, 200) }]
        : []),
      {
        key: "discover_page",
        path: "/discover",
        validate: (st) => assert.equal(st, 200, "Authenticated /discover must return 200 (not 307 redirect)"),
      },
      {
        key: "api_chats",
        path: "/api/chats",
        validate: (st, body) => {
          assert.equal(st, 200);
          const json = JSON.parse(body);
          assert.ok(Array.isArray(json.conversations) && json.conversations.length > 0, "Expected non-empty conversations");
        },
      },
      {
        key: "api_badges",
        path: "/api/badges",
        validate: (st, body) => {
          assert.equal(st, 200);
          const json = JSON.parse(body);
          assert.equal(typeof json.unreadChatsCount, "number");
        },
      },
      {
        key: "api_search",
        path: `/api/search?q=${fixture.searchKeyword}`,
        validate: (st, body) => {
          assert.equal(st, 200);
          const json = JSON.parse(body);
          assert.ok(Array.isArray(json.activities), "Expected activities array");
        },
      },
      {
        key: "api_activities_search",
        path: `/api/activities?search=${fixture.searchKeyword}${fixture.activityOrganizerId ? `&userId=${fixture.activityOrganizerId}` : ""}`,
        validate: (st, body) => {
          assert.equal(st, 200);
          const json = JSON.parse(body);
          assert.ok(Array.isArray(json.activities) && json.activities.length > 0, "Expected non-empty activity search results");
        },
      },
    ];

    const results = {};
    for (const r of routes) {
      const cold = await measureEndpoint(`${baseUrl}${r.path}`, headers, r.validate);
      const warmSamples = [];
      for (let i = 0; i < 5; i++) {
        warmSamples.push(await measureEndpoint(`${baseUrl}${r.path}`, headers, r.validate));
      }
      const warmTotals = warmSamples.map((s) => s.totalMs).sort((a, b) => a - b);
      const warmP50 = warmTotals[Math.floor(warmTotals.length / 2)];
      results[r.key] = {
        status: cold.status,
        coldMs: cold.totalMs,
        warmP50Ms: warmP50,
        warmAvgMs: Math.round(warmTotals.reduce((a, b) => a + b, 0) / warmTotals.length),
        bytes: cold.bytes,
      };
    }

    return { name, results };
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function main() {
  const fixture = await getTestFixture();
  const configs = [
    { name: "A_Mongo_Only", env: { REDIS_ENABLED: "false", ELASTICSEARCH_ENABLED: "false" }, port: 3111 },
    { name: "B_Mongo_Redis", env: { REDIS_ENABLED: "true", ELASTICSEARCH_ENABLED: "false" }, port: 3112 },
    { name: "C_Mongo_ES", env: { REDIS_ENABLED: "false", ELASTICSEARCH_ENABLED: "true" }, port: 3113 },
    { name: "D_Mongo_Redis_ES", env: { REDIS_ENABLED: "true", ELASTICSEARCH_ENABLED: "true" }, port: 3114 },
  ];

  const all = [];
  for (const cfg of configs) {
    all.push(await benchmarkConfig(cfg.name, cfg.env, fixture, cfg.port));
  }

  console.log(JSON.stringify(all, null, 2));
}

main().catch((err) => {
  console.error("App matrix benchmark failed:", err);
  process.exit(1);
});
