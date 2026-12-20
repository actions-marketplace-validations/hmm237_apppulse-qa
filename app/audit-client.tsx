"use client";

import { useMemo, useState, type ChangeEvent, type FormEvent } from "react";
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

export function AuditClient({ sampleHtml }: { sampleHtml: string }) {
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>("audit");
  const [mode, setMode] = useState<InputMode>("url");
  const [url, setUrl] = useState("");
  const [html, setHtml] = useState("");
  const [label, setLabel] = useState("uploaded.html");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AuditResponse | null>(null);
  const [filter, setFilter] = useState<FilterTab>("all");
  const [outputTab, setOutputTab] = useState<OutputTab>("prompt");
  const [copied, setCopied] = useState<string | null>(null);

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
        setError(typeof data?.error === "string" ? data.error : "Audit failed.");
        return;
      }
      setResult(data as AuditResponse);
      setFilter("all");
      setOutputTab("prompt");
    } catch {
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
      setError("Uploaded HTML file must be 2 MB or smaller.");
      return;
    }
    const text = await file.text();
    setMode("html");
    setLabel(file.name);
    setHtml(text);
    setError(null);
  }

  function handleLoadSample() {
    setMode("html");
    setLabel("sample-failing-app.html");
    setHtml(sampleHtml);
    void submitAudit({ mode: "html", html: sampleHtml, label: "sample-failing-app.html" });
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

      {workspaceTab === "evidence" && <EvidenceClient />}
      {workspaceTab === "cli" && <CliGuideClient />}
      {workspaceTab === "audit" && (
        <div className="space-y-6">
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

          <button type="button" onClick={handleLoadSample} disabled={loading} className="btn-secondary text-sm">
            Load Sample Failing App
          </button>
        </div>

        <form onSubmit={handleFormSubmit} className="space-y-4">
          {mode === "url" ? (
            <label className="block space-y-1.5">
              <span className="text-sm font-semibold text-[#182339]">Target URL (HTTPS only)</span>
              <input
                type="url"
                value={url}
                onChange={e => setUrl(e.target.value)}
                placeholder="https://example.com"
                required
                className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
              />
              <span className="block text-xs text-[#59667c]">
                DNS-pinned SSRF guard enabled: private IPs, redirects, and payloads over 2 MB are blocked.
              </span>
            </label>
          ) : (
            <div className="space-y-3">
              <div className="grid sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-sm font-semibold text-[#182339]">Label</span>
                  <input
                    type="text"
                    value={label}
                    onChange={e => setLabel(e.target.value)}
                    placeholder="index.html"
                    className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-sm font-semibold text-[#182339]">Upload .html file (max 2 MB)</span>
                  <input
                    type="file"
                    accept=".html,.htm,text/html"
                    onChange={e => void handleFileUpload(e)}
                    className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-1.5 text-sm"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-sm font-semibold text-[#182339]">HTML source</span>
                <textarea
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
                  </span>
                </div>
                <h2 className="text-lg font-bold text-[#182339] break-all">{result.report.target}</h2>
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
              <div className="flex flex-wrap gap-1.5">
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
      )}
    </div>
  );
}
