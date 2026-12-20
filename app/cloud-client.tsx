"use client";

import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import type { AlertChannel } from "@/lib/alerts";
import type { PlanDefinition, PlanId } from "@/lib/billing";
import type { BundleComparisonResult } from "@/lib/bundle";
import type {
  CloudBaselineRecord,
  CloudStatusInfo,
  WatchdogMonitorRecord,
  WatchdogRunRecord
} from "@/lib/cloud-store";

type CloudSubTab = "watchdog" | "baselines" | "plans";

interface AuthUserView {
  workspaceId: string;
  email: string;
  name: string;
  provider: "github" | "email" | "preview";
  plan: PlanId;
  limits: PlanDefinition["limits"];
}

interface CloudDiffView {
  approvedBaselineId: string;
  candidateId: string;
  comparison: BundleComparisonResult;
  fixPrompt: string;
  briefMarkdown: string;
}

export function CloudClient() {
  const [subTab, setSubTab] = useState<CloudSubTab>("watchdog");
  const [user, setUser] = useState<AuthUserView | null>(null);
  const [githubConfigured, setGithubConfigured] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const [status, setStatus] = useState<CloudStatusInfo | null>(null);
  const [baselines, setBaselines] = useState<CloudBaselineRecord[]>([]);
  const [cloudDiff, setCloudDiff] = useState<CloudDiffView | null>(null);
  const [monitors, setMonitors] = useState<WatchdogMonitorRecord[]>([]);
  const [runs, setRuns] = useState<WatchdogRunRecord[]>([]);
  const [plans, setPlans] = useState<PlanDefinition[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Watchdog form state
  const [monitorName, setMonitorName] = useState("");
  const [monitorUrl, setMonitorUrl] = useState("");
  const [intervalHours, setIntervalHours] = useState(6);
  const [minScore, setMinScore] = useState(85);
  const [alertChannel, setAlertChannel] = useState<AlertChannel>("none");
  const [alertTarget, setAlertTarget] = useState("");

  // Baseline upload state
  const [projectName, setProjectName] = useState("my-web-app");
  const [branch, setBranch] = useState("main");
  const [approveOnSave, setApproveOnSave] = useState(false);

  // Billing form state
  const [billingEmail, setBillingEmail] = useState("");

  const refreshAll = useCallback(async () => {
    try {
      const [meRes, planRes] = await Promise.all([
        fetch("/api/auth/me", { cache: "no-store" }),
        fetch("/api/billing/checkout", { cache: "no-store" })
      ]);
      if (planRes.ok) {
        const d = (await planRes.json()) as { plans: PlanDefinition[] };
        setPlans(d.plans);
      }
      if (meRes.ok) {
        const me = (await meRes.json()) as {
          authenticated: boolean;
          user: AuthUserView | null;
          providers: { githubConfigured: boolean };
          cloudStatus: CloudStatusInfo;
        };
        setUser(me.user);
        setGithubConfigured(me.providers.githubConfigured);
        setStatus(me.cloudStatus);
        if (me.authenticated && me.user) {
          setBillingEmail(prev => prev || me.user?.email || "");
          const [baseRes, monRes] = await Promise.all([
            fetch("/api/cloud/baselines", { cache: "no-store" }),
            fetch("/api/cloud/monitors", { cache: "no-store" })
          ]);
          if (baseRes.ok) {
            const d = (await baseRes.json()) as { baselines: CloudBaselineRecord[] };
            setBaselines(d.baselines);
          }
          if (monRes.ok) {
            const d = (await monRes.json()) as {
              monitors: WatchdogMonitorRecord[];
              runs: WatchdogRunRecord[];
            };
            setMonitors(d.monitors);
            setRuns(d.runs);
          }
        } else {
          setBaselines([]);
          setMonitors([]);
          setRuns([]);
        }
      }
    } catch {
      // Ignore initial background refresh network error.
    }
  }, []);

  async function handleSignIn(event: FormEvent) {
    event.preventDefault();
    setBusy("signin");
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: loginEmail })
      });
      const data = (await res.json()) as { mode?: string; message?: string; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Sign-in failed.");
        return;
      }
      setLoginEmail("");
      setNotice(data.message ?? "Signed in to your private workspace.");
      await refreshAll();
    } catch {
      setError("Network error while signing in.");
    } finally {
      setBusy(null);
    }
  }

  async function handleSignOut() {
    setBusy("signout");
    setError(null);
    setNotice(null);
    setCloudDiff(null);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      await refreshAll();
    } finally {
      setBusy(null);
    }
  }

  async function handleCompareVsApproved(candidateId: string) {
    setBusy(`diff-${candidateId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/cloud/baselines/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateId, tolerance: 0.1 })
      });
      const data = (await res.json()) as CloudDiffView & { error?: string };
      if (!res.ok) {
        setCloudDiff(null);
        setError(data.error ?? "Cloud comparison failed.");
        return;
      }
      setCloudDiff(data);
      setNotice(
        `Compared against approved baseline: ${data.comparison.verdict} (score delta ${data.comparison.scoreDelta >= 0 ? "+" : ""}${data.comparison.scoreDelta}).`
      );
    } catch {
      setError("Network error while comparing cloud baselines.");
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!active) return;
      await refreshAll();
    })();
    return () => {
      active = false;
    };
  }, [refreshAll]);

  async function handleAddMonitor(event: FormEvent) {
    event.preventDefault();
    setBusy("add-monitor");
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/cloud/monitors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: monitorName,
          url: monitorUrl,
          intervalHours,
          minScore,
          alertChannel,
          alertTarget
        })
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to create monitor.");
        return;
      }
      setMonitorName("");
      setMonitorUrl("");
      setAlertTarget("");
      setNotice("Watchdog monitor added.");
      await refreshAll();
    } catch {
      setError("Network error while creating monitor.");
    } finally {
      setBusy(null);
    }
  }

  async function handleRunMonitor(monitorId: string) {
    setBusy(`run-${monitorId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/cloud/monitors/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monitorId })
      });
      const data = (await res.json()) as { error?: string; run?: WatchdogRunRecord };
      if (!res.ok) {
        setError(data.error ?? "Watchdog check failed.");
        return;
      }
      setNotice(
        data.run
          ? `Check complete: ${data.run.summary} (${data.run.alertDetail})`
          : "Watchdog check completed."
      );
      await refreshAll();
    } catch {
      setError("Network error while running watchdog check.");
    } finally {
      setBusy(null);
    }
  }

  async function handleDeleteMonitor(monitorId: string) {
    setBusy(`del-${monitorId}`);
    setError(null);
    try {
      await fetch(`/api/cloud/monitors?id=${encodeURIComponent(monitorId)}`, { method: "DELETE" });
      await refreshAll();
    } finally {
      setBusy(null);
    }
  }

  async function handleSaveSampleBaseline() {
    setBusy("save-sample");
    setError(null);
    setNotice(null);
    try {
      const sampleRes = await fetch("/api/sample-bundles", { cache: "no-store" });
      if (!sampleRes.ok) {
        setError("Could not load sample bundle.");
        return;
      }
      const { baseline } = (await sampleRes.json()) as { baseline: unknown };
      const res = await fetch("/api/cloud/baselines", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectName,
          branch,
          bundle: baseline,
          approveImmediately: approveOnSave
        })
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to save baseline.");
        return;
      }
      setNotice(`Saved sample bundle to ${projectName}/${branch}.`);
      await refreshAll();
    } catch {
      setError("Network error while saving baseline.");
    } finally {
      setBusy(null);
    }
  }

  async function handleUploadBaseline(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy("upload-baseline");
    setError(null);
    setNotice(null);
    try {
      const bundle = JSON.parse(await file.text());
      const res = await fetch("/api/cloud/baselines", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectName,
          branch,
          bundle,
          approveImmediately: approveOnSave
        })
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to save uploaded bundle.");
        return;
      }
      setNotice(`Uploaded ${file.name} to ${projectName}/${branch}.`);
      await refreshAll();
    } catch {
      setError("Invalid JSON bundle file.");
    } finally {
      setBusy(null);
      event.target.value = "";
    }
  }

  async function handleApproveBaseline(id: string) {
    setBusy(`approve-${id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/cloud/baselines", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id })
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Approval failed.");
        return;
      }
      setNotice("Baseline approved (previous approved baseline archived).");
      await refreshAll();
    } finally {
      setBusy(null);
    }
  }

  async function handleDeleteBaseline(id: string) {
    setBusy(`del-base-${id}`);
    try {
      await fetch(`/api/cloud/baselines?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      await refreshAll();
    } finally {
      setBusy(null);
    }
  }

  async function handleStartCheckout(plan: "pro" | "team") {
    setBusy(`checkout-${plan}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan, email: billingEmail })
      });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setError(data.error ?? "Could not start checkout.");
        return;
      }
      window.location.assign(data.url);
    } catch {
      setError("Network error while starting Stripe checkout.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <section className="card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-bold text-[#182339]">Cloud Baselines, Scheduled Watchdog &amp; Plans</h2>
            <p className="text-xs text-[#59667c]">
              Private per-user workspaces powered by Cloudflare D1 + R2 + Cron Triggers + Stripe.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {status && (
              <span className={status.d1Configured ? "badge badge-ready" : "badge badge-info"}>
                <span className="badge-dot" aria-hidden="true" />
                {status.d1Configured ? "Cloudflare D1 + R2" : "Preview Store"}
              </span>
            )}
            {user && (
              <span className="text-xs bg-[#f3f6fc] border border-[#d3dceb] rounded-full px-3 py-1 text-[#182339] flex items-center gap-2">
                <span>
                  <strong>{user.email}</strong> ({user.plan.toUpperCase()})
                </span>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  disabled={busy !== null}
                  className="text-[#9d2940] underline cursor-pointer"
                >
                  Sign out
                </button>
              </span>
            )}
          </div>
        </div>

        {!user && (
          <div className="rounded-xl border border-[#d3dceb] bg-[#f8faff] p-4 space-y-3">
            <div>
              <h3 className="text-sm font-bold text-[#182339]">Sign in to your private workspace</h3>
              <p className="text-xs text-[#59667c]">
                Your cloud baselines, Discord/Slack webhooks, and watchdog monitors are isolated to your account.
              </p>
            </div>
            <form onSubmit={e => void handleSignIn(e)} className="flex flex-wrap items-end gap-2">
              <label htmlFor="cloud-login-email" className="block flex-1 min-w-[220px] space-y-1">
                <span className="text-xs font-semibold text-[#182339]">Email address</span>
                <input
                  id="cloud-login-email"
                  name="loginEmail"
                  type="email"
                  required
                  value={loginEmail}
                  onChange={e => setLoginEmail(e.target.value)}
                  placeholder="founder@your-app.com"
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                />
              </label>
              <button type="submit" disabled={busy !== null} className="btn-primary text-sm">
                {busy === "signin" ? "Signing in..." : "Continue with Email"}
              </button>
              {githubConfigured && (
                <a href="/api/auth/github" className="btn-secondary text-sm">
                  Sign in with GitHub
                </a>
              )}
            </form>
          </div>
        )}

        {user && (
          <div className="flex flex-wrap items-center gap-3 text-xs text-[#59667c] bg-[#f8faff] border border-[#e3e9f4] rounded-lg px-3 py-2">
            <span>
              Plan quota (<strong>{user.plan.toUpperCase()}</strong>):{" "}
              <strong>
                {monitors.length}/{user.limits.maxWatchdogMonitors}
              </strong>{" "}
              monitors ·{" "}
              <strong>
                {baselines.length}/{user.limits.maxCloudBaselines}
              </strong>{" "}
              cloud baselines
            </span>
          </div>
        )}

        <div role="tablist" aria-label="Cloud section" className="inline-flex flex-wrap rounded-lg bg-[#eef1f7] p-1 gap-1">
          {(
            [
              ["watchdog", `Watchdog Monitors (${monitors.length})`],
              ["baselines", `Cloud Baselines (${baselines.length})`],
              ["plans", "Plans & Pricing"]
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={subTab === key}
              onClick={() => {
                setSubTab(key);
                setError(null);
                setNotice(null);
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                subTab === key ? "bg-white text-[#182339] shadow-sm" : "text-[#59667c]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {error && (
          <div role="alert" className="rounded-lg bg-[#fff0f2] border border-[#f6c8d1] px-3 py-2 text-sm text-[#8c253b]">
            {error}
          </div>
        )}
        {notice && (
          <div role="status" className="rounded-lg bg-[#eefaf3] border border-[#b7e4c7] px-3 py-2 text-sm text-[#176044]">
            {notice}
          </div>
        )}
      </section>

      {subTab === "watchdog" && (
        <div className="space-y-6">
          <section className="card p-5 space-y-4">
            <h3 className="font-bold text-sm text-[#182339]">Add Scheduled Production Watchdog</h3>
            <form onSubmit={e => void handleAddMonitor(e)} className="grid sm:grid-cols-2 gap-3">
              <label htmlFor="wd-name" className="block space-y-1">
                <span className="text-xs font-semibold text-[#182339]">Monitor Name</span>
                <input
                  id="wd-name"
                  name="monitorName"
                  type="text"
                  value={monitorName}
                  onChange={e => setMonitorName(e.target.value)}
                  placeholder="Production Landing Page"
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                />
              </label>
              <label htmlFor="wd-url" className="block space-y-1">
                <span className="text-xs font-semibold text-[#182339]">HTTPS URL</span>
                <input
                  id="wd-url"
                  name="monitorUrl"
                  type="url"
                  required
                  value={monitorUrl}
                  onChange={e => setMonitorUrl(e.target.value)}
                  placeholder="https://your-app.com"
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                />
              </label>
              <label htmlFor="wd-interval" className="block space-y-1">
                <span className="text-xs font-semibold text-[#182339]">Check Interval (Cloudflare Cron)</span>
                <select
                  id="wd-interval"
                  name="intervalHours"
                  value={intervalHours}
                  onChange={e => setIntervalHours(Number(e.target.value))}
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                >
                  <option value={1}>Every 1 hour (Team)</option>
                  <option value={6}>Every 6 hours (Pro)</option>
                  <option value={12}>Every 12 hours</option>
                  <option value={24}>Daily (Free)</option>
                </select>
              </label>
              <label htmlFor="wd-min-score" className="block space-y-1">
                <span className="text-xs font-semibold text-[#182339]">Alert if Score Drops Below</span>
                <input
                  id="wd-min-score"
                  name="minScore"
                  type="number"
                  min={0}
                  max={100}
                  value={minScore}
                  onChange={e => setMinScore(Number(e.target.value))}
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                />
              </label>
              <label htmlFor="wd-channel" className="block space-y-1">
                <span className="text-xs font-semibold text-[#182339]">Alert Channel</span>
                <select
                  id="wd-channel"
                  name="alertChannel"
                  value={alertChannel}
                  onChange={e => setAlertChannel(e.target.value as AlertChannel)}
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                >
                  <option value="none">Dashboard only (no external alert)</option>
                  <option value="discord">Discord Webhook</option>
                  <option value="slack">Slack Incoming Webhook</option>
                  <option value="email">Email (via Resend)</option>
                </select>
              </label>
              <label htmlFor="wd-target" className="block space-y-1">
                <span className="text-xs font-semibold text-[#182339]">
                  {alertChannel === "email"
                    ? "Alert Email Address"
                    : alertChannel === "none"
                      ? "Alert Destination (optional)"
                      : "Webhook HTTPS URL"}
                </span>
                <input
                  id="wd-target"
                  name="alertTarget"
                  type="text"
                  disabled={alertChannel === "none"}
                  value={alertTarget}
                  onChange={e => setAlertTarget(e.target.value)}
                  placeholder={
                    alertChannel === "discord"
                      ? "https://discord.com/api/webhooks/..."
                      : alertChannel === "slack"
                        ? "https://hooks.slack.com/services/..."
                        : alertChannel === "email"
                          ? "alerts@your-company.com"
                          : "Select an alert channel first"
                  }
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm disabled:bg-[#f4f6fb]"
                />
              </label>
              <div className="sm:col-span-2">
                <button type="submit" disabled={busy !== null} className="btn-primary text-sm">
                  {busy === "add-monitor" ? "Adding..." : "Add Watchdog Monitor"}
                </button>
              </div>
            </form>
          </section>

          <section className="card overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#dee5f0]">
              <h3 className="font-bold text-[#182339]">Active Monitors ({monitors.length})</h3>
            </div>
            {monitors.length === 0 ? (
              <p className="p-5 text-sm text-[#59667c]">
                No monitors configured yet. Add your production URL above and click Run Check Now.
              </p>
            ) : (
              <ul className="divide-y divide-[#dee5f0]">
                {monitors.map(m => (
                  <li key={m.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-sm text-[#182339]">{m.name}</span>
                        <span className="text-xs text-[#59667c]">
                          Every {m.intervalHours}h · Alert &lt; {m.minScore} · {m.alertChannel}
                        </span>
                      </div>
                      <p className="text-xs font-mono text-[#455269] break-all">{m.url}</p>
                      {m.lastScore !== null && (
                        <p className="text-xs text-[#176044]">
                          Last run: <strong>{m.lastScore}/100</strong> ({m.lastReadiness})
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleRunMonitor(m.id)}
                        className="btn-secondary text-xs py-1 px-2.5"
                      >
                        {busy === `run-${m.id}` ? "Checking..." : "Run Check Now"}
                      </button>
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleDeleteMonitor(m.id)}
                        className="text-xs text-[#9d2940] hover:underline cursor-pointer"
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {runs.length > 0 && (
            <section className="card overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#dee5f0]">
                <h3 className="font-bold text-[#182339]">Recent Watchdog Runs</h3>
              </div>
              <ul className="divide-y divide-[#dee5f0]">
                {runs.slice(0, 10).map(r => (
                  <li key={r.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[#182339]">{r.summary}</span>
                    <span className="text-[#59667c]">
                      {r.alertDetail} · {new Date(r.checkedAt).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {subTab === "baselines" && (
        <div className="space-y-6">
          <section className="card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-sm text-[#182339]">Cloud Baselines &amp; 1-Click Approval</h3>
                <p className="text-xs text-[#59667c]">
                  Store Playwright evidence bundles per project &amp; branch in Cloudflare D1 + R2 and approve baselines in one click.
                </p>
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleSaveSampleBaseline()}
                className="btn-secondary text-xs py-1.5 px-3"
              >
                {busy === "save-sample" ? "Saving..." : "Save Sample Candidate"}
              </button>
            </div>

            <div className="grid sm:grid-cols-3 gap-3 items-end">
              <label htmlFor="cb-project" className="block space-y-1">
                <span className="text-xs font-semibold text-[#182339]">Project Name</span>
                <input
                  id="cb-project"
                  name="projectName"
                  type="text"
                  value={projectName}
                  onChange={e => setProjectName(e.target.value)}
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                />
              </label>
              <label htmlFor="cb-branch" className="block space-y-1">
                <span className="text-xs font-semibold text-[#182339]">Branch</span>
                <input
                  id="cb-branch"
                  name="branch"
                  type="text"
                  value={branch}
                  onChange={e => setBranch(e.target.value)}
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                />
              </label>
              <label htmlFor="cb-upload" className="block space-y-1">
                <span className="text-xs font-semibold text-[#182339]">Upload apppulse-bundle.json</span>
                <input
                  id="cb-upload"
                  name="baselineUpload"
                  type="file"
                  accept=".json,application/json"
                  onChange={e => void handleUploadBaseline(e)}
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-1.5 text-sm"
                />
              </label>
            </div>

            <label htmlFor="cb-auto-approve" className="inline-flex items-center gap-2 text-xs text-[#455269] cursor-pointer">
              <input
                id="cb-auto-approve"
                name="approveOnSave"
                type="checkbox"
                checked={approveOnSave}
                onChange={e => setApproveOnSave(e.target.checked)}
              />
              <span>Approve immediately as active branch baseline</span>
            </label>
          </section>

          <section className="card overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#dee5f0]">
              <h3 className="font-bold text-[#182339]">Stored Baselines ({baselines.length})</h3>
            </div>
            {baselines.length === 0 ? (
              <p className="p-5 text-sm text-[#59667c]">
                No cloud baselines saved yet. Upload an <code className="font-mono">apppulse-bundle.json</code> or click Save Sample Candidate.
              </p>
            ) : (
              <ul className="divide-y divide-[#dee5f0]">
                {baselines.map(b => (
                  <li key={b.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={
                            b.status === "approved"
                              ? "badge badge-ready"
                              : b.status === "candidate"
                                ? "badge badge-review"
                                : "badge badge-info"
                          }
                        >
                          <span className="badge-dot" aria-hidden="true" />
                          {b.status}
                        </span>
                        <span className="font-semibold text-sm text-[#182339]">
                          {b.projectName} / {b.branch} ({b.buildLabel})
                        </span>
                        <span className="text-xs font-bold text-[#182339]">{b.score}/100</span>
                      </div>
                      <p className="text-xs font-mono text-[#59667c] truncate">
                        R2: {b.r2Key} · SHA256: {b.bundleSha256.slice(0, 12)}…
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {b.status !== "approved" && (
                        <>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void handleCompareVsApproved(b.id)}
                            className="btn-secondary text-xs py-1 px-2.5"
                          >
                            {busy === `diff-${b.id}` ? "Diffing..." : "Compare vs. Approved"}
                          </button>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void handleApproveBaseline(b.id)}
                            className="btn-primary text-xs py-1 px-2.5"
                          >
                            {busy === `approve-${b.id}` ? "Approving..." : "Approve Baseline"}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleDeleteBaseline(b.id)}
                        className="text-xs text-[#9d2940] hover:underline cursor-pointer"
                      >
                        Delete
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {cloudDiff && (
            <section className="card p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-bold text-sm text-[#182339]">
                  1-Click Cloud Diff Result — {cloudDiff.comparison.verdict} (Score Delta{" "}
                  {cloudDiff.comparison.scoreDelta >= 0 ? "+" : ""}
                  {cloudDiff.comparison.scoreDelta})
                </h3>
                <button
                  type="button"
                  onClick={() => setCloudDiff(null)}
                  className="text-xs text-[#59667c] underline cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              <div className="flex flex-wrap gap-2 text-xs text-[#455269]">
                {cloudDiff.comparison.visualDiffs.map(v => (
                  <span key={v.viewport} className="rounded-full bg-[#f5f7fc] border border-[#d3dceb] px-2.5 py-1">
                    {v.viewport}: <strong>{v.status}</strong>
                    {v.percent !== null ? ` (${v.percent}%)` : ""}
                  </span>
                ))}
              </div>
              <pre className="code-panel">{cloudDiff.fixPrompt}</pre>
            </section>
          )}
        </div>
      )}

      {subTab === "plans" && (
        <div className="space-y-4">
          <section className="card p-5 space-y-3">
            <label htmlFor="billing-email" className="block max-w-md space-y-1">
              <span className="text-xs font-semibold text-[#182339]">Workspace Email (for Stripe Checkout receipt &amp; license)</span>
              <input
                id="billing-email"
                name="billingEmail"
                type="email"
                value={billingEmail}
                onChange={e => setBillingEmail(e.target.value)}
                placeholder="founder@your-app.com"
                className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
              />
            </label>
          </section>

          <div className="grid md:grid-cols-3 gap-4">
            {plans.map(plan => (
              <section
                key={plan.id}
                className={`card p-5 flex flex-col justify-between gap-4 ${
                  plan.id === "pro" ? "border-[#3b46c9] ring-1 ring-[#3b46c9]" : ""
                }`}
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-bold text-base text-[#182339]">{plan.name}</h3>
                    {plan.id === "pro" && <span className="badge badge-info">Recommended</span>}
                  </div>
                  <p className="text-3xl font-extrabold text-[#182339]">
                    ${plan.priceMonthlyUsd}
                    <span className="text-xs font-semibold text-[#59667c]">/month</span>
                  </p>
                  <p className="text-xs text-[#59667c]">{plan.tagline}</p>
                  <ul className="space-y-1.5 pt-2 text-xs text-[#303d54]">
                    {plan.features.map(feat => (
                      <li key={feat}>✓ {feat}</li>
                    ))}
                  </ul>
                </div>

                {plan.id === "free" ? (
                  <span className="text-xs font-semibold text-[#176044] text-center py-2 rounded-lg bg-[#eefaf3] border border-[#b7e4c7]">
                    Active — Open Source MIT
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleStartCheckout(plan.id as "pro" | "team")}
                    className="btn-primary text-sm w-full"
                  >
                    {busy === `checkout-${plan.id}` ? "Redirecting to Stripe..." : `Subscribe to ${plan.name}`}
                  </button>
                )}
              </section>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
