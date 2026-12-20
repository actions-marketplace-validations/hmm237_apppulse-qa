import { NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth";
import { compareEvidenceBundles } from "@/lib/bundle";
import { listCloudBaselines, loadCloudBaselineBundle } from "@/lib/cloud-store";
import { generateBundleBriefMarkdown, generateBundleFixPrompt } from "@/lib/prompts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Sign in to compare cloud baselines." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const body = (await request.json()) as { candidateId?: unknown; tolerance?: unknown };
    if (typeof body.candidateId !== "string" || !body.candidateId.trim()) {
      return NextResponse.json(
        { error: "Missing candidateId." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const all = await listCloudBaselines(session.workspaceId);
    const candidateMeta = all.find(b => b.id === body.candidateId);
    if (!candidateMeta) {
      return NextResponse.json(
        { error: "Candidate baseline not found in your workspace." },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const approvedMeta = all.find(
      b =>
        b.projectName === candidateMeta.projectName &&
        b.branch === candidateMeta.branch &&
        b.status === "approved" &&
        b.id !== candidateMeta.id
    );
    if (!approvedMeta) {
      return NextResponse.json(
        {
          error: `No approved baseline exists yet for ${candidateMeta.projectName}/${candidateMeta.branch}. Approve one baseline first.`
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [{ bundle: baseline }, { bundle: candidate }] = await Promise.all([
      loadCloudBaselineBundle(session.workspaceId, approvedMeta.id),
      loadCloudBaselineBundle(session.workspaceId, candidateMeta.id)
    ]);

    const tolerance =
      typeof body.tolerance === "number" || typeof body.tolerance === "string" ? body.tolerance : 0.1;
    const comparison = compareEvidenceBundles(baseline, candidate, tolerance);

    return NextResponse.json(
      {
        approvedBaselineId: approvedMeta.id,
        candidateId: candidateMeta.id,
        comparison,
        fixPrompt: generateBundleFixPrompt(candidate, comparison),
        briefMarkdown: generateBundleBriefMarkdown(candidate, comparison)
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Cloud comparison failed." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}
