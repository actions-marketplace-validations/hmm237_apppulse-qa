import { NextResponse } from "next/server";
import { validateAlertTarget, type AlertChannel } from "@/lib/alerts";
import { getSessionFromRequest } from "@/lib/auth";
import { PLANS } from "@/lib/billing";
import {
  createWatchdogMonitor,
  deleteWatchdogMonitor,
  getCloudStatus,
  getWorkspacePlan,
  listWatchdogMonitors
} from "@/lib/cloud-store";
import { validateExternalHttpsUrl } from "@/lib/target-safety";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_CHANNELS = new Set<AlertChannel>(["none", "discord", "slack", "email"]);

export async function GET(request: Request) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Sign in to view your private watchdog monitors.", status: getCloudStatus(), monitors: [], runs: [] },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const data = await listWatchdogMonitors(session.workspaceId);
    return NextResponse.json(
      { status: getCloudStatus(), ...data },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load monitors." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: Request) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Sign in to create watchdog monitors." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const plan = await getWorkspacePlan(session.email);
    const { monitors } = await listWatchdogMonitors(session.workspaceId);
    const limit = PLANS[plan].limits.maxWatchdogMonitors;
    if (monitors.length >= limit) {
      return NextResponse.json(
        {
          error: `Plan limit reached (${limit} monitor${limit === 1 ? "" : "s"} on ${PLANS[plan].name}). Upgrade to Pro for up to ${PLANS.pro.limits.maxWatchdogMonitors} monitors.`,
          code: "QUOTA_EXCEEDED"
        },
        { status: 402, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = (await request.json()) as {
      name?: unknown;
      url?: unknown;
      intervalHours?: unknown;
      minScore?: unknown;
      alertChannel?: unknown;
      alertTarget?: unknown;
    };
    if (typeof body.url !== "string" || !body.url.trim()) {
      return NextResponse.json(
        { error: "Enter a public HTTPS URL to monitor." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const safeUrl = validateExternalHttpsUrl(body.url).toString();
    const channel: AlertChannel =
      typeof body.alertChannel === "string" && ALLOWED_CHANNELS.has(body.alertChannel as AlertChannel)
        ? (body.alertChannel as AlertChannel)
        : "none";
    const safeTarget = validateAlertTarget(
      channel,
      typeof body.alertTarget === "string" ? body.alertTarget : ""
    );

    const monitor = await createWatchdogMonitor({
      workspaceId: session.workspaceId,
      name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : new URL(safeUrl).hostname,
      url: safeUrl,
      intervalHours: typeof body.intervalHours === "number" ? body.intervalHours : 6,
      minScore: typeof body.minScore === "number" ? body.minScore : 85,
      alertChannel: channel,
      alertTarget: safeTarget
    });
    return NextResponse.json({ monitor }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create monitor." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function DELETE(request: Request) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Sign in to delete monitors." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id")?.trim();
    if (!id) {
      return NextResponse.json(
        { error: "Missing monitor id." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    await deleteWatchdogMonitor(session.workspaceId, id);
    return NextResponse.json({ ok: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete monitor." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}
