import { randomUUID } from "node:crypto";
import type { AlertChannel } from "./alerts";
import type { EvidenceBundle } from "./bundle";
import { sha256Hex } from "./bundle";
import type { PlanId } from "./billing";

export interface CloudBaselineRecord {
  id: string;
  projectName: string;
  branch: string;
  targetUrl: string;
  buildLabel: string;
  status: "candidate" | "approved" | "archived";
  score: number;
  readiness: EvidenceBundle["readiness"];
  bundleSha256: string;
  r2Key: string;
  createdAt: string;
  approvedAt?: string;
  bundle?: EvidenceBundle;
}

export interface WatchdogMonitorRecord {
  id: string;
  name: string;
  url: string;
  intervalHours: number;
  minScore: number;
  alertChannel: AlertChannel;
  alertTarget: string;
  enabled: boolean;
  lastScore: number | null;
  lastReadiness: string | null;
  lastCheckedAt: string | null;
  createdAt: string;
}

export interface WatchdogRunRecord {
  id: string;
  monitorId: string;
  score: number;
  readiness: string;
  blockers: number;
  warnings: number;
  alertSent: boolean;
  alertDetail: string;
  summary: string;
  checkedAt: string;
}

export interface CloudStatusInfo {
  backend: "cloudflare-d1" | "local-preview";
  d1Configured: boolean;
  r2Configured: boolean;
  stripeConfigured: boolean;
  resendConfigured: boolean;
}

interface MemoryStoreState {
  baselines: CloudBaselineRecord[];
  monitors: WatchdogMonitorRecord[];
  runs: WatchdogRunRecord[];
  plansByEmail: Record<string, PlanId>;
}

const globalForStore = globalThis as unknown as { __appPulseCloudStore?: MemoryStoreState };

function getMemoryStore(): MemoryStoreState {
  if (!globalForStore.__appPulseCloudStore) {
    globalForStore.__appPulseCloudStore = {
      baselines: [],
      monitors: [],
      runs: [],
      plansByEmail: {}
    };
  }
  return globalForStore.__appPulseCloudStore;
}

function isCloudflareD1Configured(): boolean {
  return Boolean(
    process.env.CLOUDFLARE_API_TOKEN &&
      process.env.CLOUDFLARE_ACCOUNT_ID &&
      process.env.CLOUDFLARE_D1_DATABASE_ID
  );
}

async function queryD1<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const dbId = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !dbId || !token) {
    throw new Error("Cloudflare D1 environment variables are not configured.");
  }

  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${dbId}/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ sql, params })
    }
  );

  const json = (await res.json()) as {
    success?: boolean;
    result?: Array<{ results?: T[] }>;
    errors?: Array<{ message?: string }>;
  };
  if (!res.ok || !json.success) {
    throw new Error(json.errors?.[0]?.message ?? `Cloudflare D1 query failed (HTTP ${res.status}).`);
  }
  return json.result?.[0]?.results ?? [];
}

export function getCloudStatus(): CloudStatusInfo {
  const d1Configured = isCloudflareD1Configured();
  return {
    backend: d1Configured ? "cloudflare-d1" : "local-preview",
    d1Configured,
    r2Configured: Boolean(process.env.CLOUDFLARE_R2_BUCKET_NAME),
    stripeConfigured: Boolean(
      process.env.STRIPE_SECRET_KEY && (process.env.STRIPE_PRICE_PRO || process.env.STRIPE_PRICE_TEAM)
    ),
    resendConfigured: Boolean(process.env.RESEND_API_KEY)
  };
}

export async function listCloudBaselines(): Promise<CloudBaselineRecord[]> {
  if (isCloudflareD1Configured()) {
    const rows = await queryD1<{
      id: string;
      project_id: string;
      branch: string;
      build_label: string | null;
      status: "candidate" | "approved" | "archived";
      score: number;
      readiness: EvidenceBundle["readiness"];
      r2_key: string;
      bundle_sha256: string;
      created_at: string;
      approved_at: string | null;
    }>(
      `SELECT id, project_id, branch, build_label, status, score, readiness, r2_key, bundle_sha256, created_at, approved_at
       FROM baselines ORDER BY created_at DESC LIMIT 50`
    );
    return rows.map(row => ({
      id: row.id,
      projectName: row.project_id,
      branch: row.branch,
      targetUrl: "",
      buildLabel: row.build_label ?? "unlabeled",
      status: row.status,
      score: row.score,
      readiness: row.readiness,
      bundleSha256: row.bundle_sha256,
      r2Key: row.r2_key,
      createdAt: row.created_at,
      ...(row.approved_at ? { approvedAt: row.approved_at } : {})
    }));
  }

  return getMemoryStore().baselines.slice(0, 50);
}

