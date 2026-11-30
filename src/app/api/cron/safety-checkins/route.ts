import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { SafetyService } from "@/server/safety/safetyService";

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
 * GET /api/cron/safety-checkins
 * POST /api/cron/safety-checkins
 * Autonomous background cron endpoint to evaluate overdue safety check-in deadlines.
 * Protected by Bearer CRON_SECRET Authorization header.
 */
async function handleCron(req: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET?.trim();
    if (!cronSecret) {
      console.error("Cron /api/cron/safety-checkins configuration error: CRON_SECRET is not set.");
      return NextResponse.json(
        { error: "Server configuration error: CRON_SECRET is not configured." },
        { status: 500 }
      );
    }

    const authHeader = req.headers.get("authorization");
    const providedSecret =
      authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

    if (!providedSecret || !isValidSecret(providedSecret, cronSecret)) {
      return NextResponse.json(
        { error: "Unauthorized. Valid Bearer CRON_SECRET is required to trigger safety check-in evaluation." },
        { status: 401 }
      );
    }

    const result = await SafetyService.evaluateAllActiveSessions();

    return NextResponse.json({
      success: true,
      timestamp: new Date().toISOString(),
      ...result,
    });
  } catch (error: any) {
    console.error("Cron /api/cron/safety-checkins error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to execute safety check-in cron." },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleCron(req);
}

export async function POST(req: NextRequest) {
  return handleCron(req);
}

