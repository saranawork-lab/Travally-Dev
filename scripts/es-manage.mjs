#!/usr/bin/env node
/**
 * Elasticsearch index initialization, bulk reindexing, and outbox sync script.
 * Usage:
 *   node --env-file=.env scripts/es-manage.mjs --init
 *   node --env-file=.env scripts/es-manage.mjs --reindex
 *   node --env-file=.env scripts/es-manage.mjs --sync
 *
 * Non-destructive to MongoDB.
 */
import { MongoClient, ObjectId } from "mongodb";
import { Client as EsClient } from "@elastic/elasticsearch";

const mode = process.argv.includes("--reindex")
  ? "reindex"
  : process.argv.includes("--sync")
  ? "sync"
  : "init";

const esUrl = (process.env.ELASTICSEARCH_URL || "").trim();
const esApiKey = (process.env.ELASTICSEARCH_API_KEY || "").trim();
const prefix = (process.env.ELASTICSEARCH_INDEX_PREFIX || "travally").trim();
const mongoUri = process.env.DATABASE_URL || process.env.MONGODB_URI || "";

if (!esUrl) {
  console.error("ERROR: ELASTICSEARCH_URL is empty. Configure it in .env before running this script.");
  process.exit(1);
}
if (!mongoUri) {
  console.error("ERROR: DATABASE_URL / MONGODB_URI is empty.");
  process.exit(1);
}

const es = new EsClient({
  node: esUrl,
  requestTimeout: 10000,
  ...(esApiKey ? { auth: { apiKey: esApiKey } } : {}),
});

const INDEX_SPECS = [
  {
    index: `${prefix}-users-v1`,
    alias: `${prefix}-users`,
    mappings: {
      properties: {
        userId: { type: "keyword" },
        displayName: { type: "text", fields: { keyword: { type: "keyword", ignore_above: 256 }, suggest: { type: "search_as_you_type" } } },
        bio: { type: "text" },
        city: { type: "text", fields: { keyword: { type: "keyword", ignore_above: 256 } } },
        country: { type: "keyword" },
        interests: { type: "text", fields: { keyword: { type: "keyword", ignore_above: 256 } } },
        preferredActivities: { type: "keyword" },
        gender: { type: "keyword" },
        age: { type: "integer" },
        isVerified: { type: "boolean" },
        discoveryVisible: { type: "boolean" },
        location: { type: "geo_point" },
        updatedAt: { type: "date" },
        syncVersion: { type: "long" },
      },
    },
  },
  {
    index: `${prefix}-activities-v1`,
    alias: `${prefix}-activities`,
    mappings: {
      properties: {
        activityId: { type: "keyword" },
        organizerId: { type: "keyword" },
        title: { type: "text", fields: { keyword: { type: "keyword", ignore_above: 256 }, suggest: { type: "search_as_you_type" } } },
        description: { type: "text" },
        category: { type: "keyword" },
        locationName: { type: "text", fields: { keyword: { type: "keyword", ignore_above: 256 }, suggest: { type: "search_as_you_type" } } },
        meetingPointVenue: { type: "text" },
        date: { type: "date" },
        status: { type: "keyword" },
        genderPreference: { type: "keyword" },
        maxParticipants: { type: "integer" },
        currentAcceptedCount: { type: "integer" },
        location: { type: "geo_point" },
        updatedAt: { type: "date" },
        syncVersion: { type: "long" },
      },
    },
  },
  {
    index: `${prefix}-travel-plans-v1`,
    alias: `${prefix}-travel-plans`,
    mappings: {
      properties: {
        travelPlanId: { type: "keyword" },
        organizerId: { type: "keyword" },
        destination: { type: "text", fields: { keyword: { type: "keyword", ignore_above: 256 }, suggest: { type: "search_as_you_type" } } },
        departureCity: { type: "text", fields: { keyword: { type: "keyword", ignore_above: 256 } } },
        travelStyle: { type: "keyword" },
        interests: { type: "text", fields: { keyword: { type: "keyword", ignore_above: 256 } } },
        plannedAttractions: { type: "text" },
        budgetMin: { type: "float" },
        budgetMax: { type: "float" },
        startDate: { type: "date" },
        endDate: { type: "date" },
        status: { type: "keyword" },
        groupSizeMax: { type: "integer" },
        currentAcceptedCount: { type: "integer" },
        location: { type: "geo_point" },
        updatedAt: { type: "date" },
        syncVersion: { type: "long" },
      },
    },
  },
];

