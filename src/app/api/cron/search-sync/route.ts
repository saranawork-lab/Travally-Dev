import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { SearchSyncService } from "@/server/services/searchSyncService";

export const dynamic = "force-dynamic";

function isValidSecret(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * GET / POST /api/cron/search-sync
 * Drains pending MongoDB -> Elasticsearch outbox events with distributed locking.
 * Protected by Bearer CRON_SECRET Authorization header.
 */
async function handleSync(req: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET?.trim();
    if (!cronSecret) {
      return NextResponse.json(
        { error: "Server configuration error: CRON_SECRET is not configured." },
        { status: 500 }
      );
    }

    const authHeader = req.headers.get("authorization");
    const providedSecret =
      authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

    if (!providedSecret || !isValidSecret(providedSecret, cronSecret)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const [batchResult, syncStatus] = await Promise.all([
      SearchSyncService.processOutboxBatch(100),
      SearchSyncService.getSyncStatus(),
    ]);

    return NextResponse.json({
      ok: true,
      ...batchResult,
      status: syncStatus,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Search sync cron error:", error);
    return NextResponse.json({ error: "Failed to run search sync" }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return handleSync(req);
}

export async function POST(req: NextRequest) {
  return handleSync(req);
}
