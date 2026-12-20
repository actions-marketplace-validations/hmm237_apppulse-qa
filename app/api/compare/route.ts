import { NextResponse } from "next/server";
import { compareEvidenceBundles, validateEvidenceBundle } from "@/lib/bundle";
import { generateBundleBriefMarkdown, generateBundleFixPrompt } from "@/lib/prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 5 * 1024 * 1024;

export async function POST(request: Request) {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return NextResponse.json(
        { error: "Request body exceeds the 5 MB bundle limit." },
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
      { error: "Request body exceeds the 5 MB bundle limit." },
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

  const body = payload as {
    mode?: unknown;
    bundle?: unknown;
    baseline?: unknown;
    candidate?: unknown;
    tolerance?: unknown;
  };

  try {
    if (body.mode === "single") {
      const bundle = validateEvidenceBundle(body.bundle);
      return NextResponse.json(
        {
          bundle,
          fixPrompt: generateBundleFixPrompt(bundle),
          briefMarkdown: generateBundleBriefMarkdown(bundle)
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (body.mode === "compare") {
      const baseline = validateEvidenceBundle(body.baseline);
      const candidate = validateEvidenceBundle(body.candidate);
      const tolerance =
        body.tolerance === undefined || body.tolerance === null || body.tolerance === ""
          ? 0.1
          : (body.tolerance as number | string);
      const comparison = compareEvidenceBundles(baseline, candidate, tolerance);
      return NextResponse.json(
        {
          baseline,
          candidate,
          comparison,
          fixPrompt: generateBundleFixPrompt(candidate, comparison),
          briefMarkdown: generateBundleBriefMarkdown(candidate, comparison)
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      { error: "Unsupported mode. Use 'single' or 'compare'." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid evidence bundle.";
    return NextResponse.json(
      { error: message },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}
