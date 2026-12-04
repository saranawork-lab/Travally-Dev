import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getCurrentUser, AuthService } from "@/lib/auth";
import { updateUserPresence } from "@/lib/presence";
import { getRequestPerf, recordPerfHeader } from "@/lib/perf";

export const dynamic = "force-dynamic";

export async function GET() {
  const perf = getRequestPerf();
  try {
    const user = await getCurrentUser();
    if (!user) {
      const response = NextResponse.json({ user: null }, { status: 200 });
      const cookieStore = cookies();
      if (cookieStore.get(AuthService.getCookieName())) {
        response.cookies.set({
          name: AuthService.getCookieName(),
          value: "",
          maxAge: 0,
          path: "/",
        });
      }
      recordPerfHeader(response.headers, perf);
      return response;
    }

    // Refresh user's active presence in the background (throttled in PresenceService)
    updateUserPresence(user.id, true).catch(() => {});

    const response = NextResponse.json({ user }, { status: 200 });
    recordPerfHeader(response.headers, perf);
    return response;
  } catch {
    return NextResponse.json({ user: null }, { status: 200 });
  }
}

