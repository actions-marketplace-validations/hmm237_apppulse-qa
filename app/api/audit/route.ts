import { NextResponse } from "next/server";
import { runStaticAudit } from "@/lib/audit";
import { generateBriefMarkdown, generateFixPrompt } from "@/lib/prompts";
import { safeFetchHtml, safeFetchSameOriginScripts } from "@/lib/target-safety";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 2 * 1024 * 1024;

function isValidationError(message: string): boolean {
  return /(enter a |only public https|embedded credentials|port 443|local or private|private or reserved|redirect blocked|too many redirects|redirect target|unsupported content type|exceeds the .* limit)/i.test(
    message
  );
}

export async function POST(request: Request) {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return NextResponse.json(
        { error: "Request body exceeds the 2 MB limit." },
        { status: 413, headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json(
      { error: "Could not read request body." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: "Request body exceeds the 2 MB limit." },
      { status: 413, headers: { "Cache-Control": "no-store" } }
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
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

  const body = payload as { mode?: unknown; url?: unknown; html?: unknown; label?: unknown };

  if (body.mode === "url") {
    if (typeof body.url !== "string" || !body.url.trim()) {
      return NextResponse.json(
        { error: "Enter a public HTTPS URL." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    try {
      const fetched = await safeFetchHtml(body.url);
      const externalScripts = await safeFetchSameOriginScripts(fetched.finalUrl, fetched.html);
      const report = runStaticAudit({
        mode: "url",
        target: fetched.finalUrl,
        html: fetched.html,
        headers: fetched.headers,
        httpStatus: fetched.status,
        byteLength: fetched.byteLength,
        durationMs: fetched.durationMs,
        externalScripts,
        cookieIssues: fetched.cookieIssues,
        redirectChain: fetched.redirectChain
      });
      return NextResponse.json(
        {
          report,
          fixPrompt: generateFixPrompt(report),
          briefMarkdown: generateBriefMarkdown(report)
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to fetch target URL.";
      const status = isValidationError(message) ? 400 : 502;
      return NextResponse.json(
        { error: message },
        { status, headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  if (body.mode === "html") {
    if (typeof body.html !== "string" || !body.html.trim()) {
      return NextResponse.json(
        { error: "Paste or upload HTML content before running an audit." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const byteLength = Buffer.byteLength(body.html, "utf8");
    if (byteLength > MAX_BODY_BYTES) {
      return NextResponse.json(
        { error: "HTML input exceeds the 2 MB limit." },
        { status: 413, headers: { "Cache-Control": "no-store" } }
      );
    }
    const label = typeof body.label === "string" && body.label.trim() ? body.label.trim() : "Pasted HTML";
    const startedAt = Date.now();
    const report = runStaticAudit({
      mode: "html",
      target: label,
      html: body.html,
      byteLength,
      durationMs: Date.now() - startedAt
    });
    return NextResponse.json(
      {
        report,
        fixPrompt: generateFixPrompt(report),
        briefMarkdown: generateBriefMarkdown(report)
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    { error: "Unsupported audit mode. Use 'url' or 'html'." },
    { status: 400, headers: { "Cache-Control": "no-store" } }
  );
}
