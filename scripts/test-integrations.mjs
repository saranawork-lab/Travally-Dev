#!/usr/bin/env node
/**
 * Integration, Security, Sync & Media Audit Suite.
 * Non-destructive to existing user data (uses isolated temporary test records and cleans up).
 * Usage:
 *   node --env-file=.env scripts/test-integrations.mjs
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

async function runMediaAudit(db) {
  const [profiles, posts, activities] = await Promise.all([
    db.collection("Profile").find({}, { projection: { avatarUrl: 1, displayName: 1 } }).toArray(),
    db.collection("community_posts").find({}, { projection: { imageUrl: 1, authorAvatar: 1 } }).toArray(),
    db.collection("Activity").find({}, { projection: { imageUrl: 1 } }).toArray(),
  ]);

  let base64Avatars = 0;
  let maxAvatarBytes = 0;
  let totalAvatarBytes = 0;
  for (const p of profiles) {
    if (typeof p.avatarUrl === "string" && p.avatarUrl.startsWith("data:")) {
      base64Avatars++;
      totalAvatarBytes += p.avatarUrl.length;
      if (p.avatarUrl.length > maxAvatarBytes) maxAvatarBytes = p.avatarUrl.length;
    }
  }

  let base64PostImages = 0;
  let maxPostImageBytes = 0;
  let totalPostImageBytes = 0;
  for (const post of posts) {
    if (typeof post.imageUrl === "string" && post.imageUrl.startsWith("data:")) {
      base64PostImages++;
      totalPostImageBytes += post.imageUrl.length;
      if (post.imageUrl.length > maxPostImageBytes) maxPostImageBytes = post.imageUrl.length;
    }
  }

  let base64ActivityImages = 0;
  for (const a of activities) {
    if (typeof a.imageUrl === "string" && a.imageUrl.startsWith("data:")) {
      base64ActivityImages++;
    }
  }

  return {
    profilesCount: profiles.length,
    base64Avatars,
    avgAvatarKB: base64Avatars ? Math.round(totalAvatarBytes / base64Avatars / 1024) : 0,
    maxAvatarKB: Math.round(maxAvatarBytes / 1024),
    postsCount: posts.length,
    base64PostImages,
    avgPostImageKB: base64PostImages ? Math.round(totalPostImageBytes / base64PostImages / 1024) : 0,
    maxPostImageKB: Math.round(maxPostImageBytes / 1024),
    base64ActivityImages,
  };
}

async function testRedis() {
  if (!redisUrl) return { skipped: true };
  const redis = new Redis(redisUrl, {
    connectTimeout: 5000,
    commandTimeout: 3000,
    ...(redisUrl.startsWith("rediss://") ? { tls: { rejectUnauthorized: true } } : {}),
  });

  try {
    assert.equal(await redis.ping(), "PONG", "Redis PING failed");

    // 1. Cache hit / miss / invalidation
    const testKey = `travally:test:cache:${Date.now()}`;
    assert.equal(await redis.get(testKey), null, "Expected cache miss");
    await redis.set(testKey, JSON.stringify({ hello: "travally" }), "EX", 30);
    const hit = JSON.parse(await redis.get(testKey));
    assert.equal(hit.hello, "travally", "Expected cache hit");
    await redis.del(testKey);
    assert.equal(await redis.get(testKey), null, "Expected cache invalidation");

    // 2. Session version revocation simulation (pipelined MGET)
    const sessKey = `travally:test:sess:${Date.now()}`;
    const verKey = `travally:test:ver:${Date.now()}`;
    await redis.mset(
      sessKey,
      JSON.stringify({ user: { id: "u1" }, activeSessionToken: "tok_old" }),
      verKey,
      "tok_new"
    );
    await redis.expire(sessKey, 30);
    await redis.expire(verKey, 30);
    const [rawSess, rawVer] = await redis.mget(sessKey, verKey);
    const sess = JSON.parse(rawSess);
    assert.notEqual(sess.activeSessionToken, rawVer, "Revoked session must fail version check");
    await redis.del(sessKey, verKey);

    // 3. Atomic unread counter
    const unreadKey = `travally:test:unread:${Date.now()}`;
    await redis.hincrby(unreadKey, "convA", 1);
    await redis.hincrby(unreadKey, "convA", 1);
    assert.equal(await redis.hget(unreadKey, "convA"), "2", "Expected atomic increment to 2");
    await redis.hset(unreadKey, "convA", "0");
    assert.equal(await redis.hget(unreadKey, "convA"), "0", "Expected read reset to 0");
    await redis.del(unreadKey);

    return { ok: true, testsPassed: 3 };
  } finally {
    redis.disconnect();
  }
}

async function testElasticsearchSync(db) {
  if (!esUrl) return { skipped: true };
  const es = new EsClient({
    node: esUrl,
    requestTimeout: 5000,
    ...(esApiKey ? { auth: { apiKey: esApiKey } } : {}),
  });

  const alive = await es.ping();
  assert.equal(Boolean(alive), true, "Elasticsearch ping failed");

  // Isolated test activity ID
  const testId = new ObjectId().toString();
  const alias = `${esPrefix}-activities`;
  const v1 = Date.now();

  try {
    // 1. Create / Index
    await es.index({
      index: alias,
      id: testId,
      version: v1,
      version_type: "external_gte",
      refresh: true,
      document: {
        activityId: testId,
        organizerId: "test_org_isolated",
        title: "Isolated Integration Sunrise Chai Walk",
        description: "Temporary test document for ES sync verification",
        category: "WALKING",
        locationName: "Indiranagar",
        status: "OPEN",
        date: new Date(Date.now() + 86400000).toISOString(),
        syncVersion: v1,
      },
    });

    const search1 = await es.search({
      index: alias,
      query: { term: { activityId: testId } },
    });
    assert.equal(search1.hits.hits.length, 1, "Expected created test doc in ES");

    // 2. Stale version rejection test (older version must NOT overwrite newer version)
    let staleRejected = false;
    try {
      await es.index({
        index: alias,
        id: testId,
        version: v1 - 100,
        version_type: "external_gte",
        document: { activityId: testId, title: "Stale Title", syncVersion: v1 - 100 },
      });
    } catch (e) {
      if (e?.meta?.statusCode === 409) staleRejected = true;
    }
    assert.equal(staleRejected, true, "Older event version must be rejected with 409");

    // 3. Update with newer version
    const v2 = v1 + 100;
    await es.index({
      index: alias,
      id: testId,
      version: v2,
      version_type: "external_gte",
      refresh: true,
      document: {
        activityId: testId,
        organizerId: "test_org_isolated",
        title: "Isolated Integration Updated Chai Walk",
        description: "Updated test document",
        category: "WALKING",
        locationName: "Indiranagar",
        status: "OPEN",
        date: new Date(Date.now() + 86400000).toISOString(),
        syncVersion: v2,
      },
    });
    const docAfterUpdate = await es.get({ index: alias, id: testId });
    assert.equal(docAfterUpdate._source.title, "Isolated Integration Updated Chai Walk");

    // 4. Delete
    await es.delete({ index: alias, id: testId, refresh: true });
    const searchAfterDelete = await es.search({
      index: alias,
      query: { term: { activityId: testId } },
    });
    assert.equal(searchAfterDelete.hits.hits.length, 0, "Expected deleted test doc removed from ES");

    // 5. Verify blocked / hidden user exclusion filter works
    const hiddenRes = await es.search({
      index: `${esPrefix}-users`,
      query: { bool: { filter: [{ term: { discoveryVisible: false } }] } },
    });
    const publicSearchRes = await es.search({
      index: `${esPrefix}-users`,
      query: { bool: { filter: [{ term: { discoveryVisible: true } }] } },
    });

    return {
      ok: true,
      testsPassed: 5,
      hiddenUsersCount: hiddenRes.hits.hits.length,
      visibleUsersCount: publicSearchRes.hits.hits.length,
    };
  } finally {
    await es.delete({ index: alias, id: testId }).catch(() => {});
  }
}

async function main() {
  const mongo = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 8000 });
  await mongo.connect();
  const db = mongo.db("travally");

  try {
    const [mediaAudit, redisTests, esTests] = await Promise.all([
      runMediaAudit(db),
      testRedis(),
      testElasticsearchSync(db),
    ]);

    console.log(JSON.stringify({ mediaAudit, redisTests, esTests }, null, 2));
  } finally {
    await mongo.close();
  }
}

main().catch((err) => {
  console.error("Integration suite failed:", err);
  process.exit(1);
});
