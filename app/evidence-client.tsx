"use client";

import { useMemo, useRef, useState, type ChangeEvent } from "react";
import type { BundleComparisonResult, EvidenceBundle, VisualDiffEntry } from "@/lib/bundle";

type OutputTab = "prompt" | "brief" | "json";
type DiffViewMode = "side-by-side" | "swipe" | "onion";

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

const REPO_URL = "https://github.com/hmm237/apppulse-qa";
const OMITTED_PNG_PLACEHOLDER = "[omitted — enable 'Include base64 PNGs' to export raw images]";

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

function stripBase64FromComparison(comparison: BundleComparisonResult) {
  return {
    ...comparison,
    visualDiffs: comparison.visualDiffs.map(diff => ({
      ...diff,
      baselinePngBase64: diff.baselinePngBase64 ? OMITTED_PNG_PLACEHOLDER : undefined,
      candidatePngBase64: diff.candidatePngBase64 ? OMITTED_PNG_PLACEHOLDER : undefined,
      diffPngBase64: diff.diffPngBase64 ? OMITTED_PNG_PLACEHOLDER : undefined
    }))
  };
}

function stripBase64FromBundle(bundle: EvidenceBundle) {
  return {
    ...bundle,
    captures: {
      ...(bundle.captures.desktop
        ? {
            desktop: {
              ...bundle.captures.desktop,
              pngBase64: bundle.captures.desktop.pngBase64 ? OMITTED_PNG_PLACEHOLDER : ""
            }
          }
        : {}),
      ...(bundle.captures.mobile
        ? {
            mobile: {
              ...bundle.captures.mobile,
              pngBase64: bundle.captures.mobile.pngBase64 ? OMITTED_PNG_PLACEHOLDER : ""
            }
          }
        : {})
    }
  };
}

