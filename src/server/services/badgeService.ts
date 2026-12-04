import db from "@/lib/db";
import { getDb } from "@/lib/mongo";
import { ensureRedisConnected, getRedisClient, REDIS_KEYS } from "@/lib/redis";
import { CacheService } from "./cacheService";
import { ObjectId } from "mongodb";

export interface BadgeCounts {
  unreadChatsCount: number;
  totalUnreadMessages: number;
  pendingRequestsCount: number;
}

const UNREAD_HASH_KEY = (userId: string) => `travally:unread:map:${userId}`;
const UNREAD_INIT_KEY = (userId: string) => `travally:unread:init:${userId}`;
const UNREAD_INIT_TTL_SECONDS = 3600; // Reconcile at most once per hour if evicted

async function getUserConversationIds(userId: string): Promise<string[]> {
  const [participations, organizedActivities, organizedTrips, mongoDirectDocs] = await Promise.all([
    db.participant.findMany({
      where: { userId },
      select: { activityId: true, travelPlanId: true },
    }),
    db.activity.findMany({
      where: { organizerId: userId },
      select: { id: true },
    }),
    db.travelPlan.findMany({
      where: { organizerId: userId },
      select: { id: true },
    }),
    (async () => {
      try {
        const mongo = await getDb();
        return await mongo
          .collection("Conversation")
          .find(
            { type: "DIRECT", participantIds: userId, deletedBy: { $ne: userId } },
            { projection: { _id: 1 } }
          )
          .toArray();
      } catch {
        return [];
      }
    })(),
  ]);

  const allActivityIds = Array.from(
    new Set([
      ...participations.map((p) => p.activityId).filter((x): x is string => Boolean(x)),
      ...organizedActivities.map((a) => a.id),
    ])
  );
  const allTravelPlanIds = Array.from(
    new Set([
      ...participations.map((p) => p.travelPlanId).filter((x): x is string => Boolean(x)),
      ...organizedTrips.map((t) => t.id),
    ])
  );
  const directConvIds = mongoDirectDocs.map((d: any) => d._id.toString());

  const orFilters: any[] = [];
  if (allActivityIds.length > 0) orFilters.push({ activityId: { in: allActivityIds } });
  if (allTravelPlanIds.length > 0) orFilters.push({ travelPlanId: { in: allTravelPlanIds } });
  if (directConvIds.length > 0) orFilters.push({ id: { in: directConvIds } });

  if (orFilters.length === 0) return [];

  const convs = await db.conversation.findMany({
    where: { OR: orFilters },
    select: { id: true },
  });

  return convs.map((c) => c.id);
}

