import { getDb } from "@/lib/mongo";
import { ensureRedisConnected, getRedisClient, REDIS_KEYS } from "@/lib/redis";

interface PresenceData {
  lastSeen: number;
  isOnline: boolean;
}

const PRESENCE_TTL_SECONDS = 60;
const PRESENCE_ONLINE_WINDOW_MS = 50_000;
const PRESENCE_WRITE_THROTTLE_MS = 25_000;
const globalMemoryPresence = new Map<string, PresenceData>();

export const PresenceService = {
  async updatePresence(userId: string, isOnline: boolean = true): Promise<void> {
    if (!userId) return;
    const now = Date.now();
    const prev = globalMemoryPresence.get(userId);
    if (prev && prev.isOnline === isOnline && now - prev.lastSeen < PRESENCE_WRITE_THROTTLE_MS) {
      return;
    }
    const payload: PresenceData = { lastSeen: now, isOnline };
    globalMemoryPresence.set(userId, payload);

    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        await redis.set(REDIS_KEYS.presence(userId), JSON.stringify(payload), "EX", PRESENCE_TTL_SECONDS);
      } catch {
        // Non-blocking fallback
      }
    }

    // Persist asynchronously to MongoDB (indexed on userId)
    try {
      const mongo = await getDb();
      mongo
        .collection("user_presence")
        .updateOne(
          { userId },
          {
            $set: {
              userId,
              lastSeenAt: new Date(now).toISOString(),
              isOnline,
              updatedAt: now,
            },
          },
          { upsert: true }
        )
        .catch(() => {});
    } catch {
      // Ignore background persistence errors
    }
  },

  async getPresence(userId: string): Promise<{ isOnline: boolean; lastSeenAt: string | null }> {
    if (!userId) return { isOnline: false, lastSeenAt: null };
    const now = Date.now();

    // 1. Check Redis first for cross-instance accuracy
    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        const raw = await redis.get(REDIS_KEYS.presence(userId));
        if (raw) {
          const parsed = JSON.parse(raw) as PresenceData;
          const isOnline = parsed.isOnline && now - parsed.lastSeen < PRESENCE_ONLINE_WINDOW_MS;
          globalMemoryPresence.set(userId, parsed);
          return { isOnline, lastSeenAt: new Date(parsed.lastSeen).toISOString() };
        }
      } catch {
        // Fallback to memory / MongoDB
      }
    }

    // 2. Local memory cache
    const mem = globalMemoryPresence.get(userId);
    if (mem) {
      const isOnline = mem.isOnline && now - mem.lastSeen < PRESENCE_ONLINE_WINDOW_MS;
      return { isOnline, lastSeenAt: new Date(mem.lastSeen).toISOString() };
    }

    // 3. MongoDB indexed lookup on user_presence
    try {
      const mongo = await getDb();
      const doc = await mongo.collection("user_presence").findOne({ userId });
      if (doc?.lastSeenAt) {
        const lastSeenMs = new Date(doc.lastSeenAt).getTime();
        const isOnline = doc.isOnline !== false && now - lastSeenMs < PRESENCE_ONLINE_WINDOW_MS;
        globalMemoryPresence.set(userId, { lastSeen: lastSeenMs, isOnline });
        return { isOnline, lastSeenAt: doc.lastSeenAt };
      }

      const { ObjectId } = await import("mongodb");
      if (ObjectId.isValid(userId)) {
        const userDoc = await mongo.collection("User").findOne(
          { _id: new ObjectId(userId) },
          { projection: { updatedAt: 1, createdAt: 1 } }
        );
        if (userDoc?.updatedAt || userDoc?.createdAt) {
          const fallbackDate = new Date(userDoc.updatedAt || userDoc.createdAt).toISOString();
          return { isOnline: false, lastSeenAt: fallbackDate };
        }
      }
    } catch {
      // Ignore
    }

    return { isOnline: false, lastSeenAt: null };
  },
};
