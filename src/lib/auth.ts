import jwt from "jsonwebtoken";
import { cookies } from "next/headers";
import crypto from "crypto";
import { cache } from "react";
import db from "./db";
import { env, isRedisConfigured } from "./env";
import { CacheService } from "@/server/services/cacheService";
import { REDIS_KEYS } from "./redis";
import { getRequestPerf } from "./perf";

const COOKIE_NAME = "travally_session";
const SESSION_CACHE_TTL_SECONDS = 300; // 5 minutes Redis session cache (invalidated immediately on login/logout)

export interface SessionUser {
  id: string;
  email: string;
  role: string;
  displayName: string;
  avatarUrl: string | null;
  isVerified: boolean;
  verificationStatus: string;
  city: string | null;
  joinRank?: number;
  membershipNumber?: string | null;
}

export function signToken(payload: {
  userId: string;
  email: string;
  role: string;
  sessionToken?: string;
}): string {
  const expiresInDays = env.sessionExpiryDays || 90;
  return jwt.sign(payload, env.jwtSecret, { expiresIn: `${expiresInDays}d` });
}

function verifyToken(token: string): {
  userId: string;
  email: string;
  role: string;
  sessionToken?: string;
} | null {
  try {
    return jwt.verify(token, env.jwtSecret) as {
      userId: string;
      email: string;
      role: string;
      sessionToken?: string;
    };
  } catch {
    return null;
  }
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex").slice(0, 32);
}

export function isValidObjectId(id?: string | null): boolean {
  if (!id || typeof id !== "string") return false;
  return /^[0-9a-fA-F]{24}$/.test(id);
}

/**
 * Creates and persists a new unique activeSessionToken for the user,
 * invalidating any older active sessions on other browsers or devices.
 */
export async function createActiveSession(userId: string): Promise<string> {
  const sessionToken = crypto.randomUUID();
  try {
    await db.user.update({
      where: { id: userId },
      data: { activeSessionToken: sessionToken } as any,
    });
  } catch (e: any) {
    console.warn("Could not set activeSessionToken in DB:", e?.message);
  }
  await invalidateSessionCache(userId, sessionToken);
  return sessionToken;
}

interface CachedSessionPayload {
  user: SessionUser;
  activeSessionToken: string | null;
}

export async function invalidateSessionCache(userId?: string, newActiveSessionToken?: string) {
  if (!userId || !isRedisConfigured()) return;
  await CacheService.set(
    REDIS_KEYS.userSessionVersion(userId),
    newActiveSessionToken || `revoked_${Date.now()}`,
    env.sessionExpiryDays * 86400
  );
}

export async function revokeCurrentToken(token: string | undefined): Promise<void> {
  if (!token || !isRedisConfigured()) return;
  const tokenHash = hashToken(token);
  await CacheService.del(REDIS_KEYS.session(tokenHash));
}

/**
 * Retrieves the current session user from HTTP-only cookie.
 * Uses React cache() for zero-cost request-scoped deduplication across RootLayout & pages,
 * and Redis MGET (when enabled) or authoritative MongoDB lookup across requests.
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const perf = getRequestPerf();
  const authStart = performance.now();

  try {
    const cookieStore = cookies();
    const token = cookieStore.get(COOKIE_NAME)?.value;
    if (!token) return null;

    const decoded = verifyToken(token);
    if (!decoded || !decoded.userId || !isValidObjectId(decoded.userId)) {
      return null;
    }

    const tokenHash = hashToken(token);

    // 1. Check Redis session cache + user session version in a single pipelined MGET (only when Redis is enabled)
    if (isRedisConfigured()) {
      const redisStart = performance.now();
      const [cachedSession, latestSessionToken] = await CacheService.mget<[CachedSessionPayload, string]>([
        REDIS_KEYS.session(tokenHash),
        REDIS_KEYS.userSessionVersion(decoded.userId),
      ]);
      perf.redisOps++;
      perf.redisMs += performance.now() - redisStart;

      if (cachedSession) {
        if (
          latestSessionToken &&
          decoded.sessionToken &&
          decoded.sessionToken !== latestSessionToken
        ) {
          perf.redisMisses++;
          CacheService.del(REDIS_KEYS.session(tokenHash)).catch(() => {});
          return null;
        }
        if (
          cachedSession.activeSessionToken &&
          decoded.sessionToken &&
          decoded.sessionToken !== cachedSession.activeSessionToken
        ) {
          perf.redisMisses++;
          return null;
        }
        perf.redisHits++;
        return cachedSession.user;
      }
      perf.redisMisses++;
    }

    // 2. Authoritative MongoDB lookup with minimal projection
    const mongoStart = performance.now();
    const user = await db.user.findUnique({
      where: { id: decoded.userId },
      select: {
        id: true,
        email: true,
        role: true,
        activeSessionToken: true,
        profile: {
          select: {
            displayName: true,
            avatarUrl: true,
            isVerified: true,
            verificationStatus: true,
            city: true,
            membershipNumber: true,
          },
        },
      },
    });
    perf.mongoQueries++;
    perf.mongoMs += performance.now() - mongoStart;

    if (!user) {
      return null;
    }

    if (user.activeSessionToken && decoded.sessionToken && decoded.sessionToken !== user.activeSessionToken) {
      return null;
    }

    const statusRaw = (user.profile?.verificationStatus || "").toString().trim().toLowerCase();
    const isProfileVerified =
      statusRaw === "verified" || (user.profile?.isVerified === true && statusRaw !== "unverified");
    const normalizedStatus = isProfileVerified
      ? "VERIFIED"
      : statusRaw === "pending"
      ? "PENDING"
      : "UNVERIFIED";

    const sessionUser: SessionUser = {
      id: user.id,
      email: user.email,
      role: user.role,
      displayName: user.profile?.displayName || user.email.split("@")[0],
      avatarUrl: user.profile?.avatarUrl || null,
      isVerified: isProfileVerified,
      verificationStatus: normalizedStatus,
      city: user.profile?.city || null,
      joinRank: 365,
      membershipNumber: user.profile?.membershipNumber || "TRV-0365",
    };

    if (isRedisConfigured()) {
      const payload: CachedSessionPayload = {
        user: sessionUser,
        activeSessionToken: user.activeSessionToken || null,
      };
      const cacheEntries: Array<{ key: string; value: unknown; ttlSeconds: number }> = [
        { key: REDIS_KEYS.session(tokenHash), value: payload, ttlSeconds: SESSION_CACHE_TTL_SECONDS },
      ];
      if (user.activeSessionToken) {
        cacheEntries.push({
          key: REDIS_KEYS.userSessionVersion(user.id),
          value: user.activeSessionToken,
          ttlSeconds: env.sessionExpiryDays * 86400,
        });
      }
      // Bounded await so serverless runtimes reliably persist the session cache without hanging
      await Promise.race([
        CacheService.setMany(cacheEntries).catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 150)),
      ]);
    }

    return sessionUser;
  } catch (error: any) {
    if (
      error?.digest === "DYNAMIC_SERVER_USAGE" ||
      error?.name === "DynamicServerError" ||
      error?.message?.includes("DYNAMIC_SERVER_USAGE")
    ) {
      throw error;
    }
    if (error?.message?.includes("Malformed ObjectID")) {
      return null;
    }
    console.error("Error in getCurrentUser:", error);
    return null;
  } finally {
    perf.authMs += performance.now() - authStart;
  }
});

export const AuthService = {
  getCookieName: () => COOKIE_NAME,
  getProvider: () => process.env.AUTH_PROVIDER || "local",
};
