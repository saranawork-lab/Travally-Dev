// Shared in-memory cache for /api/chats GET responses
export const userChatsCache = new Map<string, { data: any; timestamp: number }>();
export const CHATS_CACHE_TTL_MS = 2000;

export function invalidateUserChatsCache(userId?: string) {
  if (userId) {
    userChatsCache.delete(userId);
  } else {
    userChatsCache.clear();
  }
}
