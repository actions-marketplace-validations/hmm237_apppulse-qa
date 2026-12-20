"use client";

import { useMemo, useState, useSyncExternalStore, type ChangeEvent, type FormEvent } from "react";
import type { AuditCategory, AuditFinding, AuditReport } from "@/lib/audit";
import type { EvidenceBundle } from "@/lib/bundle";
import { generateBriefMarkdown, generateFixPrompt } from "@/lib/prompts";
import type { SiteAuditReport } from "@/lib/sitemap";
import { CloudClient } from "./cloud-client";
import { CliGuideClient, EvidenceClient } from "./evidence-client";

type WorkspaceTab = "audit" | "evidence" | "cloud" | "cli";
type InputMode = "url" | "browser" | "site" | "html";
type FilterTab = "all" | AuditCategory | "passed";
type OutputTab = "prompt" | "brief" | "json";

interface AuditResponse {
  report: AuditReport;
  fixPrompt: string;
  briefMarkdown: string;
}

interface SiteAuditResponse {
  report: SiteAuditReport;
  fixPrompt: string;
  briefMarkdown: string;
}

const SHARE_HASH_PREFIX = "#report=";

function encodeShareReport(report: AuditReport): string {
  const bytes = new TextEncoder().encode(JSON.stringify(report));
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeShareReportFromHash(): AuditResponse | null {
  if (typeof window === "undefined") return null;
  const hash = window.location.hash;
  if (!hash.startsWith(SHARE_HASH_PREFIX)) return null;
  try {
    const b64url = hash.slice(SHARE_HASH_PREFIX.length);
    const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const report = JSON.parse(new TextDecoder().decode(bytes)) as AuditReport;
    if (!report || report.tool !== "AppPulse QA" || !Array.isArray(report.findings)) return null;
    return {
      report,
      fixPrompt: generateFixPrompt(report),
      briefMarkdown: generateBriefMarkdown(report)
    };
  } catch {
    return null;
  }
}

const HISTORY_STORAGE_KEY = "apppulse_audit_history_v1";
const MAX_HISTORY_ITEMS = 10;

const CATEGORY_LABEL: Record<AuditCategory, string> = {
  security: "Security & Secrets",
  "mobile-ux": "Mobile & UX",
  accessibility: "Accessibility"
};

function readinessBadgeClass(readiness: AuditReport["readiness"]): string {
  if (readiness === "READY") return "badge badge-ready";
  if (readiness === "BLOCKED") return "badge badge-blocked";
  if (readiness === "NEEDS REVIEW") return "badge badge-review";
  return "badge badge-incomplete";
}

function severityBadgeClass(severity: AuditFinding["severity"]): string {
  if (severity === "blocker") return "badge badge-blocker";
  if (severity === "warning") return "badge badge-warning";
  if (severity === "pass") return "badge badge-pass";
  return "badge badge-info";
}

const EMPTY_HISTORY: AuditResponse[] = [];
const historyListeners = new Set<() => void>();
let cachedHistoryRaw: string | null = null;
let cachedHistoryParsed: AuditResponse[] = EMPTY_HISTORY;

function subscribeHistory(callback: () => void): () => void {
  historyListeners.add(callback);
  if (typeof window !== "undefined") {
    window.addEventListener("storage", callback);
  }
  return () => {
    historyListeners.delete(callback);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", callback);
    }
  };
}

function getHistorySnapshot(): AuditResponse[] {
  if (typeof window === "undefined") return EMPTY_HISTORY;
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (raw === cachedHistoryRaw) return cachedHistoryParsed;
    cachedHistoryRaw = raw;
    if (!raw) {
      cachedHistoryParsed = EMPTY_HISTORY;
      return cachedHistoryParsed;
    }
    const parsed = JSON.parse(raw);
    cachedHistoryParsed = Array.isArray(parsed) ? (parsed as AuditResponse[]).slice(0, MAX_HISTORY_ITEMS) : EMPTY_HISTORY;
    return cachedHistoryParsed;
  } catch {
    return EMPTY_HISTORY;
  }
}

function getServerHistorySnapshot(): AuditResponse[] {
  return EMPTY_HISTORY;
}