function InteractiveVisualDiff({
  diff,
  onZoom
}: {
  diff: VisualDiffEntry;
  onZoom: (src: string, title: string) => void;
}) {
  const [viewMode, setViewMode] = useState<DiffViewMode>("side-by-side");
  const [splitPercent, setSplitPercent] = useState<number>(50);
  const [opacityPercent, setOpacityPercent] = useState<number>(50);

  const baseSrc = diff.baselinePngBase64 ? `data:image/png;base64,${diff.baselinePngBase64}` : null;
  const candSrc = diff.candidatePngBase64 ? `data:image/png;base64,${diff.candidatePngBase64}` : null;
  const diffSrc = diff.diffPngBase64 ? `data:image/png;base64,${diff.diffPngBase64}` : null;
  const canOverlay = Boolean(baseSrc && candSrc);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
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

        {canOverlay && (
          <div className="inline-flex rounded-lg bg-[#eef1f7] p-0.5 gap-0.5" role="group" aria-label={`${diff.viewport} diff view mode`}>
            {(
              [
                ["side-by-side", "Side-by-Side"],
                ["swipe", "Swipe"],
                ["onion", "Onion Skin"]
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={viewMode === key}
                onClick={() => setViewMode(key)}
                className={`px-2 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                  viewMode === key ? "bg-white text-[#182339] shadow-sm" : "text-[#59667c]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {diff.error && <p className="text-xs text-[#9d2940]">{diff.error}</p>}

      {viewMode === "side-by-side" || !canOverlay ? (
        <div className="grid sm:grid-cols-3 gap-3">
          {(
            [
              ["Baseline", baseSrc, "Not captured."],
              ["Candidate", candSrc, "Not captured."],
              ["Pixel Diff (red = changed)", diffSrc, "Diff unavailable."]
            ] as const
          ).map(([caption, src, emptyMsg]) => (
            <figure key={caption} className="rounded-lg border border-[#dee5f0] bg-[#f7f9fc] overflow-hidden">
              <figcaption className="px-3 py-1.5 text-xs font-semibold border-b border-[#dee5f0] flex items-center justify-between gap-2">
                <span>{caption}</span>
                {src && (
                  <button
                    type="button"
                    onClick={() => onZoom(src, `${diff.viewport} — ${caption}`)}
                    className="text-[11px] text-[#3b46c9] hover:underline cursor-pointer"
                  >
                    Zoom
                  </button>
                )}
              </figcaption>
              {src ? (
                <button
                  type="button"
                  onClick={() => onZoom(src, `${diff.viewport} — ${caption}`)}
                  className="block w-full cursor-zoom-in"
                  aria-label={`Zoom ${diff.viewport} ${caption} screenshot`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={src}
                    alt={`${caption} ${diff.viewport} screenshot`}
                    className="w-full h-auto object-contain"
                  />
                </button>
              ) : (
                <p className="p-3 text-xs text-[#59667c]">{emptyMsg}</p>
              )}
            </figure>
          ))}
        </div>
      ) : viewMode === "swipe" && baseSrc && candSrc ? (
        <div className="rounded-lg border border-[#dee5f0] bg-[#f7f9fc] p-3 space-y-2.5">
          <div className="relative w-full max-w-2xl mx-auto overflow-hidden rounded border border-[#d3dceb] bg-white">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={baseSrc} alt={`Baseline ${diff.viewport}`} className="block w-full h-auto" />
            <div
              className="absolute inset-0 overflow-hidden"
              style={{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={candSrc} alt={`Candidate ${diff.viewport}`} className="block w-full h-auto" />
            </div>
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-[#3b46c9] pointer-events-none"
              style={{ left: `${splitPercent}%` }}
            />
          </div>
          <label className="flex items-center gap-3 max-w-2xl mx-auto text-xs text-[#455269]">
            <span className="font-semibold">Candidate ({splitPercent}%)</span>
            <input
              type="range"
              min={0}
              max={100}
              value={splitPercent}
              onChange={e => setSplitPercent(Number(e.target.value))}
              aria-label={`Swipe split percentage for ${diff.viewport}`}
              className="flex-1"
            />
            <span className="font-semibold">Baseline</span>
          </label>
        </div>
      ) : (
        baseSrc &&
        candSrc && (
          <div className="rounded-lg border border-[#dee5f0] bg-[#f7f9fc] p-3 space-y-2.5">
            <div className="relative w-full max-w-2xl mx-auto overflow-hidden rounded border border-[#d3dceb] bg-white">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={baseSrc} alt={`Baseline ${diff.viewport}`} className="block w-full h-auto" />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={candSrc}
                alt={`Candidate ${diff.viewport}`}
                className="absolute inset-0 block w-full h-auto"
                style={{ opacity: opacityPercent / 100 }}
              />
            </div>
            <label className="flex items-center gap-3 max-w-2xl mx-auto text-xs text-[#455269]">
              <span className="font-semibold">Baseline</span>
              <input
                type="range"
                min={0}
                max={100}
                value={opacityPercent}
                onChange={e => setOpacityPercent(Number(e.target.value))}
                aria-label={`Candidate opacity for ${diff.viewport}`}
                className="flex-1"
              />
              <span className="font-semibold">Candidate ({opacityPercent}%)</span>
            </label>
          </div>
        )
      )}
    </div>
  );
}

export function EvidenceClient() {
  const baselineInputRef = useRef<HTMLInputElement | null>(null);
  const candidateInputRef = useRef<HTMLInputElement | null>(null);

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
  const [includeBase64InJson, setIncludeBase64InJson] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [zoomedImage, setZoomedImage] = useState<{ src: string; title: string } | null>(null);

  function clearSlot(slot: "baseline" | "candidate") {
    if (slot === "baseline") {
      setBaselineRaw("");
      setBaselineName("");
      if (baselineInputRef.current) baselineInputRef.current.value = "";
    } else {
      setCandidateRaw("");
      setCandidateName("");
      if (candidateInputRef.current) candidateInputRef.current.value = "";
    }
    setError(null);
  }

  function resetAll() {
    clearSlot("baseline");
    clearSlot("candidate");
    setTolerance("0.1");
    setSingleResult(null);
    setCompareResult(null);
    setError(null);
  }

  async function handleFilePick(
    event: ChangeEvent<HTMLInputElement>,
    slot: "baseline" | "candidate"
  ) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setSingleResult(null);
      setCompareResult(null);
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
        setSingleResult(null);
        setCompareResult(null);
        setError(typeof data?.error === "string" ? data.error : "Comparison failed.");
        return;
      }
      setSingleResult(null);
      setCompareResult(data as CompareResponse);
      setOutputTab("prompt");
    } catch {
      setSingleResult(null);
      setCompareResult(null);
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
        setSingleResult(null);
        setCompareResult(null);
        setError(typeof data?.error === "string" ? data.error : "Could not inspect bundle.");
        return;
      }
      setCompareResult(null);
      setSingleResult(data as SingleResponse);
      setOutputTab("prompt");
    } catch {
      setSingleResult(null);
      setCompareResult(null);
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
      setSingleResult(null);
      setCompareResult(null);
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
      setSingleResult(null);
      setCompareResult(null);
      setError("Uploaded file is not valid JSON.");
    }
  }

  async function handleLoadSampleDemo() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/sample-bundles", { cache: "no-store" });
      if (!res.ok) {
        setSingleResult(null);
        setCompareResult(null);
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
      setSingleResult(null);
      setCompareResult(null);
      setError("Network error while loading sample regression demo.");
    } finally {
      setLoading(false);
    }
  }

  const activeOutputText = useMemo(() => {
    if (compareResult) {
      if (outputTab === "prompt") return compareResult.fixPrompt;
      if (outputTab === "brief") return compareResult.briefMarkdown;
      const jsonPayload = includeBase64InJson
        ? compareResult.comparison
        : stripBase64FromComparison(compareResult.comparison);
      return JSON.stringify(jsonPayload, null, 2);
    }
    if (singleResult) {
      if (outputTab === "prompt") return singleResult.fixPrompt;
      if (outputTab === "brief") return singleResult.briefMarkdown;
      const jsonPayload = includeBase64InJson
        ? singleResult.bundle
        : stripBase64FromBundle(singleResult.bundle);
      return JSON.stringify(jsonPayload, null, 2);
    }
    return "";
  }, [compareResult, singleResult, outputTab, includeBase64InJson]);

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
          <div className="space-y-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="evidence-baseline-file" className="text-xs font-semibold text-[#182339] truncate">
                Baseline Bundle (.json)
              </label>
              {baselineRaw && (
                <button
                  type="button"
                  onClick={() => clearSlot("baseline")}
                  className="text-[11px] text-[#9d2940] hover:underline cursor-pointer shrink-0"
                >
                  Clear
                </button>
              )}
            </div>
            <input
              ref={baselineInputRef}
              id="evidence-baseline-file"
              name="baselineBundle"
              type="file"
              accept=".json,application/json"
              onChange={e => void handleFilePick(e, "baseline")}
              className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-1.5 text-sm"
            />
            {baselineName && (
              <p className="text-[11px] text-[#176044] truncate" title={baselineName}>
                Loaded: {baselineName}
              </p>
            )}
          </div>

          <div className="space-y-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="evidence-candidate-file" className="text-xs font-semibold text-[#182339] truncate">
                Candidate Bundle (.json)
              </label>
              {candidateRaw && (
                <button
                  type="button"
                  onClick={() => clearSlot("candidate")}
                  className="text-[11px] text-[#9d2940] hover:underline cursor-pointer shrink-0"
                >
                  Clear
                </button>
              )}
            </div>
            <input
              ref={candidateInputRef}
              id="evidence-candidate-file"
              name="candidateBundle"
              type="file"
              accept=".json,application/json"
              onChange={e => void handleFilePick(e, "candidate")}
              className="w-full rounded-lg border border-[#c9d3e5] bg-white px-3 py-1.5 text-sm"
            />
            {candidateName && (
              <p className="text-[11px] text-[#176044] truncate" title={candidateName}>
                Loaded: {candidateName}
              </p>
            )}
          </div>

          <label htmlFor="evidence-tolerance" className="block space-y-1 min-w-0">
            <span className="block text-xs font-semibold text-[#182339] truncate">Pixel Tolerance (0–5%)</span>
            <input
              id="evidence-tolerance"
              name="pixelTolerance"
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

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRun()}
            disabled={loading}
            className="btn-primary text-sm"
          >
            {loading ? "Processing..." : baselineRaw && candidateRaw ? "Compare Bundles" : "Inspect Bundle"}
          </button>
          {(baselineRaw || candidateRaw || compareResult || singleResult) && (
            <button type="button" onClick={resetAll} disabled={loading} className="btn-secondary text-sm">
              Reset All
            </button>
          )}
        </div>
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
              <h3 className="font-bold text-[#182339]">Interactive Visual Diff (Pixelmatch)</h3>
            </div>
            <div className="p-5 space-y-6">
              {compareResult.comparison.visualDiffs.map(diff => (
                <InteractiveVisualDiff
                  key={diff.viewport}
                  diff={diff}
                  onZoom={(src, title) => setZoomedImage({ src, title })}
                />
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
          {outputTab === "json" && (
            <div className="px-5 pt-3 flex items-center justify-between gap-2 text-xs text-[#59667c]">
              <label htmlFor="evidence-include-pngs" className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  id="evidence-include-pngs"
                  name="includeBase64Pngs"
                  type="checkbox"
                  checked={includeBase64InJson}
                  onChange={e => setIncludeBase64InJson(e.target.checked)}
                />
                <span>Include base64 PNGs in JSON (off by default to keep clipboard &amp; LLM context compact)</span>
              </label>
            </div>
          )}
          <div className="p-4">
            <pre className="code-panel">{activeOutputText}</pre>
          </div>
        </section>
      )}

      {zoomedImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={zoomedImage.title}
          onClick={() => setZoomedImage(null)}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div
            onClick={e => e.stopPropagation()}
            className="bg-white rounded-xl max-w-5xl max-h-[90vh] overflow-auto shadow-2xl border border-[#dee5f0]"
          >
            <div className="px-4 py-2.5 border-b border-[#dee5f0] flex items-center justify-between gap-4">
              <span className="text-sm font-bold text-[#182339] capitalize">{zoomedImage.title}</span>
              <button
                type="button"
                onClick={() => setZoomedImage(null)}
                className="btn-secondary text-xs py-1 px-2.5"
              >
                Close
              </button>
            </div>
            <div className="p-4 bg-[#f7f9fc]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={zoomedImage.src} alt={zoomedImage.title} className="max-w-full h-auto mx-auto" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const CLI_SNIPPETS = [
  {
    id: "gha",
    title: "1. GitHub PR Bot (1-step Reusable Action — posts score, visual diff & AI Fix Prompt on PRs)",
    code: `name: AppPulse QA PR Gate
on: [pull_request]
permissions:
  contents: read
  pull-requests: write
jobs:
  qa:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: hmm237/apppulse-qa@main
        with:
          url: https://your-preview.example
          baseline: .apppulse/baseline.json   # optional visual regression baseline
          tolerance: "0.1"
          post-comment: "true"
          fail-on-regression: "true"`
  },
  {
    id: "mcp",
    title: "2. MCP Server for Cursor, Claude Code & Antigravity (zero server cost)",
    code: `{
  "mcpServers": {
    "apppulse-qa": {
      "command": "npx",
      "args": ["--yes", "tsx", "/path/to/apppulse-qa/bin/apppulse-mcp.ts"]
    }
  }
}`
  },
  {
    id: "setup",
    title: "3. Local CLI setup (static, sitemap crawl, Playwright runtime & bundle diff)",
    code: `git clone ${REPO_URL}.git
cd apppulse-qa && npm ci
npm run cli -- static https://example.com --brief BRIEF.md --prompt fix.txt
npm run cli -- site https://example.com --max-pages 8 --prompt site-fix.txt`
  },
  {
    id: "run",
    title: "4. Universal Playwright runtime + visual bundle",
    code: `npm i -D playwright && npx playwright install chromium
npm run cli -- run http://127.0.0.1:3000 --allow-local --out apppulse-bundle.json --pr-comment pr-comment.md`
  },
  {
    id: "compare",
    title: "5. Compare baseline vs. candidate bundles",
    code: `npm run cli -- compare baseline.json candidate.json --tolerance 0.1 --out diff.json --prompt fix.txt --pr-comment pr-comment.md`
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold text-[#182339]">GitHub PR Bot, MCP Server &amp; BYO Playwright CLI</h2>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-secondary text-xs py-1 px-2.5"
          >
            View on GitHub ↗
          </a>
        </div>
        <p className="text-sm text-[#59667c]">
          Automate pull-request QA comments with <code className="font-mono text-xs bg-[#eef1f7] px-1.5 py-0.5 rounded">uses: hmm237/apppulse-qa@main</code>,
          connect AI coding agents via the local <strong>MCP Server</strong> (<code className="font-mono text-xs bg-[#eef1f7] px-1.5 py-0.5 rounded">audit_url</code>,{" "}
          <code className="font-mono text-xs bg-[#eef1f7] px-1.5 py-0.5 rounded">audit_sitemap</code>, <code className="font-mono text-xs bg-[#eef1f7] px-1.5 py-0.5 rounded">compare_bundles</code>),
          or upload <code className="font-mono text-xs bg-[#eef1f7] px-1.5 py-0.5 rounded">apppulse-bundle.json</code> into <strong>Evidence &amp; Visual Diff</strong>.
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