function safeJson(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

async function ensureIndexes() {
  for (const spec of INDEX_SPECS) {
    const exists = await es.indices.exists({ index: spec.index });
    if (!exists) {
      await es.indices.create({
        index: spec.index,
        mappings: spec.mappings,
        aliases: { [spec.alias]: {} },
      });
      console.log(`[+] Created index ${spec.index} (alias: ${spec.alias})`);
    } else {
      console.log(`[=] Index ${spec.index} already exists`);
    }
  }
}

async function reindexAll(db) {
  await ensureIndexes();
  const version = Date.now();
  const [profiles, activities, travelPlans] = await Promise.all([
    db.collection("Profile").find({}).toArray(),
    db.collection("Activity").find({}).toArray(),
    db.collection("TravelPlan").find({}).toArray(),
  ]);

  const ops = [];
  for (const p of profiles) {
    const uid = p.userId?.toString();
    if (!uid) continue;
    ops.push({ index: { _index: `${prefix}-users`, _id: uid, version, version_type: "external_gte" } });
    ops.push({
      userId: uid,
      displayName: p.displayName || "",
      bio: p.bio || "",
      city: p.city || "",
      country: p.country || "",
      interests: safeJson(p.interests, []),
      preferredActivities: safeJson(p.preferredActivities, []),
      gender: p.gender || null,
      age: p.age ?? null,
      isVerified: Boolean(p.isVerified),
      discoveryVisible: p.discoveryVisible !== false,
      updatedAt: (p.updatedAt || new Date()).toISOString(),
      syncVersion: version,
    });
  }

  for (const a of activities) {
    const aid = a._id.toString();
    ops.push({ index: { _index: `${prefix}-activities`, _id: aid, version, version_type: "external_gte" } });
    ops.push({
      activityId: aid,
      organizerId: a.organizerId?.toString(),
      title: a.title || "",
      description: a.description || "",
      category: a.category || "OTHER",
      locationName: a.locationName || "",
      meetingPointVenue: a.meetingPointVenue || "",
      date: new Date(a.date).toISOString(),
      status: a.status || "OPEN",
      genderPreference: a.genderPreference || "ANY",
      maxParticipants: a.maxParticipants || 2,
      currentAcceptedCount: a.currentAcceptedCount || 0,
      updatedAt: new Date(a.updatedAt || Date.now()).toISOString(),
      syncVersion: version,
    });
  }

  for (const t of travelPlans) {
    const tid = t._id.toString();
    ops.push({ index: { _index: `${prefix}-travel-plans`, _id: tid, version, version_type: "external_gte" } });
    ops.push({
      travelPlanId: tid,
      organizerId: t.organizerId?.toString(),
      destination: t.destination || "",
      departureCity: t.departureCity || "",
      travelStyle: t.travelStyle || "CULTURAL",
      interests: safeJson(t.interests, []),
      plannedAttractions: safeJson(t.plannedAttractions || "[]", []),
      budgetMin: t.budgetMin ?? null,
      budgetMax: t.budgetMax ?? null,
      startDate: new Date(t.startDate).toISOString(),
      endDate: new Date(t.endDate).toISOString(),
      status: t.status || "OPEN",
      groupSizeMax: t.groupSizeMax || 3,
      currentAcceptedCount: t.currentAcceptedCount || 0,
      updatedAt: new Date(t.updatedAt || Date.now()).toISOString(),
      syncVersion: version,
    });
  }

  if (ops.length > 0) {
    const res = await es.bulk({ refresh: true, operations: ops });
    console.log(`Bulk indexed ${profiles.length} users, ${activities.length} activities, ${travelPlans.length} travel plans. Errors: ${res.errors}`);
  } else {
    console.log("No documents to index.");
  }
}

async function syncOutbox(db) {
  const events = await db
    .collection("search_outbox")
    .find({ status: { $in: ["PENDING", "FAILED"] }, attempts: { $lt: 5 } })
    .sort({ createdAt: 1 })
    .limit(200)
    .toArray();

  console.log(`Found ${events.length} pending outbox events.`);
  let processed = 0;
  for (const ev of events) {
    try {
      const alias =
        ev.entityType === "USER"
          ? `${prefix}-users`
          : ev.entityType === "ACTIVITY"
          ? `${prefix}-activities`
          : `${prefix}-travel-plans`;

      if (ev.action === "DELETE") {
        await es.delete({ index: alias, id: ev.entityId }).catch((e) => {
          if (e?.meta?.statusCode !== 404) throw e;
        });
      } else if (ObjectId.isValid(ev.entityId)) {
        const oid = new ObjectId(ev.entityId);
        if (ev.entityType === "USER") {
          const p = await db.collection("Profile").findOne({ userId: oid });
          if (p) {
            await es.index({
              index: alias,
              id: ev.entityId,
              version: ev.version,
              version_type: "external_gte",
              document: {
                userId: ev.entityId,
                displayName: p.displayName || "",
                bio: p.bio || "",
                city: p.city || "",
                country: p.country || "",
                interests: safeJson(p.interests, []),
                preferredActivities: safeJson(p.preferredActivities, []),
                gender: p.gender || null,
                age: p.age ?? null,
                isVerified: Boolean(p.isVerified),
                discoveryVisible: p.discoveryVisible !== false,
                updatedAt: new Date(p.updatedAt || Date.now()).toISOString(),
                syncVersion: ev.version,
              },
            });
          }
        } else if (ev.entityType === "ACTIVITY") {
          const a = await db.collection("Activity").findOne({ _id: oid });
          if (a) {
            await es.index({
              index: alias,
              id: ev.entityId,
              version: ev.version,
              version_type: "external_gte",
              document: {
                activityId: ev.entityId,
                organizerId: a.organizerId?.toString(),
                title: a.title || "",
                description: a.description || "",
                category: a.category || "OTHER",
                locationName: a.locationName || "",
                meetingPointVenue: a.meetingPointVenue || "",
                date: new Date(a.date).toISOString(),
                status: a.status || "OPEN",
                genderPreference: a.genderPreference || "ANY",
                maxParticipants: a.maxParticipants || 2,
                currentAcceptedCount: a.currentAcceptedCount || 0,
                updatedAt: new Date(a.updatedAt || Date.now()).toISOString(),
                syncVersion: ev.version,
              },
            });
          }
        } else if (ev.entityType === "TRAVEL_PLAN") {
          const t = await db.collection("TravelPlan").findOne({ _id: oid });
          if (t) {
            await es.index({
              index: alias,
              id: ev.entityId,
              version: ev.version,
              version_type: "external_gte",
              document: {
                travelPlanId: ev.entityId,
                organizerId: t.organizerId?.toString(),
                destination: t.destination || "",
                departureCity: t.departureCity || "",
                travelStyle: t.travelStyle || "CULTURAL",
                interests: safeJson(t.interests, []),
                plannedAttractions: safeJson(t.plannedAttractions || "[]", []),
                budgetMin: t.budgetMin ?? null,
                budgetMax: t.budgetMax ?? null,
                startDate: new Date(t.startDate).toISOString(),
                endDate: new Date(t.endDate).toISOString(),
                status: t.status || "OPEN",
                groupSizeMax: t.groupSizeMax || 3,
                currentAcceptedCount: t.currentAcceptedCount || 0,
                updatedAt: new Date(t.updatedAt || Date.now()).toISOString(),
                syncVersion: ev.version,
              },
            });
          }
        }
      }

      await db
        .collection("search_outbox")
        .updateOne({ _id: ev._id }, { $set: { status: "DONE", updatedAt: new Date() } });
      processed++;
    } catch (err) {
      await db.collection("search_outbox").updateOne(
        { _id: ev._id },
        { $set: { status: "FAILED", lastError: err.message, updatedAt: new Date() }, $inc: { attempts: 1 } }
      );
    }
  }
  console.log(`Processed ${processed}/${events.length} outbox events.`);
}

async function main() {
  if (mode === "init") {
    await ensureIndexes();
    return;
  }

  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const db = client.db("travally");
    if (mode === "reindex") await reindexAll(db);
    if (mode === "sync") await syncOutbox(db);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("Elasticsearch script failed:", err.message);
  process.exit(1);
});
