import dbPrisma from "@/lib/db";
import { getDb } from "@/lib/mongo";
import { isValidObjectId } from "@/lib/auth";
import { CacheService } from "./cacheService";
import { REDIS_KEYS } from "@/lib/redis";
import { getRequestPerf } from "@/lib/perf";
import { ObjectId } from "mongodb";

const INSTANTS_CACHE_TTL_SECONDS = 30;

export const CommunityService = {
  async getInstants(options: { userId?: string | null; limit?: number; cursor?: string | null }) {
    const userId = options.userId || null;
    const limit = Math.min(Math.max(options.limit || 50, 1), 50);
    const cursor = options.cursor || null;

    if (userId && !isValidObjectId(userId)) {
      return { success: true, posts: [], instants: [], nextCursor: null };
    }

    const perf = getRequestPerf();
    const pageKey = `${limit}:${cursor || "head"}`;
    const cacheKey = REDIS_KEYS.feedInstants(userId || "all", pageKey);

    const { data } = await CacheService.getOrSet(cacheKey, INSTANTS_CACHE_TTL_SECONDS, async () => {
      const mongoStart = performance.now();
      const mongo = await getDb();
      const query: any = {};
      if (userId) {
        query.authorId = userId;
      }
      if (cursor && ObjectId.isValid(cursor)) {
        query._id = { $lt: new ObjectId(cursor) };
      }

      const posts = await mongo
        .collection("community_posts")
        .find(query)
        .sort({ createdAt: -1 })
        .limit(limit + 1)
        .toArray();
      perf.mongoQueries++;

      const hasMore = posts.length > limit;
      const pagePosts = hasMore ? posts.slice(0, limit) : posts;
      const nextCursor = hasMore ? pagePosts[pagePosts.length - 1]._id.toString() : null;

      const authorIds = Array.from(
        new Set(
          pagePosts
            .map((p) => p.authorId?.toString())
            .filter((id): id is string => Boolean(id) && isValidObjectId(id))
        )
      );

      const authors =
        authorIds.length > 0
          ? await dbPrisma.user.findMany({
              where: { id: { in: authorIds } },
              select: {
                id: true,
                profile: {
                  select: {
                    displayName: true,
                    avatarUrl: true,
                    isVerified: true,
                  },
                },
              },
            })
          : [];
      if (authorIds.length > 0) perf.mongoQueries++;
      perf.mongoMs += performance.now() - mongoStart;

      const validUserMap = new Map(authors.map((u) => [u.id, u]));

      const orphanPostIds: ObjectId[] = [];
      const validPosts = pagePosts.filter((p) => {
        const aId = p.authorId?.toString();
        if (!aId || !validUserMap.has(aId)) {
          orphanPostIds.push(p._id);
          return false;
        }
        return true;
      });

      if (orphanPostIds.length > 0) {
        mongo
          .collection("community_posts")
          .deleteMany({ _id: { $in: orphanPostIds } })
          .catch((err) => console.warn("Background orphan post cleanup warning:", err));
      }

      const formatted = validPosts.map((p) => {
        const authorId = p.authorId?.toString();
        const userRecord = validUserMap.get(authorId);
        const displayName = userRecord?.profile?.displayName || p.authorName;
        const avatarUrl = userRecord?.profile?.avatarUrl || p.authorAvatar;
        const isVerified = userRecord?.profile?.isVerified ?? p.isVerified;
        const rawComments = Array.isArray(p.comments) ? p.comments : [];
        const validLikedBy = Array.isArray(p.likedBy) ? p.likedBy : [];

        return {
          ...p,
          id: p._id.toString(),
          _id: undefined,
          caption: p.content,
          location: p.locationName,
          userId: authorId,
          userName: displayName,
          userAvatar: avatarUrl,
          isVerified,
          likes: validLikedBy,
          commentsCount: rawComments.length,
          comments: rawComments,
        };
      });

      return {
        success: true,
        posts: formatted,
        instants: formatted,
        nextCursor,
      };
    });

    return data;
  },

  async invalidateInstantsCache() {
    await CacheService.delPattern("travally:feed:instants:*");
  },
};
