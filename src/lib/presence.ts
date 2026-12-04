import { PresenceService } from "@/server/services/presenceService";

export async function updateUserPresence(userId: string, isOnline: boolean = true) {
  return PresenceService.updatePresence(userId, isOnline);
}

export async function getUserPresence(
  userId: string
): Promise<{ isOnline: boolean; lastSeenAt: string | null }> {
  return PresenceService.getPresence(userId);
}

export { formatLastSeen } from "@/lib/utils";