export async function saveCloudBaseline(input: {
  projectName: string;
  branch: string;
  bundle: EvidenceBundle;
  approveImmediately?: boolean;
}): Promise<CloudBaselineRecord> {
  const id = randomUUID();
  const now = new Date().toISOString();
  const projectName = input.projectName.trim().slice(0, 80) || "default-project";
  const branch = input.branch.trim().slice(0, 60) || "main";
  const serialized = JSON.stringify(input.bundle);
  const bundleSha256 = sha256Hex(Buffer.from(serialized, "utf8"));
  const r2Key = `bundles/${projectName}/${branch}/${id}.json`;
  const status: CloudBaselineRecord["status"] = input.approveImmediately ? "approved" : "candidate";

  const record: CloudBaselineRecord = {
    id,
    projectName,
    branch,
    targetUrl: input.bundle.targetUrl,
    buildLabel: input.bundle.buildLabel ?? id.slice(0, 8),
    status,
    score: input.bundle.score,
    readiness: input.bundle.readiness,
    bundleSha256,
    r2Key,
    createdAt: now,
    ...(input.approveImmediately ? { approvedAt: now } : {}),
    bundle: input.bundle
  };

  if (isCloudflareD1Configured()) {
    await queryD1(
      `INSERT OR IGNORE INTO projects (id, name, target_url, default_branch, created_at) VALUES (?, ?, ?, ?, ?)`,
      [projectName, projectName, input.bundle.targetUrl, branch, now]
    );
    if (input.approveImmediately) {
      await queryD1(
        `UPDATE baselines SET status = 'archived' WHERE project_id = ? AND branch = ? AND status = 'approved'`,
        [projectName, branch]
      );
    }
    await queryD1(
      `INSERT INTO baselines (id, project_id, branch, build_label, status, score, readiness, r2_key, bundle_sha256, created_at, approved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        projectName,
        branch,
        record.buildLabel,
        status,
        record.score,
        record.readiness,
        record.r2Key,
        record.bundleSha256,
        now,
        input.approveImmediately ? now : null
      ]
    );
    return record;
  }

  const store = getMemoryStore();
  if (input.approveImmediately) {
    for (const item of store.baselines) {
      if (item.projectName === projectName && item.branch === branch && item.status === "approved") {
        item.status = "archived";
      }
    }
  }
  store.baselines.unshift(record);
  if (store.baselines.length > 50) store.baselines.length = 50;
  return record;
}

export async function approveCloudBaseline(id: string): Promise<CloudBaselineRecord> {
  const now = new Date().toISOString();

  if (isCloudflareD1Configured()) {
    const rows = await queryD1<{ project_id: string; branch: string }>(
      `SELECT project_id, branch FROM baselines WHERE id = ?`,
      [id]
    );
    if (!rows.length) throw new Error("Baseline record not found.");
    const { project_id, branch } = rows[0];
    await queryD1(
      `UPDATE baselines SET status = 'archived' WHERE project_id = ? AND branch = ? AND status = 'approved'`,
      [project_id, branch]
    );
    await queryD1(`UPDATE baselines SET status = 'approved', approved_at = ? WHERE id = ?`, [now, id]);
    const list = await listCloudBaselines();
    const updated = list.find(item => item.id === id);
    if (!updated) throw new Error("Baseline record not found after approval.");
    return updated;
  }

  const store = getMemoryStore();
  const target = store.baselines.find(b => b.id === id);
  if (!target) throw new Error("Baseline record not found.");
  for (const item of store.baselines) {
    if (item.projectName === target.projectName && item.branch === target.branch && item.status === "approved") {
      item.status = "archived";
    }
  }
  target.status = "approved";
  target.approvedAt = now;
  return target;
}

export async function deleteCloudBaseline(id: string): Promise<void> {
  if (isCloudflareD1Configured()) {
    await queryD1(`DELETE FROM baselines WHERE id = ?`, [id]);
    return;
  }
  const store = getMemoryStore();
  store.baselines = store.baselines.filter(b => b.id !== id);
}

export async function listWatchdogMonitors(): Promise<{
  monitors: WatchdogMonitorRecord[];
  runs: WatchdogRunRecord[];
}> {
  if (isCloudflareD1Configured()) {
    const mRows = await queryD1<{
      id: string;
      name: string;
      url: string;
      interval_hours: number;
      min_score: number;
      alert_channel: AlertChannel;
      alert_target: string | null;
      enabled: number;
      last_score: number | null;
      last_readiness: string | null;
      last_checked_at: string | null;
      created_at: string;
    }>(`SELECT * FROM watchdog_monitors ORDER BY created_at DESC LIMIT 50`);

    const rRows = await queryD1<{
      id: string;
      monitor_id: string;
      score: number;
      readiness: string;
      blockers: number;
      warnings: number;
      alert_sent: number;
      summary: string;
      checked_at: string;
    }>(`SELECT * FROM watchdog_runs ORDER BY checked_at DESC LIMIT 30`);

    return {
      monitors: mRows.map(r => ({
        id: r.id,
        name: r.name,
        url: r.url,
        intervalHours: r.interval_hours,
        minScore: r.min_score,
        alertChannel: r.alert_channel,
        alertTarget: r.alert_target ?? "",
        enabled: r.enabled === 1,
        lastScore: r.last_score,
        lastReadiness: r.last_readiness,
        lastCheckedAt: r.last_checked_at,
        createdAt: r.created_at
      })),
      runs: rRows.map(r => ({
        id: r.id,
        monitorId: r.monitor_id,
        score: r.score,
        readiness: r.readiness,
        blockers: r.blockers,
        warnings: r.warnings,
        alertSent: r.alert_sent === 1,
        alertDetail: r.alert_sent === 1 ? "Delivered" : "Not triggered",
        summary: r.summary,
        checkedAt: r.checked_at
      }))
    };
  }

  const store = getMemoryStore();
  return {
    monitors: store.monitors.slice(0, 50),
    runs: store.runs.slice(0, 30)
  };
}

export async function createWatchdogMonitor(input: {
  name: string;
  url: string;
  intervalHours: number;
  minScore: number;
  alertChannel: AlertChannel;
  alertTarget: string;
}): Promise<WatchdogMonitorRecord> {
  const now = new Date().toISOString();
  const record: WatchdogMonitorRecord = {
    id: randomUUID(),
    name: input.name.trim().slice(0, 80) || input.url,
    url: input.url,
    intervalHours: Math.max(1, Math.min(24, Math.floor(input.intervalHours || 6))),
    minScore: Math.max(0, Math.min(100, Math.floor(input.minScore ?? 85))),
    alertChannel: input.alertChannel,
    alertTarget: input.alertTarget,
    enabled: true,
    lastScore: null,
    lastReadiness: null,
    lastCheckedAt: null,
    createdAt: now
  };

  if (isCloudflareD1Configured()) {
    await queryD1(
      `INSERT INTO watchdog_monitors (id, name, url, interval_hours, min_score, alert_channel, alert_target, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        record.id,
        record.name,
        record.url,
        record.intervalHours,
        record.minScore,
        record.alertChannel,
        record.alertTarget || null,
        now
      ]
    );
    return record;
  }

  const store = getMemoryStore();
  store.monitors.unshift(record);
  return record;
}

