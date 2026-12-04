import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { ensureRedisConnected, getRedisClient, REDIS_KEYS } from "@/lib/redis";

export const dynamic = "force-dynamic";

interface TypingEntry {
  userId: string;
  displayName: string;
  avatarUrl?: string;
  expiresAt: number;
}

const TYPING_TTL_MS = 6000;
const TYPING_TTL_SECONDS = 6;
const typingStore = new Map<string, TypingEntry[]>();

function pruneExpiredMemory(conversationId: string): TypingEntry[] {
  const now = Date.now();
  const entries = typingStore.get(conversationId) || [];
  const active = entries.filter((e) => e.expiresAt > now);
  if (active.length === 0) {
    typingStore.delete(conversationId);
  } else {
    typingStore.set(conversationId, active);
  }
  return active;
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: conversationId } = params;
    const body = await req.json().catch(() => ({}));
    const isTyping = body?.isTyping !== false;

    const entry: TypingEntry = {
      userId: user.id,
      displayName: user.displayName || user.email?.split("@")[0] || "Traveler",
      avatarUrl: user.avatarUrl || undefined,
      expiresAt: Date.now() + TYPING_TTL_MS,
    };

    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        const key = REDIS_KEYS.typing(conversationId);
        if (isTyping) {
          await redis.hset(key, user.id, JSON.stringify(entry));
          await redis.expire(key, TYPING_TTL_SECONDS);
        } else {
          await redis.hdel(key, user.id);
        }
        return NextResponse.json({ ok: true });
      } catch {
        // Fall through to memory store
      }
    }

    const entries = pruneExpiredMemory(conversationId);
    if (isTyping) {
      const idx = entries.findIndex((e) => e.userId === user.id);
      if (idx >= 0) entries[idx] = entry;
      else entries.push(entry);
      typingStore.set(conversationId, entries);
    } else {
      const filtered = entries.filter((e) => e.userId !== user.id);
      if (filtered.length === 0) typingStore.delete(conversationId);
      else typingStore.set(conversationId, filtered);
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("POST typing error:", error);
    return NextResponse.json({ error: "Failed to update typing status" }, { status: 500 });
  }
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: conversationId } = params;
    const now = Date.now();
    let activeEntries: TypingEntry[] = [];

    const redis = getRedisClient();
    if (redis) {
      try {
        await ensureRedisConnected(redis);
        const rawMap = await redis.hgetall(REDIS_KEYS.typing(conversationId));
        activeEntries = Object.values(rawMap)
          .map((v) => {
            try {
              return JSON.parse(v) as TypingEntry;
            } catch {
              return null;
            }
          })
          .filter((e): e is TypingEntry => Boolean(e && e.expiresAt > now));
      } catch {
        activeEntries = pruneExpiredMemory(conversationId);
      }
    } else {
      activeEntries = pruneExpiredMemory(conversationId);
    }

    const typingUsers = activeEntries
      .filter((e) => e.userId !== user.id)
      .map((e) => ({
        userId: e.userId,
        displayName: e.displayName,
        avatarUrl: e.avatarUrl,
      }));

    return NextResponse.json({ typingUsers });
  } catch (error) {
    console.error("GET typing error:", error);
    return NextResponse.json({ typingUsers: [] });
  }
}
