import { NextResponse } from "next/server";
import { buildSessionCookie, createSignedToken, deriveWorkspaceId } from "@/lib/auth";
import { getWorkspacePlan } from "@/lib/cloud-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { email?: unknown; name?: unknown };
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) {
      return NextResponse.json(
        { error: "Enter a valid work or personal email address." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const name =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim().slice(0, 60)
        : email.split("@")[0];
    const workspaceId = deriveWorkspaceId(email);
    const plan = await getWorkspacePlan(email);

    // If Resend is configured, send a 15-minute signed magic sign-in link
    const resendKey = process.env.RESEND_API_KEY?.trim();
    if (resendKey) {
      const magicToken = createSignedToken(
        { workspaceId, email, name, provider: "email", plan },
        15 * 60
      );
      const origin = new URL(request.url).origin;
      const verifyUrl = `${origin}/api/auth/verify?token=${encodeURIComponent(magicToken)}`;
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: process.env.RESEND_FROM ?? "AppPulse QA <login@apppulse.dev>",
          to: [email],
          subject: "Your AppPulse QA Sign-In Link",
          html: `<p>Click to sign in to your private AppPulse QA workspace (expires in 15 minutes):</p><p><a href="${verifyUrl}">Sign in to AppPulse QA</a></p>`
        })
      });
      if (!res.ok) {
        return NextResponse.json(
          { error: `Failed to send magic sign-in email (HTTP ${res.status}).` },
          { status: 502, headers: { "Cache-Control": "no-store" } }
        );
      }
      return NextResponse.json(
        { mode: "magic-link-sent", message: `Magic sign-in link sent to ${email}. Check your inbox.` },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Preview/local mode: issue signed HttpOnly session cookie immediately so isolated workspaces work out of the box
    const sessionToken = createSignedToken({ workspaceId, email, name, provider: "preview", plan });
    return NextResponse.json(
      {
        mode: "session-created",
        user: { workspaceId, email, name, provider: "preview", plan }
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "Set-Cookie": buildSessionCookie(sessionToken)
        }
      }
    );
  } catch {
    return NextResponse.json(
      { error: "Invalid login request." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}
