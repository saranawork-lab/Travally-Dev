import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { AuthService, getCurrentUser, revokeCurrentToken, invalidateSessionCache } from "@/lib/auth";

export async function POST() {
  const cookieStore = cookies();
  const token = cookieStore.get(AuthService.getCookieName())?.value;
  const user = await getCurrentUser().catch(() => null);

  await revokeCurrentToken(token);
  if (user?.id) {
    await invalidateSessionCache(user.id);
  }

  const response = NextResponse.json({ success: true, message: "Logged out successfully" });
  response.cookies.set({
    name: AuthService.getCookieName(),
    value: "",
    httpOnly: true,
    expires: new Date(0),
    path: "/",
  });
  return response;
}
