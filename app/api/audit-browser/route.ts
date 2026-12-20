import { NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth";
import { getHostedBrowserStatus, runHostedBrowserAudit } from "@/lib/hosted-browser";
import { generateBundleBriefMarkdown, generateBundleFixPrompt } from "@/lib/prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(getHostedBrowserStatus(), {
    status: 200,
    headers: { "Cache-Control": "no-store" }
  });
}

export async function POST(request: Request) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const body = (payload ?? {}) as { url?: unknown };
  if (typeof body.url !== "string" || !body.url.trim()) {
    return NextResponse.json(
      { error: "Enter a public HTTPS URL for Deep Browser Audit." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const status = getHostedBrowserStatus();
  if (!status.configured) {
    return NextResponse.json(
      {
        error:
          "Hosted Deep Browser Audit (Cloudflare Browser Rendering) is not yet enabled on this deployment. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Cloudflare Workers Paid $5/mo), or run the free local Playwright CLI in the 'CLI, PR Bot & MCP' tab.",
        code: "HOSTED_BROWSER_UNCONFIGURED"
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  // Require signed-in session in production when hosted browser is active to protect Cloudflare quota
  const session = getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      {
        error: "Sign in under the 'Cloud & Plans' tab to run Hosted Deep Browser Audits.",
        code: "AUTH_REQUIRED"
      },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const bundle = await runHostedBrowserAudit(body.url);
    return NextResponse.json(
      {
        bundle,
        fixPrompt: generateBundleFixPrompt(bundle),
        briefMarkdown: generateBundleBriefMarkdown(bundle)
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Hosted Deep Browser Audit failed." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}
