import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { BadgeService } from "@/server/services/badgeService";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ unreadChatsCount: 0, pendingRequestsCount: 0, totalUnreadMessages: 0 });
    }

    const { searchParams } = new URL(req.url);
    const viewedAtStr = searchParams.get("viewedAt") || "";
    const badgeData = await BadgeService.getBadges(user.id, viewedAtStr);

    const response = NextResponse.json(badgeData);
    response.headers.set("Cache-Control", "private, max-age=15, stale-while-revalidate=30");
    return response;
  } catch {
    return NextResponse.json({ unreadChatsCount: 0, pendingRequestsCount: 0, totalUnreadMessages: 0 });
  }
}
