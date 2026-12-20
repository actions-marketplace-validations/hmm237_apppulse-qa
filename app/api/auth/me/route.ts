import { NextResponse } from "next/server";
import { getAuthProvidersStatus, getSessionFromRequest } from "@/lib/auth";
import { PLANS } from "@/lib/billing";
import { getCloudStatus, getWorkspacePlan } from "@/lib/cloud-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = getSessionFromRequest(request);
  const providers = getAuthProvidersStatus();
  const cloudStatus = getCloudStatus();

  if (!session) {
    return NextResponse.json(
      { authenticated: false, user: null, providers, cloudStatus },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const plan = await getWorkspacePlan(session.email);
  return NextResponse.json(
    {
      authenticated: true,
      user: {
        workspaceId: session.workspaceId,
        email: session.email,
        name: session.name,
        provider: session.provider,
        plan,
        limits: PLANS[plan].limits
      },
      providers,
      cloudStatus
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
