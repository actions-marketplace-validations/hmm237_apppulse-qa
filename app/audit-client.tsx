"use client";

import { useMemo, useState, useSyncExternalStore, type ChangeEvent, type FormEvent } from "react";
import type { AuditCategory, AuditFinding, AuditReport } from "@/lib/audit";
import { CliGuideClient, EvidenceClient } from "./evidence-client";

type WorkspaceTab = "audit" | "evidence" | "cli";
type InputMode = "url" | "html";
type FilterTab = "all" | AuditCategory | "passed";
type OutputTab = "prompt" | "brief" | "json";

interface AuditResponse {
  report: AuditReport;
  fixPrompt: string;
  briefMarkdown: string;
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
  const [html, setHtml] = useState("");
  const [label, setLabel] = useState("uploaded.html");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AuditResponse | null>(null);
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

  function handleFormSubmit(event: FormEvent) {
    event.preventDefault();
    if (mode === "url") {
      void submitAudit({ mode: "url", url });
    } else {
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
    if (!result) return "";
    if (outputTab === "prompt") return result.fixPrompt;
    if (outputTab === "brief") return result.briefMarkdown;
    return JSON.stringify(result.report, null, 2);
  }, [result, outputTab]);

  const activeDownloadName =
    outputTab === "prompt"
      ? "apppulse-fix-prompt.txt"
      : outputTab === "brief"
        ? "BRIEF.md"
        : "apppulse-report.json";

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
            ["cli", "CLI & GitHub Action"]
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

      <div className={workspaceTab === "cli" ? "block" : "hidden"} aria-hidden={workspaceTab !== "cli"}>
        <CliGuideClient />
      </div>

      <div className={workspaceTab === "audit" ? "space-y-6" : "hidden"} aria-hidden={workspaceTab !== "audit"}>
        <section className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div role="tablist" aria-label="Audit input mode" className="inline-flex rounded-lg bg-[#eef1f7] p-1 gap-1">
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
            {mode === "url" ? (
              <label htmlFor="audit-target-url" className="block space-y-1.5">
                <span className="text-sm font-semibold text-[#182339]">Target URL (HTTPS only)</span>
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
                  DNS-pinned SSRF guard enabled: follows up to 3 public HTTPS redirects, scans same-origin JS bundles for leaked secrets, and blocks private IPs or payloads over 2 MB.
                </span>
              </label>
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
                {loading ? "Running Audit..." : "Run Audit"}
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

        {result && (
          <>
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
