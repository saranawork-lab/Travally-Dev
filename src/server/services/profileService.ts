import db from "@/lib/db";
import { isValidObjectId } from "@/lib/auth";
import { CacheService } from "./cacheService";
import { REDIS_KEYS } from "@/lib/redis";
import { getRequestPerf } from "@/lib/perf";

const PROFILE_CACHE_TTL_SECONDS = 120;

export const ProfileService = {
  async getPublicProfile(targetUserId: string, viewerUserId?: string | null) {
    if (!isValidObjectId(targetUserId)) {
      return { error: "User profile not found", status: 404 as const };
    }

    const perf = getRequestPerf();
    const isSelf = viewerUserId === targetUserId;
    const scope = isSelf ? "self" : "public";
    const cacheKey = REDIS_KEYS.profile(targetUserId, scope);

    // Run block check AND Redis cache lookup in parallel
    const blockStart = performance.now();
    const [isBlocked, { data: sanitizedUser }] = await Promise.all([
      viewerUserId && !isSelf && isValidObjectId(viewerUserId)
        ? db.block
            .findFirst({
              where: {
                OR: [
                  { blockerId: viewerUserId, blockedId: targetUserId },
                  { blockerId: targetUserId, blockedId: viewerUserId },
                ],
              },
              select: { id: true },
            })
            .then((res) => {
              perf.mongoQueries++;
              perf.blockCheckMs += performance.now() - blockStart;
              return res;
            })
        : Promise.resolve(null),
      CacheService.getOrSet(cacheKey, PROFILE_CACHE_TTL_SECONDS, async () => {
        const mongoStart = performance.now();
        const targetUser = await db.user.findUnique({
          where: { id: targetUserId },
          select: {
            id: true,
            email: true,
            role: true,
            profile: true,
          },
        });
        perf.mongoQueries++;
        perf.mongoMs += performance.now() - mongoStart;

        if (!targetUser || !targetUser.profile) {
          return null;
        }

        return {
          id: targetUser.id,
          email: targetUser.profile.hideContactDetails && !isSelf ? undefined : targetUser.email,
          role: targetUser.role,
          profile: targetUser.profile,
          isSelf,
        };
      }),
    ]);

    if (isBlocked) {
      return { error: "Profile unavailable", status: 404 as const };
    }

    if (!sanitizedUser) {
      return { error: "User profile not found", status: 404 as const };
    }

    return { user: sanitizedUser };
  },

  async invalidateProfileCache(userId: string) {
    await Promise.all([
      CacheService.del(REDIS_KEYS.profile(userId, "public")),
      CacheService.del(REDIS_KEYS.profile(userId, "self")),
    ]);
  },
};
