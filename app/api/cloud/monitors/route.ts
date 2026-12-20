import { NextResponse } from "next/server";
import { validateAlertTarget, type AlertChannel } from "@/lib/alerts";
import {
  createWatchdogMonitor,
  deleteWatchdogMonitor,
  getCloudStatus,
  listWatchdogMonitors
} from "@/lib/cloud-store";
import { validateExternalHttpsUrl } from "@/lib/target-safety";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_CHANNELS = new Set<AlertChannel>(["none", "discord", "slack", "email"]);

export async function GET() {
  try {
    const data = await listWatchdogMonitors();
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
  try {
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
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id")?.trim();
    if (!id) {
      return NextResponse.json(
        { error: "Missing monitor id." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    await deleteWatchdogMonitor(id);
    return NextResponse.json({ ok: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete monitor." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}
