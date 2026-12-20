import { NextResponse } from "next/server";
import { validateEvidenceBundle } from "@/lib/bundle";
import {
  approveCloudBaseline,
  deleteCloudBaseline,
  getCloudStatus,
  listCloudBaselines,
  saveCloudBaseline
} from "@/lib/cloud-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const baselines = await listCloudBaselines();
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
  try {
    const body = (await request.json()) as {
      projectName?: unknown;
      branch?: unknown;
      bundle?: unknown;
      approveImmediately?: unknown;
    };
    const bundle = validateEvidenceBundle(body.bundle);
    const saved = await saveCloudBaseline({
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
  try {
    const body = (await request.json()) as { id?: unknown };
    if (typeof body.id !== "string" || !body.id.trim()) {
      return NextResponse.json(
        { error: "Missing baseline id." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const approved = await approveCloudBaseline(body.id.trim());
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
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id")?.trim();
    if (!id) {
      return NextResponse.json(
        { error: "Missing baseline id." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    await deleteCloudBaseline(id);
    return NextResponse.json({ ok: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete baseline." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}