function writeHistory(items: AuditResponse[]) {
  if (typeof window === "undefined") return;
  try {
    const sliced = items.slice(0, MAX_HISTORY_ITEMS);
    if (sliced.length === 0) {
      window.localStorage.removeItem(HISTORY_STORAGE_KEY);
      cachedHistoryRaw = null;
      cachedHistoryParsed = EMPTY_HISTORY;
    } else {
      const serialized = JSON.stringify(sliced);
      window.localStorage.setItem(HISTORY_STORAGE_KEY, serialized);
      cachedHistoryRaw = serialized;
      cachedHistoryParsed = sliced;
    }
    for (const listener of historyListeners) listener();
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function AuditClient() {
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>("audit");
  const [mode, setMode] = useState<InputMode>("url");
  const [url, setUrl] = useState("");
  const [maxPages, setMaxPages] = useState<number>(8);
  const [html, setHtml] = useState("");
  const [label, setLabel] = useState("uploaded.html");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [initialShared] = useState<AuditResponse | null>(() => decodeShareReportFromHash());
  const [result, setResult] = useState<AuditResponse | null>(initialShared);
  const [siteResult, setSiteResult] = useState<SiteAuditResponse | null>(null);
  const [browserResult, setBrowserResult] = useState<{
    bundle: EvidenceBundle;
    fixPrompt: string;
    briefMarkdown: string;
  } | null>(null);
  const [isSharedSnapshot, setIsSharedSnapshot] = useState<boolean>(Boolean(initialShared));
  const history = useSyncExternalStore(subscribeHistory, getHistorySnapshot, getServerHistorySnapshot);
  const [filter, setFilter] = useState<FilterTab>("all");
  const [outputTab, setOutputTab] = useState<OutputTab>("prompt");
  const [copied, setCopied] = useState<string | null>(null);

  function recordHistory(entry: AuditResponse) {
    const prev = getHistorySnapshot();
    const next = [
      entry,
      ...prev.filter(
        item => !(item.report.target === entry.report.target && item.report.mode === entry.report.mode)
      )
    ].slice(0, MAX_HISTORY_ITEMS);
    writeHistory(next);
  }

  function clearHistory() {
    writeHistory([]);
  }

  async function submitAudit(payload: { mode: "url"; url: string } | { mode: "html"; html: string; label: string }) {
    setLoading(true);
    setError(null);
    setCopied(null);
    setSiteResult(null);
    setIsSharedSnapshot(false);
    try {
      const response = await fetch("/api/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await response.json();
      if (!response.ok) {
        setResult(null);
        setError(typeof data?.error === "string" ? data.error : "Audit failed.");
        return;
      }
      const typed = data as AuditResponse;
      setResult(typed);
      recordHistory(typed);
      setFilter("all");
      setOutputTab("prompt");
    } catch {
      setResult(null);
      setError("Network error while running the audit. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function submitSiteAudit(targetUrl: string, pagesLimit: number) {
    setLoading(true);
    setError(null);
    setCopied(null);
    setResult(null);
    setIsSharedSnapshot(false);
    try {
      const response = await fetch("/api/audit-site", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: targetUrl, maxPages: pagesLimit })
      });
      const data = await response.json();
      if (!response.ok) {
        setSiteResult(null);
        setError(typeof data?.error === "string" ? data.error : "Site audit failed.");
        return;
      }
      setSiteResult(data as SiteAuditResponse);
      setOutputTab("prompt");
    } catch {
      setSiteResult(null);
      setError("Network error while running the multi-page site audit.");
    } finally {
      setLoading(false);
    }
  }

  async function submitBrowserAudit(targetUrl: string) {
    setLoading(true);
    setError(null);
    setCopied(null);
    setResult(null);
    setSiteResult(null);
    setIsSharedSnapshot(false);
    try {
      const response = await fetch("/api/audit-browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: targetUrl })
      });
      const data = await response.json();
      if (!response.ok) {
        setBrowserResult(null);
        setError(typeof data?.error === "string" ? data.error : "Deep browser audit failed.");
        return;
      }
      setBrowserResult(data as { bundle: EvidenceBundle; fixPrompt: string; briefMarkdown: string });
      setOutputTab("prompt");
    } catch {
      setBrowserResult(null);
      setError("Network error while running Deep Browser Audit.");
    } finally {
      setLoading(false);
    }
  }

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    if (mode === "url") {
      setBrowserResult(null);
      void submitAudit({ mode: "url", url });
    } else if (mode === "browser") {
      void submitBrowserAudit(url);
    } else if (mode === "site") {
      setBrowserResult(null);
      void submitSiteAudit(url, maxPages);
    } else {
      setBrowserResult(null);
      void submitAudit({ mode: "html", html, label });
    }
  }

  async function handleFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setResult(null);
      setError("Uploaded HTML file must be 2 MB or smaller.");
      return;
    }
    const text = await file.text();
    setMode("html");
    setLabel(file.name);
    setHtml(text);
    setError(null);
  }

  async function handleLoadSample() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/sample-html", { cache: "no-store" });
      if (!res.ok) {
        setResult(null);
        setError("Failed to load sample HTML.");
        return;
      }
      const sample = (await res.json()) as { label: string; html: string };
      setMode("html");
      setLabel(sample.label);
      setHtml(sample.html);
      await submitAudit({ mode: "html", html: sample.html, label: sample.label });
    } catch {
      setResult(null);
      setError("Network error while loading sample HTML.");
    } finally {
      setLoading(false);
    }
  }

  const filteredFindings = useMemo(() => {
    if (!result) return [];
    const items = result.report.findings;
    if (filter === "all") return items;
    if (filter === "passed") return items.filter(f => f.severity === "pass");
    return items.filter(f => f.category === filter && f.severity !== "pass");
  }, [result, filter]);

  const activeOutputText = useMemo(() => {
    if (siteResult) {
      if (outputTab === "prompt") return siteResult.fixPrompt;
      if (outputTab === "brief") return siteResult.briefMarkdown;
      return JSON.stringify(siteResult.report, null, 2);
    }
    if (!result) return "";
    if (outputTab === "prompt") return result.fixPrompt;
    if (outputTab === "brief") return result.briefMarkdown;
    return JSON.stringify(result.report, null, 2);
  }, [result, siteResult, outputTab]);

  const activeDownloadName =
    outputTab === "prompt"
      ? siteResult
        ? "apppulse-site-fix-prompt.txt"
        : "apppulse-fix-prompt.txt"
      : outputTab === "brief"
        ? "BRIEF.md"
        : siteResult
          ? "apppulse-site-report.json"
          : "apppulse-report.json";

  async function handleCopyShareLink() {
    if (!result || typeof window === "undefined") return;
    try {
      const encoded = encodeShareReport(result.report);
      const shareUrl = `${window.location.origin}${window.location.pathname}${SHARE_HASH_PREFIX}${encoded}`;
      await navigator.clipboard.writeText(shareUrl);
      setCopied("share");
      setTimeout(() => setCopied(current => (current === "share" ? null : current)), 2200);
    } catch {
      setError("Could not copy shareable link to clipboard.");
    }
  }

  async function handleCopy() {
    if (!activeOutputText) return;
    try {
      await navigator.clipboard.writeText(activeOutputText);
      setCopied(outputTab);
      setTimeout(() => setCopied(current => (current === outputTab ? null : current)), 1800);
    } catch {
      setError("Could not copy to clipboard in this browser context.");
    }
  }

  function handleDownload() {
    if (!activeOutputText) return;
    const mime = outputTab === "json" ? "application/json" : outputTab === "brief" ? "text/markdown" : "text/plain";
    const blob = new Blob([activeOutputText], { type: mime });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = activeDownloadName;
    link.click();
    URL.revokeObjectURL(objectUrl);
  }

  return (
    <div className="space-y-6">
      <div role="tablist" aria-label="Workspace section" className="inline-flex flex-wrap rounded-xl bg-[#e7ecf5] p-1 gap-1">
        {(
          [
            ["audit", "Instant Audit"],
            ["evidence", "Evidence & Visual Diff"],
            ["cloud", "Cloud & Plans"],
            ["cli", "CLI, PR Bot & MCP"]
          ] as const
        ).map(([key, text]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={workspaceTab === key}
            onClick={() => setWorkspaceTab(key)}
            className={`px-4 py-2 rounded-lg text-sm font-semibold cursor-pointer ${
              workspaceTab === key ? "bg-white text-[#182339] shadow-sm" : "text-[#4c5970]"
            }`}
          >
            {text}
          </button>
        ))}
      </div>

      {/* Keep EvidenceClient mounted so uploaded bundles and diff state persist across tab switches */}
      <div className={workspaceTab === "evidence" ? "block" : "hidden"} aria-hidden={workspaceTab !== "evidence"}>
        <EvidenceClient />
      </div>

      <div className={workspaceTab === "cloud" ? "block" : "hidden"} aria-hidden={workspaceTab !== "cloud"}>
        <CloudClient />
      </div>

      <div className={workspaceTab === "cli" ? "block" : "hidden"} aria-hidden={workspaceTab !== "cli"}>
        <CliGuideClient />
      </div>

      <div className={workspaceTab === "audit" ? "space-y-6" : "hidden"} aria-hidden={workspaceTab !== "audit"}>
        <section className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div role="tablist" aria-label="Audit input mode" className="inline-flex flex-wrap rounded-lg bg-[#eef1f7] p-1 gap-1">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "url"}
                onClick={() => setMode("url")}
                className={`px-3 py-1.5 rounded-md text-sm font-semibold cursor-pointer ${
                  mode === "url" ? "bg-white text-[#182339] shadow-sm" : "text-[#59667c]"
                }`}
              >
                Public HTTPS URL
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "browser"}
                onClick={() => setMode("browser")}
                className={`px-3 py-1.5 rounded-md text-sm font-semibold cursor-pointer ${
                  mode === "browser" ? "bg-white text-[#182339] shadow-sm" : "text-[#59667c]"
                }`}
              >
                Deep Browser (Pro)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "site"}
                onClick={() => setMode("site")}
                className={`px-3 py-1.5 rounded-md text-sm font-semibold cursor-pointer ${
                  mode === "site" ? "bg-white text-[#182339] shadow-sm" : "text-[#59667c]"
                }`}
              >
                Sitemap / Multi-Page
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "html"}
                onClick={() => setMode("html")}
                className={`px-3 py-1.5 rounded-md text-sm font-semibold cursor-pointer ${
                  mode === "html" ? "bg-white text-[#182339] shadow-sm" : "text-[#59667c]"
                }`}
              >
                Upload / Paste HTML
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleLoadSample()}
              disabled={loading}
              className="btn-secondary text-sm"
            >
              Load Sample Failing App
            </button>
          </div>

          <form onSubmit={handleFormSubmit} className="space-y-4">
            {mode === "url" || mode === "browser" ? (
              <label htmlFor="audit-target-url" className="block space-y-1.5">
                <span className="text-sm font-semibold text-[#182339]">
                  {mode === "browser" ? "Target URL for Hosted Chromium Audit (HTTPS only)" : "Target URL (HTTPS only)"}
                </span>
                <input
                  id="audit-target-url"
                  name="targetUrl"
                  type="url"
                  value={url}
                  onChange={e => setUrl(e.target.value)}
                  placeholder="https://example.com"
                  required
                  className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                />
                <span className="block text-xs text-[#59667c]">
                  {mode === "browser"
                    ? "Runs real headless Chromium (1280x800 desktop + 390x844 mobile) via Cloudflare Browser Rendering to audit hydrated SPAs and capture screenshots."
                    : "DNS-pinned SSRF guard enabled: follows up to 3 public HTTPS redirects, scans same-origin JS bundles for leaked secrets, and blocks private IPs or payloads over 2 MB."}
                </span>
              </label>
            ) : mode === "site" ? (
              <div className="grid sm:grid-cols-4 gap-3 items-end">
                <label htmlFor="audit-site-url" className="block space-y-1.5 sm:col-span-3">
                  <span className="text-sm font-semibold text-[#182339]">Site Root URL (HTTPS only)</span>
                  <input
                    id="audit-site-url"
                    name="siteUrl"
                    type="url"
                    value={url}
                    onChange={e => setUrl(e.target.value)}
                    placeholder="https://example.com"
                    required
                    className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                  />
                </label>
                <label htmlFor="audit-site-max-pages" className="block space-y-1.5">
                  <span className="text-sm font-semibold text-[#182339]">Max pages</span>
                  <select
                    id="audit-site-max-pages"
                    name="maxPages"
                    value={maxPages}
                    onChange={e => setMaxPages(Number(e.target.value))}
                    className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                  >
                    <option value={3}>Up to 3 pages</option>
                    <option value={5}>Up to 5 pages</option>
                    <option value={8}>Up to 8 pages</option>
                    <option value={12}>Up to 12 pages</option>
                  </select>
                </label>
                <p className="sm:col-span-4 text-xs text-[#59667c]">
                  Discovers routes from <code className="font-mono">/sitemap.xml</code> (or falls back to same-origin links) and aggregates cross-page issues into one AI Fix Prompt.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid sm:grid-cols-2 gap-3">
                  <label htmlFor="audit-html-label" className="block space-y-1">
                    <span className="text-sm font-semibold text-[#182339]">Label</span>
                    <input
                      id="audit-html-label"
                      name="htmlLabel"
                      type="text"
                      value={label}
                      onChange={e => setLabel(e.target.value)}
                      placeholder="index.html"
                      className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                    />
                  </label>
                  <label htmlFor="audit-html-file" className="block space-y-1">
                    <span className="text-sm font-semibold text-[#182339]">Upload .html file (max 2 MB)</span>
                    <input
                      id="audit-html-file"
                      name="htmlFile"
                      type="file"
                      accept=".html,.htm,text/html"
                      onChange={e => void handleFileUpload(e)}
                      className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-1.5 text-sm"
                    />
                  </label>
                </div>
                <label htmlFor="audit-html-source" className="block space-y-1">
                  <span className="text-sm font-semibold text-[#182339]">HTML source</span>
                  <textarea
                    id="audit-html-source"
                    name="htmlSource"
                    value={html}
                    onChange={e => setHtml(e.target.value)}
                    rows={6}
                    placeholder="<!doctype html>..."
                    required
                    className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-xs font-mono"
                  />
                </label>
              </div>
            )}

            {error && (
              <div role="alert" className="rounded-lg bg-[#fff0f2] border border-[#f6c8d1] px-3 py-2 text-sm text-[#8c253b]">
                {error}
              </div>
            )}

            <div className="flex items-center gap-3">
              <button type="submit" disabled={loading} className="btn-primary text-sm">
                {loading
                  ? mode === "site"
                    ? "Crawling & Auditing Site..."
                    : mode === "browser"
                      ? "Rendering in Chromium..."
                      : "Running Audit..."
                  : mode === "site"
                    ? "Run Multi-Page Audit"
                    : mode === "browser"
                      ? "Run Deep Browser Audit"
                      : "Run Audit"}
              </button>
            </div>
          </form>

          {history.length > 0 && (
            <div className="mt-4 pt-3 border-t border-[#e5ebf5] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#59667c]">Recent Audits (saved locally)</span>
                <button
                  type="button"
                  onClick={clearHistory}
                  className="text-xs text-[#59667c] hover:text-[#182339] underline cursor-pointer"
                >
                  Clear history
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {history.map(item => (
                  <button
                    key={`${item.report.mode}-${item.report.target}-${item.report.auditedAt}`}
                    type="button"
                    onClick={() => {
                      setError(null);
                      setSiteResult(null);
                      setIsSharedSnapshot(false);
                      setResult(item);
                      setFilter("all");
                      setOutputTab("prompt");
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#d3dceb] bg-[#f8faff] hover:bg-white px-2.5 py-1 text-xs text-[#182339] cursor-pointer max-w-[260px]"
                    title={`${item.report.target} (${item.report.score}/100 · ${item.report.readiness})`}
                  >
                    <span className="font-bold">{item.report.score}</span>
                    <span className="truncate">{item.report.target}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {browserResult && (
          <section className="card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className={readinessBadgeClass(browserResult.bundle.readiness)}>
                  <span className="badge-dot" aria-hidden="true" />
                  {browserResult.bundle.readiness}
                </span>
                <h2 className="mt-1 text-lg font-bold text-[#182339] break-all">
                  {browserResult.bundle.targetUrl} (Hosted Chromium)
                </h2>
              </div>
              <p className="text-3xl font-extrabold text-[#182339]">
                {browserResult.bundle.score}
                <span className="text-base font-semibold text-[#59667c]">/100</span>
              </p>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              {browserResult.bundle.captures.desktop && (
                <figure className="rounded-lg border border-[#dee5f0] bg-[#f7f9fc] overflow-hidden">
                  <figcaption className="px-3 py-1.5 text-xs font-semibold border-b border-[#dee5f0]">
                    Desktop (1280×800)
                  </figcaption>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`data:image/png;base64,${browserResult.bundle.captures.desktop.pngBase64}`}
                    alt="Hosted desktop screenshot"
                    className="w-full h-auto"
                  />
                </figure>
              )}
              {browserResult.bundle.captures.mobile && (
                <figure className="rounded-lg border border-[#dee5f0] bg-[#f7f9fc] overflow-hidden">
                  <figcaption className="px-3 py-1.5 text-xs font-semibold border-b border-[#dee5f0]">
                    Mobile (390×844)
                  </figcaption>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`data:image/png;base64,${browserResult.bundle.captures.mobile.pngBase64}`}
                    alt="Hosted mobile screenshot"
                    className="w-full h-auto"
                  />
                </figure>
              )}
            </div>

            <pre className="code-panel">{browserResult.fixPrompt}</pre>
          </section>
        )}

        {siteResult && (
          <>
            <section className="card p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className={readinessBadgeClass(siteResult.report.readiness)}>
                      <span className="badge-dot" aria-hidden="true" />
                      {siteResult.report.readiness}
                    </span>
                    <span className="text-xs text-[#59667c]">
                      Site crawl ({siteResult.report.discoverySource}) · {siteResult.report.pagesAudited}/{siteResult.report.pagesDiscovered} pages · {siteResult.report.durationMs} ms
                    </span>
                  </div>
                  <h2 className="text-lg font-bold text-[#182339] break-all">{siteResult.report.siteUrl}</h2>
                </div>
                <div className="text-right">
                  <p className="text-xs font-semibold uppercase tracking-wide text-[#59667c]">Avg Score</p>
                  <p className="text-4xl font-extrabold tracking-tight text-[#182339]">
                    {siteResult.report.averageScore}
                    <span className="text-base font-semibold text-[#59667c]">/100</span>
                  </p>
                  <p className="text-xs text-[#59667c]">Lowest page: {siteResult.report.lowestScore}/100</p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                  <p className="text-xs text-[#59667c] font-semibold">Total Blockers</p>
                  <p className="text-2xl font-bold text-[#9d2940]">{siteResult.report.summary.blockers}</p>
                </div>
                <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                  <p className="text-xs text-[#59667c] font-semibold">Total Warnings</p>
                  <p className="text-2xl font-bold text-[#765407]">{siteResult.report.summary.warnings}</p>
                </div>
                <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                  <p className="text-xs text-[#59667c] font-semibold">Pages Audited</p>
                  <p className="text-2xl font-bold text-[#3842aa]">{siteResult.report.pagesAudited}</p>
                </div>
                <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                  <p className="text-xs text-[#59667c] font-semibold">Pages Failed</p>
                  <p className="text-2xl font-bold text-[#176044]">{siteResult.report.pagesFailed}</p>
                </div>
              </div>
            </section>

            <section className="card overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#dee5f0] flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-bold text-[#182339]">Site-Wide Agent Outputs</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <div role="tablist" aria-label="Site output format" className="inline-flex rounded-lg bg-[#eef1f7] p-1 gap-1">
                    {(
                      [
                        ["prompt", "AI Fix Prompt"],
                        ["brief", "BRIEF.md"],
                        ["json", "JSON Report"]
                      ] as const
                    ).map(([key, text]) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={outputTab === key}
                        onClick={() => setOutputTab(key)}
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                          outputTab === key ? "bg-white text-[#182339] shadow-sm" : "text-[#59667c]"
                        }`}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                  <button type="button" onClick={() => void handleCopy()} className="btn-secondary text-xs py-1.5 px-3">
                    {copied === outputTab ? "Copied!" : "Copy"}
                  </button>
                  <button type="button" onClick={handleDownload} className="btn-secondary text-xs py-1.5 px-3">
                    Download
                  </button>
                </div>
              </div>
              <div className="p-4">
                <pre className="code-panel">{activeOutputText}</pre>
              </div>
            </section>

            <section className="card overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#dee5f0]">
                <h3 className="font-bold text-[#182339]">
                  Top Cross-Page Issues ({siteResult.report.topIssues.length})
                </h3>
              </div>
              {siteResult.report.topIssues.length === 0 ? (
                <p className="p-5 text-sm text-[#176044]">No issues detected across audited pages.</p>
              ) : (
                <ul className="divide-y divide-[#dee5f0]">
                  {siteResult.report.topIssues.map(issue => (
                    <li key={issue.id} className="p-4 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={severityBadgeClass(issue.severity)}>
                          <span className="badge-dot" aria-hidden="true" />
                          {issue.severity}
                        </span>
                        <span className="text-xs font-semibold text-[#59667c]">
                          Affects {issue.affectedPages}/{siteResult.report.pagesAudited} page(s)
                        </span>
                        <span className="font-semibold text-sm text-[#182339]">{issue.title}</span>
                      </div>
                      <p className="text-xs text-[#2b369c]">
                        <strong>Fix:</strong> {issue.fix}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="card overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#dee5f0]">
                <h3 className="font-bold text-[#182339]">Per-Page Breakdown</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse text-left">
                  <thead className="bg-[#f8f9fe] text-xs text-[#59667c]">
                    <tr>
                      <th className="px-4 py-2.5 border-b border-[#dee5f0]">Page URL</th>
                      <th className="px-4 py-2.5 border-b border-[#dee5f0]">Score</th>
                      <th className="px-4 py-2.5 border-b border-[#dee5f0]">Readiness</th>
                      <th className="px-4 py-2.5 border-b border-[#dee5f0]">Issues</th>
                      <th className="px-4 py-2.5 border-b border-[#dee5f0]">Inspect</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#dee5f0]">
                    {siteResult.report.pages.map(page => (
                      <tr key={page.url}>
                        <td className="px-4 py-2.5 font-mono text-xs text-[#182339] break-all">{page.url}</td>
                        <td className="px-4 py-2.5 font-bold text-[#182339]">{page.score}/100</td>
                        <td className="px-4 py-2.5">
                          <span className={readinessBadgeClass(page.readiness)}>
                            <span className="badge-dot" aria-hidden="true" />
                            {page.readiness}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-xs text-[#59667c]">
                          {page.error ? page.error : `${page.blockers}B · ${page.warnings}W · ${page.info}I`}
                        </td>
                        <td className="px-4 py-2.5">
                          {page.report && (
                            <button
                              type="button"
                              onClick={() => {
                                if (!page.report) return;
                                setSiteResult(null);
                                setResult({
                                  report: page.report,
                                  fixPrompt: generateFixPrompt(page.report),
                                  briefMarkdown: generateBriefMarkdown(page.report)
                                });
                                setFilter("all");
                                setOutputTab("prompt");
                              }}
                              className="text-xs font-semibold text-[#3b46c9] hover:underline cursor-pointer"
                            >
                              View details
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}

        {result && (
          <>
            {isSharedSnapshot && (
              <div className="rounded-lg bg-[#eef1ff] border border-[#c9d2ff] px-4 py-2.5 text-xs text-[#2b369c] flex flex-wrap items-center justify-between gap-2">
                <span>Viewing a portable shared report snapshot encoded in this URL (zero server storage).</span>
                <button
                  type="button"
                  onClick={() => {
                    setIsSharedSnapshot(false);
                    if (typeof window !== "undefined") {
                      window.history.replaceState(null, "", window.location.pathname);
                    }
                  }}
                  className="underline font-semibold cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}
            <section className="card p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className={readinessBadgeClass(result.report.readiness)}>
                      <span className="badge-dot" aria-hidden="true" />
                      {result.report.readiness}
                    </span>
                    <span className="text-xs text-[#59667c]">
                      {result.report.mode === "url" ? "URL audit" : "HTML audit"} ·{" "}
                      {Math.max(1, Math.round(result.report.byteLength / 1024))} KB · {result.report.durationMs} ms
                      {result.report.scannedScripts
                        ? ` · ${result.report.scannedScripts} JS bundle${result.report.scannedScripts === 1 ? "" : "s"} scanned`
                        : ""}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyShareLink()}
                      className="btn-secondary text-xs py-0.5 px-2.5"
                    >
                      {copied === "share" ? "Share Link Copied!" : "Copy Share Link"}
                    </button>
                  </div>
                  <h2 className="text-lg font-bold text-[#182339] break-all">{result.report.target}</h2>
                  {result.report.redirectedFrom && (
                    <p className="text-xs text-[#59667c] break-all">
                      Redirected from {result.report.redirectedFrom}
                    </p>
                  )}
                </div>

                <div className="text-right">
                  <p className="text-xs font-semibold uppercase tracking-wide text-[#59667c]">Score</p>
                  <p className="text-4xl font-extrabold tracking-tight text-[#182339]">
                    {result.report.score}
                    <span className="text-base font-semibold text-[#59667c]">/100</span>
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                  <p className="text-xs text-[#59667c] font-semibold">Blockers</p>
                  <p className="text-2xl font-bold text-[#9d2940]">{result.report.summary.blockers}</p>
                </div>
                <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                  <p className="text-xs text-[#59667c] font-semibold">Warnings</p>
                  <p className="text-2xl font-bold text-[#765407]">{result.report.summary.warnings}</p>
                </div>
                <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                  <p className="text-xs text-[#59667c] font-semibold">Info</p>
                  <p className="text-2xl font-bold text-[#3842aa]">{result.report.summary.info}</p>
                </div>
                <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                  <p className="text-xs text-[#59667c] font-semibold">Passed</p>
                  <p className="text-2xl font-bold text-[#176044]">{result.report.summary.passed}</p>
                </div>
              </div>
            </section>

            <section className="card overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#dee5f0] flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-bold text-[#182339]">Agent Outputs</h3>
                <div className="flex flex-wrap items-center gap-2">
                  <div role="tablist" aria-label="Output format" className="inline-flex rounded-lg bg-[#eef1f7] p-1 gap-1">
                    {(
                      [
                        ["prompt", "AI Fix Prompt"],
                        ["brief", "BRIEF.md"],
                        ["json", "JSON Report"]
                      ] as const
                    ).map(([key, text]) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={outputTab === key}
                        onClick={() => setOutputTab(key)}
                        className={`px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                          outputTab === key ? "bg-white text-[#182339] shadow-sm" : "text-[#59667c]"
                        }`}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                  <button type="button" onClick={() => void handleCopy()} className="btn-secondary text-xs py-1.5 px-3">
                    {copied === outputTab ? "Copied!" : "Copy"}
                  </button>
                  <button type="button" onClick={handleDownload} className="btn-secondary text-xs py-1.5 px-3">
                    Download
                  </button>
                </div>
              </div>
              <div className="p-4">
                <pre className="code-panel">{activeOutputText}</pre>
              </div>
            </section>

            <section className="card overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#dee5f0] flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-bold text-[#182339]">Findings ({filteredFindings.length})</h3>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter findings">
                  {(
                    [
                      ["all", "All"],
                      ["security", "Security"],
                      ["mobile-ux", "Mobile & UX"],
                      ["accessibility", "Accessibility"],
                      ["passed", "Passed"]
                    ] as const
                  ).map(([key, text]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={filter === key}
                      onClick={() => setFilter(key)}
                      className={`px-2.5 py-1 rounded-full text-xs font-semibold border cursor-pointer ${
                        filter === key
                          ? "bg-[#3b46c9] text-white border-[#3b46c9]"
                          : "bg-white text-[#455269] border-[#d3dceb]"
                      }`}
                    >
                      {text}
                    </button>
                  ))}
                </div>
              </div>

              {filteredFindings.length === 0 ? (
                <p className="p-5 text-sm text-[#59667c]">No findings in this filter.</p>
              ) : (
                <ul className="divide-y divide-[#dee5f0]">
                  {filteredFindings.map(finding => (
                    <li key={finding.id} className="p-4 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={severityBadgeClass(finding.severity)}>
                          <span className="badge-dot" aria-hidden="true" />
                          {finding.severity}
                        </span>
                        <span className="text-xs font-semibold text-[#59667c]">
                          {CATEGORY_LABEL[finding.category]}
                        </span>
                        <span className="font-semibold text-sm text-[#182339]">{finding.title}</span>
                      </div>
                      <p className="text-sm text-[#455269]">{finding.detail}</p>
                      {finding.evidence && (
                        <p className="text-xs font-mono bg-[#f5f7fc] border border-[#e3e9f4] rounded px-2 py-1 inline-block break-all">
                          Evidence: {finding.evidence}
                        </p>
                      )}
                      {finding.severity !== "pass" && (
                        <p className="text-xs text-[#2b369c]">
                          <strong>Fix:</strong> {finding.fix}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
