#!/usr/bin/env node
/**
 * Reconciles unread message counters in Redis from MongoDB Message/Conversation collections.
 * Usage:
 *   node --env-file=.env scripts/redis-reconcile.mjs
 */
import { MongoClient, ObjectId } from "mongodb";
import Redis from "ioredis";

const mongoUri = process.env.DATABASE_URL || process.env.MONGODB_URI || "";
const redisUrl = (process.env.REDIS_URL || "").trim();

if (!mongoUri || !redisUrl) {
  console.error("ERROR: Both MongoDB URI and REDIS_URL must be configured to reconcile Redis unread counters.");
  process.exit(1);
}

async function main() {
  const mongoClient = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 8000 });
  const redis = new Redis(redisUrl, {
    connectTimeout: 3000,
    commandTimeout: 3000,
    ...(redisUrl.startsWith("rediss://") ? { tls: { rejectUnauthorized: true } } : {}),
  });

  try {
    await mongoClient.connect();
    const db = mongoClient.db("travally");
    const users = await db.collection("User").find({}, { projection: { _id: 1 } }).toArray();

    let updated = 0;
    for (const u of users) {
      const uid = u._id.toString();
      const [participations, orgActs, orgTrips, directConvs] = await Promise.all([
        db.collection("Participant").find({ userId: u._id }, { projection: { activityId: 1, travelPlanId: 1 } }).toArray(),
        db.collection("Activity").find({ organizerId: u._id }, { projection: { _id: 1 } }).toArray(),
        db.collection("TravelPlan").find({ organizerId: u._id }, { projection: { _id: 1 } }).toArray(),
        db.collection("Conversation").find({ type: "DIRECT", participantIds: uid, deletedBy: { $ne: uid } }, { projection: { _id: 1 } }).toArray(),
      ]);

      const actIds = [...new Set([...participations.map((p) => p.activityId).filter(Boolean), ...orgActs.map((a) => a._id)])];
      const tripIds = [...new Set([...participations.map((p) => p.travelPlanId).filter(Boolean), ...orgTrips.map((t) => t._id)])];

      const or = [];
      if (actIds.length) or.push({ activityId: { $in: actIds } });
      if (tripIds.length) or.push({ travelPlanId: { $in: tripIds } });
      if (directConvs.length) or.push({ _id: { $in: directConvs.map((d) => d._id) } });

      const counts = {};
      if (or.length > 0) {
        const convs = await db.collection("Conversation").find({ $or: or }, { projection: { _id: 1 } }).toArray();
        const convIds = convs.map((c) => c._id);
        if (convIds.length > 0) {
          const agg = await db
            .collection("Message")
            .aggregate([
              { $match: { conversationId: { $in: convIds }, senderId: { $ne: u._id }, readBy: { $not: { $regex: uid } } } },
              { $group: { _id: "$conversationId", unread: { $sum: 1 } } },
            ])
            .toArray();
          for (const row of agg) {
            counts[row._id.toString()] = row.unread;
          }
        }
      }

      const hashKey = `travally:unread:map:${uid}`;
      const initKey = `travally:unread:init:${uid}`;
      const pipeline = redis.pipeline();
      pipeline.del(hashKey);
      if (Object.keys(counts).length > 0) {
        const strMap = {};
        for (const [k, v] of Object.entries(counts)) strMap[k] = String(v);
        pipeline.hset(hashKey, strMap);
      } else {
        pipeline.hset(hashKey, "__empty", "0");
      }
      pipeline.expire(hashKey, 3900);
      pipeline.set(initKey, "1", "EX", 3600);
      await pipeline.exec();
      updated++;
    }

    console.log(`Reconciled unread counters for ${updated} users.`);
  } finally {
    await mongoClient.close();
    redis.disconnect();
  }
}

main().catch((err) => {
  console.error("Redis reconciliation failed:", err.message);
  process.exit(1);
});
