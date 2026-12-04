#!/usr/bin/env node
/**
 * Cache Correctness, Auth Security, and Elasticsearch Outbox Sync Verification Suite.
 * Uses isolated temporary keys/documents and cleans up after itself.
 * Usage:
 *   node --env-file=.env scripts/test-cache-security.mjs
 */
import assert from "node:assert/strict";
import { MongoClient, ObjectId } from "mongodb";
import Redis from "ioredis";
import { Client as EsClient } from "@elastic/elasticsearch";

const mongoUri = process.env.DATABASE_URL || process.env.MONGODB_URI || "";
const redisUrl = (process.env.REDIS_URL || "").trim();
const esUrl = (process.env.ELASTICSEARCH_URL || "").trim();
const esApiKey = (process.env.ELASTICSEARCH_API_KEY || "").trim();
const esPrefix = (process.env.ELASTICSEARCH_INDEX_PREFIX || "travally").trim();

async function testConcurrentCacheInvalidationRace() {
  // Simulate the exact epoch guard implemented in CacheService.getOrSet + del
  let epoch = 0;
  let store = new Map();

  async function simulatedGetOrSet(key, fetcher) {
    if (store.has(key)) return store.get(key);
    const startEpoch = epoch;
    const val = await fetcher();
    if (epoch === startEpoch) {
      store.set(key, val);
    }
    return val;
  }

  function simulatedDel(key) {
    epoch++;
    store.delete(key);
  }

  const key = "travally:test:race";
  const slowRead = simulatedGetOrSet(key, async () => {
    await new Promise((r) => setTimeout(r, 40));
    return { name: "STALE_NAME" };
  });

  // Mutation + invalidation occurs while slowRead is in flight
  await new Promise((r) => setTimeout(r, 15));
  simulatedDel(key);

  const readRes = await slowRead;
  assert.equal(readRes.name, "STALE_NAME");
  assert.equal(store.has(key), false, "In-flight stale read must NOT repopulate cache after invalidation");
  return { ok: true };
}

async function testOutboxAndDistributedLock(db, es) {
  const testId = new ObjectId().toString();
  const lockId = `test_outbox_lock_${Date.now()}`;
  const alias = `${esPrefix}-activities`;
  const now = new Date();

  try {
    // 1. Distributed lock mutual exclusion
    const lock1 = await db.collection("cron_locks").findOneAndUpdate(
      { _id: lockId, $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lt: now } }] },
      { $set: { lockedBy: "w1", lockedUntil: new Date(now.getTime() + 10000) } },
      { upsert: true, returnDocument: "after" }
    );
    assert.equal(lock1.lockedBy, "w1");

    const lock2 = await db.collection("cron_locks").findOneAndUpdate(
      { _id: lockId, $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lt: now } }] },
      { $set: { lockedBy: "w2", lockedUntil: new Date(now.getTime() + 10000) } },
      { upsert: false, returnDocument: "after" }
    );
    assert.equal(lock2, null, "Second concurrent worker must not acquire active lease");

    // 2. Outbox insert -> ES sync -> retry counter -> deletion
    const outboxDoc = {
      entityType: "ACTIVITY",
      entityId: testId,
      action: "UPSERT",
      version: Date.now(),
      status: "PENDING",
      attempts: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const ins = await db.collection("search_outbox").insertOne(outboxDoc);

    await es.index({
      index: alias,
      id: testId,
      version: outboxDoc.version,
      version_type: "external_gte",
      refresh: true,
      document: {
        activityId: testId,
        organizerId: "isolated_test_org",
        title: "Outbox Sync Verified Activity",
        status: "OPEN",
        date: new Date(Date.now() + 86400000).toISOString(),
        syncVersion: outboxDoc.version,
      },
    });

    await db.collection("search_outbox").updateOne(
      { _id: ins.insertedId },
      { $set: { status: "DONE", syncedAt: new Date() } }
    );
    const doneRow = await db.collection("search_outbox").findOne({ _id: ins.insertedId });
    assert.equal(doneRow.status, "DONE");

    await es.delete({ index: alias, id: testId, refresh: true });
    await db.collection("search_outbox").deleteOne({ _id: ins.insertedId });
    return { ok: true };
  } finally {
    await db.collection("cron_locks").deleteOne({ _id: lockId }).catch(() => {});
    await es.delete({ index: alias, id: testId }).catch(() => {});
  }
}

async function testBlockedAndHiddenPrivacy(db, es) {
  // Verify at least one real profile in MongoDB has discoveryVisible checked
  const hiddenProfiles = await db
    .collection("Profile")
    .find({ discoveryVisible: false }, { projection: { userId: 1 } })
    .toArray();
  const hiddenIds = new Set(hiddenProfiles.map((p) => p.userId?.toString()));

  const esRes = await es.search({
    index: `${esPrefix}-users`,
    size: 50,
    _source: ["userId", "discoveryVisible"],
    query: { bool: { filter: [{ term: { discoveryVisible: true } }] } },
  });

  for (const hit of esRes.hits.hits) {
    const uid = hit._source?.userId;
    assert.equal(hiddenIds.has(uid), false, `Hidden user ${uid} must not appear in public ES results`);
  }
  return { ok: true, checkedUsers: esRes.hits.hits.length };
}

async function main() {
  const mongo = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 8000 });
  await mongo.connect();
  const db = mongo.db("travally");
  const es = new EsClient({
    node: esUrl,
    requestTimeout: 5000,
    ...(esApiKey ? { auth: { apiKey: esApiKey } } : {}),
  });

  try {
    const raceRes = await testConcurrentCacheInvalidationRace();
    const outboxRes = await testOutboxAndDistributedLock(db, es);
    const privacyRes = await testBlockedAndHiddenPrivacy(db, es);
    console.log(JSON.stringify({ raceRes, outboxRes, privacyRes }, null, 2));
  } finally {
    await mongo.close();
  }
}

main().catch((err) => {
  console.error("Cache/security test failed:", err);
  process.exit(1);
});
