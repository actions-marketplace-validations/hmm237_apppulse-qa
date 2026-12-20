"use client";

import { useMemo, useState, type ChangeEvent } from "react";
import type { BundleComparisonResult, EvidenceBundle } from "@/lib/bundle";

type OutputTab = "prompt" | "brief" | "json";

interface SingleResponse {
  bundle: EvidenceBundle;
  fixPrompt: string;
  briefMarkdown: string;
}

interface CompareResponse {
  baseline: EvidenceBundle;
  candidate: EvidenceBundle;
  comparison: BundleComparisonResult;
  fixPrompt: string;
  briefMarkdown: string;
}

function verdictBadgeClass(verdict: BundleComparisonResult["verdict"]): string {
  if (verdict === "PASS") return "badge badge-ready";
  if (verdict === "REGRESSION") return "badge badge-blocked";
  return "badge badge-review";
}

function readinessBadgeClass(readiness: EvidenceBundle["readiness"]): string {
  if (readiness === "READY") return "badge badge-ready";
  if (readiness === "BLOCKED") return "badge badge-blocked";
  if (readiness === "NEEDS REVIEW") return "badge badge-review";
  return "badge badge-incomplete";
}

export function EvidenceClient() {
  const [baselineRaw, setBaselineRaw] = useState<string>("");
  const [baselineName, setBaselineName] = useState<string>("");
  const [candidateRaw, setCandidateRaw] = useState<string>("");
  const [candidateName, setCandidateName] = useState<string>("");
  const [tolerance, setTolerance] = useState<string>("0.1");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [singleResult, setSingleResult] = useState<SingleResponse | null>(null);
  const [compareResult, setCompareResult] = useState<CompareResponse | null>(null);
  const [outputTab, setOutputTab] = useState<OutputTab>("prompt");
  const [copied, setCopied] = useState<string | null>(null);

  async function handleFilePick(
    event: ChangeEvent<HTMLInputElement>,
    slot: "baseline" | "candidate"
  ) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setError("Bundle JSON file must be 4 MB or smaller.");
      return;
    }
    const text = await file.text();
    if (slot === "baseline") {
      setBaselineRaw(text);
      setBaselineName(file.name);
    } else {
      setCandidateRaw(text);
      setCandidateName(file.name);
    }
    setError(null);
  }

  async function submitCompare(baseObj: unknown, candObj: unknown, tol: string) {
    setLoading(true);
    setError(null);
    setCopied(null);
    try {
      const response = await fetch("/api/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "compare",
          baseline: baseObj,
          candidate: candObj,
          tolerance: Number(tol)
        })
      });
      const data = await response.json();
      if (!response.ok) {
        setError(typeof data?.error === "string" ? data.error : "Comparison failed.");
        return;
      }
      setSingleResult(null);
      setCompareResult(data as CompareResponse);
      setOutputTab("prompt");
    } catch {
      setError("Network error while comparing bundles.");
    } finally {
      setLoading(false);
    }
  }

  async function submitSingle(bundleObj: unknown) {
    setLoading(true);
    setError(null);
    setCopied(null);
    try {
      const response = await fetch("/api/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "single", bundle: bundleObj })
      });
      const data = await response.json();
      if (!response.ok) {
        setError(typeof data?.error === "string" ? data.error : "Could not inspect bundle.");
        return;
      }
      setCompareResult(null);
      setSingleResult(data as SingleResponse);
      setOutputTab("prompt");
    } catch {
      setError("Network error while inspecting bundle.");
    } finally {
      setLoading(false);
    }
  }

  async function handleRun() {
    setError(null);
    const hasBase = Boolean(baselineRaw.trim());
    const hasCand = Boolean(candidateRaw.trim());
    if (!hasBase && !hasCand) {
      setError("Upload at least one apppulse-bundle.json file, or click Load Sample Regression Demo.");
      return;
    }
    try {
      if (hasBase && hasCand) {
        await submitCompare(JSON.parse(baselineRaw), JSON.parse(candidateRaw), tolerance);
      } else {
        const only = JSON.parse(hasCand ? candidateRaw : baselineRaw);
        await submitSingle(only);
      }
    } catch {
      setError("Uploaded file is not valid JSON.");
    }
  }

  async function handleLoadSampleDemo() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/sample-bundles", { cache: "no-store" });
      if (!res.ok) {
        setError("Failed to load sample bundles.");
        return;
      }
      const { baseline, candidate } = (await res.json()) as {
        baseline: EvidenceBundle;
        candidate: EvidenceBundle;
      };
      setBaselineName("sample-baseline-v1.4.0.json");
      setCandidateName("sample-candidate-v1.5.0-rc1.json");
      setBaselineRaw(JSON.stringify(baseline));
      setCandidateRaw(JSON.stringify(candidate));
      await submitCompare(baseline, candidate, tolerance);
    } catch {
      setError("Network error while loading sample regression demo.");
    } finally {
      setLoading(false);
    }
  }

  const activeOutputText = useMemo(() => {
    if (compareResult) {
      if (outputTab === "prompt") return compareResult.fixPrompt;
      if (outputTab === "brief") return compareResult.briefMarkdown;
      return JSON.stringify(compareResult.comparison, null, 2);
    }
    if (singleResult) {
      if (outputTab === "prompt") return singleResult.fixPrompt;
      if (outputTab === "brief") return singleResult.briefMarkdown;
      return JSON.stringify(singleResult.bundle, null, 2);
    }
    return "";
  }, [compareResult, singleResult, outputTab]);

  async function handleCopy() {
    if (!activeOutputText) return;
    try {
      await navigator.clipboard.writeText(activeOutputText);
      setCopied(outputTab);
      setTimeout(() => setCopied(current => (current === outputTab ? null : current)), 1800);
    } catch {
      setError("Could not copy to clipboard.");
    }
  }

  function handleDownload() {
    if (!activeOutputText) return;
    const filename =
      outputTab === "prompt"
        ? "apppulse-bundle-fix-prompt.txt"
        : outputTab === "brief"
          ? "BRIEF.md"
          : compareResult
            ? "apppulse-diff.json"
            : "apppulse-bundle.json";
    const mime = outputTab === "json" ? "application/json" : outputTab === "brief" ? "text/markdown" : "text/plain";
    const blob = new Blob([activeOutputText], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <section className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-bold text-[#182339]">Evidence Bundle &amp; Visual Regression Diff</h2>
            <p className="text-xs text-[#59667c]">
              Upload 1 bundle to inspect a single run, or 2 bundles (Baseline + Candidate) to diff runtime checks and screenshots.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleLoadSampleDemo()}
            disabled={loading}
            className="btn-secondary text-sm"
          >
            Load Sample Regression Demo
          </button>
        </div>

        <div className="grid sm:grid-cols-3 gap-3 items-end">
          <label className="block space-y-1 min-w-0">
            <span className="block text-xs font-semibold text-[#182339] truncate">
              Baseline Bundle (.json) {baselineName ? `· ${baselineName}` : ""}
            </span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={e => void handleFilePick(e, "baseline")}
              className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-1.5 text-sm"
            />
          </label>
          <label className="block space-y-1 min-w-0">
            <span className="block text-xs font-semibold text-[#182339] truncate">
              Candidate Bundle (.json) {candidateName ? `· ${candidateName}` : ""}
            </span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={e => void handleFilePick(e, "candidate")}
              className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-1.5 text-sm"
            />
          </label>
          <label className="block space-y-1 min-w-0">
            <span className="block text-xs font-semibold text-[#182339] truncate">Pixel Tolerance (0–5%)</span>
            <input
              type="number"
              min="0"
              max="5"
              step="0.1"
              value={tolerance}
              onChange={e => setTolerance(e.target.value)}
              className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-2 text-sm"
            />
          </label>
        </div>

        {error && (
          <div role="alert" className="rounded-lg bg-[#fff0f2] border border-[#f6c8d1] px-3 py-2 text-sm text-[#8c253b]">
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={() => void handleRun()}
          disabled={loading}
          className="btn-primary text-sm"
        >
          {loading ? "Processing..." : baselineRaw && candidateRaw ? "Compare Bundles" : "Inspect Bundle"}
        </button>
      </section>

      {compareResult && (
        <>
          <section className="card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={verdictBadgeClass(compareResult.comparison.verdict)}>
                    <span className="badge-dot" aria-hidden="true" />
                    {compareResult.comparison.verdict}
                  </span>
                  <span className="text-xs text-[#59667c]">
                    {compareResult.baseline.buildLabel ?? "Baseline"} → {compareResult.candidate.buildLabel ?? "Candidate"}
                  </span>
                </div>
                <h3 className="text-lg font-bold text-[#182339] break-all">
                  {compareResult.candidate.targetUrl}
                </h3>
              </div>

              <div className="text-right">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#59667c]">Score Delta</p>
                <p className="text-3xl font-extrabold text-[#182339]">
                  {compareResult.comparison.scoreDelta >= 0 ? "+" : ""}
                  {compareResult.comparison.scoreDelta}
                </p>
                <p className="text-xs text-[#59667c]">
                  {compareResult.baseline.score} → {compareResult.candidate.score}/100
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                <p className="text-xs text-[#59667c] font-semibold">New Static Blockers</p>
                <p className="text-2xl font-bold text-[#9d2940]">
                  {compareResult.comparison.staticDiff.newBlockers.length}
                </p>
              </div>
              <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                <p className="text-xs text-[#59667c] font-semibold">New Static Warnings</p>
                <p className="text-2xl font-bold text-[#765407]">
                  {compareResult.comparison.staticDiff.newWarnings.length}
                </p>
              </div>
              <div className="rounded-lg border border-[#dee5f0] bg-[#fcfdff] p-3">
                <p className="text-xs text-[#59667c] font-semibold">Resolved Issues</p>
                <p className="text-2xl font-bold text-[#176044]">
                  {compareResult.comparison.staticDiff.resolvedIssues.length}
                </p>
              </div>
            </div>
          </section>

          <section className="card overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#dee5f0]">
              <h3 className="font-bold text-[#182339]">Side-by-Side Visual Diff (Pixelmatch)</h3>
            </div>
            <div className="p-5 space-y-6">
              {compareResult.comparison.visualDiffs.map(diff => (
                <div key={diff.viewport} className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-sm capitalize text-[#182339]">
                      {diff.viewport} viewport
                    </span>
                    <span
                      className={
                        diff.status === "unchanged"
                          ? "badge badge-ready"
                          : diff.status === "changed"
                            ? "badge badge-warning"
                            : diff.status === "error"
                              ? "badge badge-blocked"
                              : "badge badge-info"
                      }
                    >
                      <span className="badge-dot" aria-hidden="true" />
                      {diff.status}
                      {diff.percent !== null ? ` · ${diff.percent}% (${diff.changedPixels} px)` : ""}
                    </span>
                  </div>
                  {diff.error && <p className="text-xs text-[#9d2940]">{diff.error}</p>}
                  <div className="grid sm:grid-cols-3 gap-3">
                    <figure className="rounded-lg border border-[#dee5f0] bg-[#f7f9fc] overflow-hidden">
                      <figcaption className="px-3 py-1.5 text-xs font-semibold border-b border-[#dee5f0]">
                        Baseline
                      </figcaption>
                      {diff.baselinePngBase64 ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={`data:image/png;base64,${diff.baselinePngBase64}`}
                          alt={`Baseline ${diff.viewport} screenshot`}
                          className="w-full h-auto object-contain"
                        />
                      ) : (
                        <p className="p-3 text-xs text-[#59667c]">Not captured.</p>
                      )}
                    </figure>
                    <figure className="rounded-lg border border-[#dee5f0] bg-[#f7f9fc] overflow-hidden">
                      <figcaption className="px-3 py-1.5 text-xs font-semibold border-b border-[#dee5f0]">
                        Candidate
                      </figcaption>
                      {diff.candidatePngBase64 ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={`data:image/png;base64,${diff.candidatePngBase64}`}
                          alt={`Candidate ${diff.viewport} screenshot`}
                          className="w-full h-auto object-contain"
                        />
                      ) : (
                        <p className="p-3 text-xs text-[#59667c]">Not captured.</p>
                      )}
                    </figure>
                    <figure className="rounded-lg border border-[#dee5f0] bg-[#f7f9fc] overflow-hidden">
                      <figcaption className="px-3 py-1.5 text-xs font-semibold border-b border-[#dee5f0]">
                        Pixel Diff (red = changed)
                      </figcaption>
                      {diff.diffPngBase64 ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={`data:image/png;base64,${diff.diffPngBase64}`}
                          alt={`Diff ${diff.viewport} screenshot`}
                          className="w-full h-auto object-contain"
                        />
                      ) : (
                        <p className="p-3 text-xs text-[#59667c]">Diff unavailable.</p>
                      )}
                    </figure>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="card overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#dee5f0]">
              <h3 className="font-bold text-[#182339]">Runtime Check Diff</h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse text-left">
                <thead className="bg-[#f8f9fe] text-xs text-[#59667c]">
                  <tr>
                    <th className="px-4 py-2.5 border-b border-[#dee5f0]">Check</th>
                    <th className="px-4 py-2.5 border-b border-[#dee5f0]">Baseline</th>
                    <th className="px-4 py-2.5 border-b border-[#dee5f0]">Candidate</th>
                    <th className="px-4 py-2.5 border-b border-[#dee5f0]">Change</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#dee5f0]">
                  {compareResult.comparison.runtimeDiffs.map(row => (
                    <tr key={row.name}>
                      <td className="px-4 py-2.5 font-medium text-[#182339]">{row.name}</td>
                      <td className="px-4 py-2.5 text-[#59667c]">{row.previous?.status ?? "—"}</td>
                      <td className="px-4 py-2.5 text-[#59667c]">{row.current?.status ?? "—"}</td>
                      <td className="px-4 py-2.5">
                        <span
                          className={
                            row.change === "Newly failed"
                              ? "badge badge-blocker"
                              : row.change === "Now passing" || row.change === "Passing in both"
                                ? "badge badge-pass"
                                : "badge badge-info"
                          }
                        >
                          <span className="badge-dot" aria-hidden="true" />
                          {row.change}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {singleResult && (
        <section className="card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <span className={readinessBadgeClass(singleResult.bundle.readiness)}>
                <span className="badge-dot" aria-hidden="true" />
                {singleResult.bundle.readiness}
              </span>
              <h3 className="mt-1 text-lg font-bold text-[#182339] break-all">
                {singleResult.bundle.targetUrl}
              </h3>
            </div>
            <p className="text-3xl font-extrabold text-[#182339]">
              {singleResult.bundle.score}
              <span className="text-base font-semibold text-[#59667c]">/100</span>
            </p>
          </div>
          <ul className="divide-y divide-[#dee5f0] border border-[#dee5f0] rounded-lg overflow-hidden">
            {singleResult.bundle.runtimeChecks.map(check => (
              <li key={check.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-medium text-[#182339]">{check.name}</span>
                <span className={check.status === "passed" ? "badge badge-pass" : "badge badge-blocker"}>
                  <span className="badge-dot" aria-hidden="true" />
                  {check.status}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(compareResult || singleResult) && (
        <section className="card overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#dee5f0] flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-bold text-[#182339]">Agent Outputs</h3>
            <div className="flex flex-wrap items-center gap-2">
              <div role="tablist" aria-label="Bundle output format" className="inline-flex rounded-lg bg-[#eef1f7] p-1 gap-1">
                {(
                  [
                    ["prompt", "AI Fix Prompt"],
                    ["brief", "BRIEF.md"],
                    ["json", compareResult ? "Diff JSON" : "Bundle JSON"]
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
      )}
    </div>
  );
}

const CLI_SNIPPETS = [
  {
    id: "static",
    title: "1. Static audit (URL or local HTML)",
    code: `npm run cli -- static https://example.com --brief BRIEF.md --prompt fix.txt
npm run cli -- static ./index.html --out report.json --fail-on blocker`
  },
  {
    id: "run",
    title: "2. Universal Playwright runtime + visual bundle",
    code: `npm i -D playwright && npx playwright install chromium
npm run cli -- run http://127.0.0.1:3000 --allow-local --out apppulse-bundle.json --build v1.0.0`
  },
  {
    id: "compare",
    title: "3. Compare baseline vs. candidate bundles",
    code: `npm run cli -- compare baseline.json candidate.json --tolerance 0.1 --out diff.json --prompt fix.txt`
  },
  {
    id: "gha",
    title: "4. GitHub Actions CI workflow (zero server cost)",
    code: `name: AppPulse QA
on: [pull_request]
jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - run: npm i -D playwright && npx playwright install --with-deps chromium
      - run: npx tsx bin/apppulse-cli.ts run https://your-preview.example --out apppulse-bundle.json
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: apppulse-bundle
          path: apppulse-bundle.json`
  }
];

export function CliGuideClient() {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function copySnippet(id: string, code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(id);
      setTimeout(() => setCopiedId(current => (current === id ? null : current)), 1800);
    } catch {
      // Ignore clipboard permission errors in restricted contexts.
    }
  }

  return (
    <div className="space-y-4">
      <section className="card p-5 space-y-2">
        <h2 className="font-bold text-[#182339]">Bring-Your-Own Runner (CLI &amp; GitHub Actions)</h2>
        <p className="text-sm text-[#59667c]">
          Keep your cloud hosting free by running headless Chromium on your own machine or GitHub Actions CI,
          then uploading <code className="font-mono text-xs bg-[#eef1f7] px-1.5 py-0.5 rounded">apppulse-bundle.json</code>{" "}
          into the <strong>Evidence &amp; Visual Diff</strong> tab.
        </p>
      </section>

      {CLI_SNIPPETS.map(item => (
        <section key={item.id} className="card overflow-hidden">
          <div className="px-5 py-3 border-b border-[#dee5f0] flex items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-[#182339]">{item.title}</h3>
            <button
              type="button"
              onClick={() => void copySnippet(item.id, item.code)}
              className="btn-secondary text-xs py-1 px-2.5"
            >
              {copiedId === item.id ? "Copied!" : "Copy"}
            </button>
          </div>
          <div className="p-4">
            <pre className="code-panel">{item.code}</pre>
          </div>
        </section>
      ))}
    </div>
  );
}
