import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { ProfileService } from "@/server/services/profileService";

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const { id } = params;
    const currentUser = await getCurrentUser();
    const result = await ProfileService.getPublicProfile(id, currentUser?.id);

    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    const res = NextResponse.json({ user: result.user });
    res.headers.set("Cache-Control", "private, max-age=30, stale-while-revalidate=60");
    return res;
  } catch (error) {
    console.error("GET public profile error:", error);
    return NextResponse.json({ error: "Failed to fetch profile" }, { status: 500 });
  }
}
