import { NextResponse } from "next/server";
import { buildSessionCookie, createSignedToken, verifySignedToken } from "@/lib/auth";
import { getWorkspacePlan } from "@/lib/cloud-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  const verified = verifySignedToken(token);
  if (!verified) {
    return NextResponse.redirect(new URL("/?auth=invalid", url.origin));
  }
  const plan = await getWorkspacePlan(verified.email);
  const sessionToken = createSignedToken({
    workspaceId: verified.workspaceId,
    email: verified.email,
    name: verified.name,
    provider: "email",
    plan
  });
  const res = NextResponse.redirect(new URL("/?auth=ok", url.origin));
  res.headers.set("Set-Cookie", buildSessionCookie(sessionToken));
  return res;
}
