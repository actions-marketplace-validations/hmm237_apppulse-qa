import { NextResponse } from "next/server";
import { generateSiteBriefMarkdown, generateSiteFixPrompt } from "@/lib/prompts";
import { runSiteAudit } from "@/lib/sitemap";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isValidationError(message: string): boolean {
  return /(enter a |only public https|embedded credentials|port 443|local or private|private or reserved|redirect blocked|too many redirects|redirect target|unsupported content type|exceeds the .* limit)/i.test(
    message
  );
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

  if (!payload || typeof payload !== "object") {
    return NextResponse.json(
      { error: "Request body must be a JSON object." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const body = payload as { url?: unknown; maxPages?: unknown };
  if (typeof body.url !== "string" || !body.url.trim()) {
    return NextResponse.json(
      { error: "Enter a public HTTPS URL." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const maxPages =
    typeof body.maxPages === "number" && Number.isFinite(body.maxPages)
      ? Math.max(1, Math.min(12, Math.floor(body.maxPages)))
      : 8;

  try {
    const report = await runSiteAudit(body.url, { maxPages });
    return NextResponse.json(
      {
        report,
        fixPrompt: generateSiteFixPrompt(report),
        briefMarkdown: generateSiteBriefMarkdown(report)
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to audit site.";
    const status = isValidationError(message) ? 400 : 502;
    return NextResponse.json(
      { error: message },
      { status, headers: { "Cache-Control": "no-store" } }
    );
  }
}
