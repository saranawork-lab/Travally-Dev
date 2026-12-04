import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { SearchService } from "@/server/services/searchService";
import { getRequestPerf, recordPerfHeader } from "@/lib/perf";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const perf = getRequestPerf();
  try {
    const { searchParams } = new URL(req.url);
    const q = searchParams.get("q") || searchParams.get("search") || "";
    const type = searchParams.get("type") || "all";
    const city = searchParams.get("city");

    const currentUser = await getCurrentUser();
    let blockedUserIds: string[] = [];

    if (currentUser) {
      const blockStart = performance.now();
      const blocks = await db.block.findMany({
        where: {
          OR: [{ blockerId: currentUser.id }, { blockedId: currentUser.id }],
        },
        select: { blockerId: true, blockedId: true },
      });
      perf.mongoQueries++;
      perf.blockCheckMs += performance.now() - blockStart;
      blockedUserIds = blocks.map((b) =>
        b.blockerId === currentUser.id ? b.blockedId : b.blockerId
      );
    }

    if (type === "users") {
      const users = await SearchService.searchUsers({
        query: q,
        city,
        blockedUserIds,
        limit: 20,
      });
      const res = NextResponse.json({ users });
      recordPerfHeader(res.headers, perf);
      return res;
    }

    // Single _msearch call for both autocomplete and unified search
    const result = await SearchService.searchAll(q, blockedUserIds, city);
    const res = NextResponse.json(result);
    recordPerfHeader(res.headers, perf);
    return res;
  } catch (error) {
    console.error("GET /api/search error:", error);
    return NextResponse.json({ error: "Search failed" }, { status: 500 });
  }
}
