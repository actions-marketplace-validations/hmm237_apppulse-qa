import { NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth";
import { PLANS } from "@/lib/billing";
import { validateEvidenceBundle } from "@/lib/bundle";
import {
  approveCloudBaseline,
  deleteCloudBaseline,
  getCloudStatus,
  getWorkspacePlan,
  listCloudBaselines,
  saveCloudBaseline
} from "@/lib/cloud-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Sign in to access your private cloud baselines.", status: getCloudStatus(), baselines: [] },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const baselines = await listCloudBaselines(session.workspaceId);
    return NextResponse.json(
      {
        status: getCloudStatus(),
        baselines: baselines.map(b => ({ ...b, bundle: undefined }))
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to list baselines." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: Request) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Sign in to save cloud baselines." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const plan = await getWorkspacePlan(session.email);
    const existing = await listCloudBaselines(session.workspaceId);
    const limit = PLANS[plan].limits.maxCloudBaselines;
    if (existing.length >= limit) {
      return NextResponse.json(
        {
          error: `Plan limit reached (${limit} cloud baseline${limit === 1 ? "" : "s"} on ${PLANS[plan].name}). Delete an old baseline or upgrade to Pro.`,
          code: "QUOTA_EXCEEDED"
        },
        { status: 402, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = (await request.json()) as {
      projectName?: unknown;
      branch?: unknown;
      bundle?: unknown;
      approveImmediately?: unknown;
    };
    const bundle = validateEvidenceBundle(body.bundle);
    const saved = await saveCloudBaseline({
      workspaceId: session.workspaceId,
      projectName: typeof body.projectName === "string" ? body.projectName : "default-project",
      branch: typeof body.branch === "string" ? body.branch : "main",
      bundle,
      approveImmediately: Boolean(body.approveImmediately)
    });
    return NextResponse.json(
      { baseline: { ...saved, bundle: undefined } },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save baseline." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function PATCH(request: Request) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Sign in to approve baselines." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const body = (await request.json()) as { id?: unknown };
    if (typeof body.id !== "string" || !body.id.trim()) {
      return NextResponse.json(
        { error: "Missing baseline id." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const approved = await approveCloudBaseline(session.workspaceId, body.id.trim());
    return NextResponse.json(
      { baseline: { ...approved, bundle: undefined } },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to approve baseline." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function DELETE(request: Request) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Sign in to delete baselines." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id")?.trim();
    if (!id) {
      return NextResponse.json(
        { error: "Missing baseline id." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    await deleteCloudBaseline(session.workspaceId, id);
    return NextResponse.json({ ok: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete baseline." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}
