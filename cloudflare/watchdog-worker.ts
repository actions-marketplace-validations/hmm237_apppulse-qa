import { runStaticAudit } from "../lib/audit";
import { dispatchWatchdogAlert } from "../lib/alerts";
import { validateExternalHttpsUrl } from "../lib/target-safety";

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatement;
}

interface R2BucketLike {
  put(key: string, value: string | ArrayBuffer): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string> } | null>;
}

export interface WatchdogWorkerEnv {
  DB: D1DatabaseLike;
  BUNDLES_BUCKET: R2BucketLike;
  APP_BASE_URL?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  APPPULSE_WORKER_TOKEN?: string;
}

interface MonitorRow {
  id: string;
  name: string;
  url: string;
  min_score: number;
  alert_channel: "none" | "discord" | "slack" | "email";
  alert_target: string | null;
  last_score: number | null;
}

async function runSingleMonitor(monitor: MonitorRow, env: WatchdogWorkerEnv) {
  const safeUrl = validateExternalHttpsUrl(monitor.url).toString();
  const startedAt = Date.now();
  const res = await fetch(safeUrl, {
    redirect: "follow",
    headers: { "user-agent": "AppPulse-QA-Watchdog/0.2" }
  });
  const html = await res.text();
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });

  const report = runStaticAudit({
    mode: "url",
    target: res.url || safeUrl,
    html,
    headers,
    httpStatus: res.status,
    byteLength: new TextEncoder().encode(html).byteLength,
    durationMs: Date.now() - startedAt
  });

  const droppedBelowThreshold = report.score < monitor.min_score || report.summary.blockers > 0;
  let alertSent = 0;

  if (droppedBelowThreshold && monitor.alert_channel !== "none" && monitor.alert_target) {
    const dispatched = await dispatchWatchdogAlert({
      channel: monitor.alert_channel,
      target: monitor.alert_target,
      monitorName: monitor.name,
      url: report.target,
      score: report.score,
      previousScore: monitor.last_score,
      readiness: report.readiness,
      blockers: report.summary.blockers,
      warnings: report.summary.warnings,
      appBaseUrl: env.APP_BASE_URL ?? "https://tanhk-apppulse-qa.vercel.app",
      resendApiKey: env.RESEND_API_KEY,
      resendFrom: env.RESEND_FROM
    });
    if (dispatched.ok) alertSent = 1;
  }

  const now = new Date().toISOString();
  const runId = crypto.randomUUID();
  const summary = `${report.readiness} (${report.score}/100) · ${report.summary.blockers}B ${report.summary.warnings}W`;

  await env.DB.prepare(
    `INSERT INTO watchdog_runs (id, monitor_id, score, readiness, blockers, warnings, alert_sent, summary, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      runId,
      monitor.id,
      report.score,
      report.readiness,
      report.summary.blockers,
      report.summary.warnings,
      alertSent,
      summary,
      now
    )
    .run();

  await env.DB.prepare(
    `UPDATE watchdog_monitors SET last_score = ?, last_readiness = ?, last_checked_at = ? WHERE id = ?`
  )
    .bind(report.score, report.readiness, now, monitor.id)
    .run();
}

const worker = {
  async scheduled(_event: unknown, env: WatchdogWorkerEnv): Promise<void> {
    const { results } = await env.DB.prepare(
      `SELECT id, name, url, min_score, alert_channel, alert_target, last_score
       FROM watchdog_monitors
       WHERE enabled = 1`
    ).all<MonitorRow>();

    for (const monitor of results) {
      try {
        await runSingleMonitor(monitor, env);
      } catch (err) {
        console.error(`[Watchdog] Failed monitor ${monitor.id}:`, err);
      }
    }
  },

  async fetch(request: Request, env: WatchdogWorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "apppulse-qa-watchdog" });
    }
    if (url.pathname === "/trigger" && request.method === "POST") {
      const auth = request.headers.get("authorization") ?? "";
      if (!env.APPPULSE_WORKER_TOKEN || auth !== `Bearer ${env.APPPULSE_WORKER_TOKEN}`) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      await this.scheduled(null, env);
      return Response.json({ ok: true });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }
};

export default worker;
