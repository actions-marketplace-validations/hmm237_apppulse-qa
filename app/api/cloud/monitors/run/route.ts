import { NextResponse } from "next/server";
import { dispatchWatchdogAlert } from "@/lib/alerts";
import { runStaticAudit } from "@/lib/audit";
import { getSessionFromRequest } from "@/lib/auth";
import { listWatchdogMonitors, recordWatchdogRun } from "@/lib/cloud-store";
import { safeFetchHtml, safeFetchSameOriginScripts } from "@/lib/target-safety";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json(
      { error: "Sign in to run watchdog checks." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const body = (await request.json()) as { monitorId?: unknown; forceTestAlert?: unknown };
    if (typeof body.monitorId !== "string" || !body.monitorId.trim()) {
      return NextResponse.json(
        { error: "Missing monitorId." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { monitors } = await listWatchdogMonitors(session.workspaceId);
    const monitor = monitors.find(m => m.id === body.monitorId);
    if (!monitor) {
      return NextResponse.json(
        { error: "Monitor not found in your workspace." },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    const fetched = await safeFetchHtml(monitor.url);
    const scripts = await safeFetchSameOriginScripts(fetched.finalUrl, fetched.html, { maxScripts: 3 });
    const report = runStaticAudit({
      mode: "url",
      target: fetched.finalUrl,
      html: fetched.html,
      headers: fetched.headers,
      httpStatus: fetched.status,
      byteLength: fetched.byteLength,
      durationMs: fetched.durationMs,
      externalScripts: scripts,
      cookieIssues: fetched.cookieIssues,
      redirectChain: fetched.redirectChain
    });

    const shouldAlert =
      Boolean(body.forceTestAlert) ||
      report.score < monitor.minScore ||
      report.summary.blockers > 0;

    let alertSent = false;
    let alertDetail = "Score meets threshold; no alert needed.";
    if (shouldAlert && monitor.alertChannel !== "none" && monitor.alertTarget) {
      const dispatched = await dispatchWatchdogAlert({
        channel: monitor.alertChannel,
        target: monitor.alertTarget,
        monitorName: monitor.name,
        url: report.target,
        score: report.score,
        previousScore: monitor.lastScore,
        readiness: report.readiness,
        blockers: report.summary.blockers,
        warnings: report.summary.warnings
      });
      alertSent = dispatched.ok;
      alertDetail = dispatched.detail;
    } else if (shouldAlert) {
      alertDetail = "Threshold breached (no alert channel configured).";
    }

    const run = await recordWatchdogRun({
      monitorId: monitor.id,
      score: report.score,
      readiness: report.readiness,
      blockers: report.summary.blockers,
      warnings: report.summary.warnings,
      alertSent,
      alertDetail,
      summary: `${report.readiness} (${report.score}/100) · ${report.summary.blockers}B ${report.summary.warnings}W`
    });

    return NextResponse.json({ run, report }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Watchdog check failed." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}