export async function deleteWatchdogMonitor(id: string): Promise<void> {
  if (isCloudflareD1Configured()) {
    await queryD1(`DELETE FROM watchdog_monitors WHERE id = ?`, [id]);
    return;
  }
  const store = getMemoryStore();
  store.monitors = store.monitors.filter(m => m.id !== id);
  store.runs = store.runs.filter(r => r.monitorId !== id);
}

export async function recordWatchdogRun(run: Omit<WatchdogRunRecord, "id" | "checkedAt">): Promise<WatchdogRunRecord> {
  const now = new Date().toISOString();
  const record: WatchdogRunRecord = {
    id: randomUUID(),
    checkedAt: now,
    ...run
  };

  if (isCloudflareD1Configured()) {
    await queryD1(
      `INSERT INTO watchdog_runs (id, monitor_id, score, readiness, blockers, warnings, alert_sent, summary, checked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        record.monitorId,
        record.score,
        record.readiness,
        record.blockers,
        record.warnings,
        record.alertSent ? 1 : 0,
        record.summary,
        now
      ]
    );
    await queryD1(
      `UPDATE watchdog_monitors SET last_score = ?, last_readiness = ?, last_checked_at = ? WHERE id = ?`,
      [record.score, record.readiness, now, record.monitorId]
    );
    return record;
  }

  const store = getMemoryStore();
  store.runs.unshift(record);
  if (store.runs.length > 50) store.runs.length = 50;
  const monitor = store.monitors.find(m => m.id === record.monitorId);
  if (monitor) {
    monitor.lastScore = record.score;
    monitor.lastReadiness = record.readiness;
    monitor.lastCheckedAt = now;
  }
  return record;
}

export async function upsertSubscriptionPlan(input: {
  email: string;
  plan: PlanId;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
  status?: string;
}): Promise<void> {
  const now = new Date().toISOString();
  if (isCloudflareD1Configured()) {
    await queryD1(
      `INSERT INTO subscriptions (id, workspace_email, plan, stripe_customer_id, stripe_subscription_id, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workspace_email) DO UPDATE SET
         plan = excluded.plan,
         stripe_customer_id = COALESCE(excluded.stripe_customer_id, subscriptions.stripe_customer_id),
         stripe_subscription_id = COALESCE(excluded.stripe_subscription_id, subscriptions.stripe_subscription_id),
         status = excluded.status,
         updated_at = excluded.updated_at`,
      [
        randomUUID(),
        input.email.toLowerCase(),
        input.plan,
        input.stripeCustomerId ?? null,
        input.stripeSubscriptionId ?? null,
        input.status ?? "active",
        now
      ]
    );
    return;
  }
  getMemoryStore().plansByEmail[input.email.toLowerCase()] = input.plan;
}