export const BadgeService = {
  /**
   * Reconciles per-conversation unread counts from MongoDB using indexed aggregation.
   * Only scans messages in the user's conversations where senderId != userId and userId is not in readBy.
   */
  async reconcileUserUnreadCounts(userId: string): Promise<Record<string, number>> {
    const convIds = await getUserConversationIds(userId);
    const countsByConv: Record<string, number> = {};

    if (convIds.length > 0) {
      try {
        const mongo = await getDb();
        const convObjectIds = convIds
          .filter((id) => ObjectId.isValid(id))
          .map((id) => new ObjectId(id));
        const userObjectId = ObjectId.isValid(userId) ? new ObjectId(userId) : null;

        if (convObjectIds.length > 0 && userObjectId) {
          const agg = await mongo
            .collection("Message")
            .aggregate([
              {
                $match: {
                  conversationId: { $in: convObjectIds },
                  senderId: { $ne: userObjectId },
                  readBy: { $not: { $regex: userId } },
                },
              },
              {
                $group: {
                  _id: "$conversationId",
                  unread: { $sum: 1 },
                },
              },
            ])
            .toArray();

          for (const row of agg) {
            countsByConv[row._id.toString()] = row.unread;
          }
        }
      } catch (err) {
        console.warn("[BadgeService] Aggregation reconciliation failed, falling back:", err);
      }
    }

    // Store reconciled counts in Redis Hash
    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        const hashKey = UNREAD_HASH_KEY(userId);
        const initKey = UNREAD_INIT_KEY(userId);
        const pipeline = redis.pipeline();
        pipeline.del(hashKey);
        if (Object.keys(countsByConv).length > 0) {
          const args: Record<string, string> = {};
          for (const [cid, count] of Object.entries(countsByConv)) {
            args[cid] = String(count);
          }
          pipeline.hset(hashKey, args);
        } else {
          pipeline.hset(hashKey, "__empty", "0");
        }
        pipeline.expire(hashKey, UNREAD_INIT_TTL_SECONDS + 300);
        pipeline.set(initKey, "1", "EX", UNREAD_INIT_TTL_SECONDS);
        await pipeline.exec();
      } catch {
        // Ignore Redis write error
      }
    }

    return countsByConv;
  },

  /**
   * Returns per-conversation unread map for a user (from Redis if initialized, else reconciles).
   */
  async getUnreadMap(userId: string): Promise<Record<string, number>> {
    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        const [isInit, rawMap] = await Promise.all([
          redis.get(UNREAD_INIT_KEY(userId)),
          redis.hgetall(UNREAD_HASH_KEY(userId)),
        ]);

        if (isInit === "1") {
          const result: Record<string, number> = {};
          for (const [k, v] of Object.entries(rawMap)) {
            if (k === "__empty") continue;
            const n = parseInt(v, 10);
            if (n > 0) result[k] = n;
          }
          return result;
        }
      } catch {
        // Fall through to MongoDB reconciliation
      }
    }

    return this.reconcileUserUnreadCounts(userId);
  },

  /**
   * Atomically increments unread counters for recipients when a message is created.
   * Uses messageId idempotency key so retries never double-count.
   */
  async incrementUnread(
    recipientUserIds: string[],
    conversationId: string,
    messageId?: string
  ): Promise<void> {
    if (!recipientUserIds.length) return;

    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        if (messageId) {
          const idem = await redis.set(`travally:msg_idem:${messageId}`, "1", "EX", 300, "NX");
          if (idem !== "OK") return; // Duplicate retry
        }

        const pipeline = redis.pipeline();
        for (const uid of recipientUserIds) {
          pipeline.hincrby(UNREAD_HASH_KEY(uid), conversationId, 1);
          pipeline.del(REDIS_KEYS.chatsList(uid));
        }
        await pipeline.exec();
      } catch {
        // Non-blocking
      }
    }
  },

  /**
   * Marks a conversation as read in Redis for a user.
   */
  async markConversationRead(userId: string, conversationId: string): Promise<void> {
    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        const pipeline = redis.pipeline();
        pipeline.hset(UNREAD_HASH_KEY(userId), conversationId, "0");
        pipeline.del(REDIS_KEYS.chatsList(userId));
        await pipeline.exec();
      } catch {
        // Non-blocking
      }
    }
  },

  /**
   * Fast badge summary for /api/badges.
   */
  async getBadges(userId: string, viewedAtStr?: string | null): Promise<BadgeCounts> {
    const cacheKey = `travally:badges:${userId}:${viewedAtStr || "none"}`;
    const { data } = await CacheService.getOrSet<BadgeCounts>(cacheKey, 15, async () => {
      const viewedAt = viewedAtStr ? new Date(viewedAtStr) : null;
      const validViewedAt = viewedAt && !isNaN(viewedAt.getTime()) ? viewedAt : null;

      const [unreadMap, pendingRequestsCount] = await Promise.all([
        this.getUnreadMap(userId),
        db.joinRequest.count({
          where: {
            status: "PENDING",
            OR: [
              { activity: { organizerId: userId } },
              { travelPlan: { organizerId: userId } },
            ],
            ...(validViewedAt ? { createdAt: { gt: validViewedAt } } : {}),
          },
        }),
      ]);

      let unreadChatsCount = 0;
      let totalUnreadMessages = 0;
      for (const count of Object.values(unreadMap)) {
        if (count > 0) {
          unreadChatsCount++;
          totalUnreadMessages += count;
        }
      }

      return {
        unreadChatsCount,
        totalUnreadMessages,
        pendingRequestsCount,
      };
    });

    return data;
  },

  async invalidateUserBadges(userId: string): Promise<void> {
    await CacheService.delPattern(`travally:badges:${userId}:*`);
  },
};
