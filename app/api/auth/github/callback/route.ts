import { NextResponse } from "next/server";
import {
  buildSessionCookie,
  createSignedToken,
  deriveWorkspaceId,
  parseCookieHeader
} from "@/lib/auth";
import { getWorkspacePlan } from "@/lib/cloud-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();

  if (!code || !state || state !== cookies.apppulse_oauth_state || !clientId || !clientSecret) {
    return NextResponse.redirect(new URL("/?auth=github-failed", url.origin));
  }

  try {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code })
    });
    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      return NextResponse.redirect(new URL("/?auth=github-failed", url.origin));
    }

    const userRes = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        "User-Agent": "AppPulse-QA"
      }
    });
    const ghUser = (await userRes.json()) as { login?: string; name?: string; email?: string };
    const email = (ghUser.email ?? `${ghUser.login ?? "user"}@users.noreply.github.com`).toLowerCase();
    const name = ghUser.name ?? ghUser.login ?? "GitHub User";
    const workspaceId = deriveWorkspaceId(email);
    const plan = await getWorkspacePlan(email);

    const sessionToken = createSignedToken({
      workspaceId,
      email,
      name,
      provider: "github",
      plan
    });
    const res = NextResponse.redirect(new URL("/?auth=ok", url.origin));
    res.headers.set("Set-Cookie", buildSessionCookie(sessionToken));
    return res;
  } catch {
    return NextResponse.redirect(new URL("/?auth=github-failed", url.origin));
  }
}
