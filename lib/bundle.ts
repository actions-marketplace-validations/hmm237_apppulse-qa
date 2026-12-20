import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import { runStaticAudit, type AuditFinding, type AuditReport } from "./audit";
import {
  comparePng,
  compareResults,
  evaluateReadiness,
  validateTolerance,
  type CheckOutcome,
  type ReadinessVerdict,
  type ViewportName
} from "./quality";

export interface RuntimeCheckResult {
  id: string;
  name: string;
  status: "passed" | "failed" | "skipped";
  duration_ms: number;
  detail: string;
  evidence?: string;
}

export interface ViewportCapture {
  viewport: ViewportName;
  width: number;
  height: number;
  sha256: string;
  pngBase64?: string;
}

export interface EvidenceBundle {
  schema: "apppulse.bundle.v1";
  tool: "AppPulse QA";
  version: "0.2.0";
  createdAt: string;
  targetUrl: string;
  buildLabel?: string;
  environment?: string;
  staticAudit: AuditReport;
  runtimeChecks: RuntimeCheckResult[];
  captures: {
    desktop?: ViewportCapture;
    mobile?: ViewportCapture;
  };
  readiness: ReadinessVerdict;
  score: number;
}

export interface VisualDiffEntry {
  viewport: ViewportName;
  status: "unchanged" | "changed" | "missing" | "error";
  changedPixels: number | null;
  percent: number | null;
  tolerance: number;
  baselinePngBase64?: string;
  candidatePngBase64?: string;
  diffPngBase64?: string;
  error?: string;
}

export interface BundleComparisonResult {
  verdict: "PASS" | "REVIEW" | "REGRESSION";
  baselineTarget: string;
  candidateTarget: string;
  baselineBuild?: string;
  candidateBuild?: string;
  scoreDelta: number;
  runtimeDiffs: ReturnType<typeof compareResults<RuntimeCheckResult>>;
  staticDiff: {
    newBlockers: AuditFinding[];
    newWarnings: AuditFinding[];
    resolvedIssues: AuditFinding[];
  };
  visualDiffs: VisualDiffEntry[];
}

export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function computeBundleScoreAndReadiness(
  staticAudit: AuditReport,
  runtimeChecks: RuntimeCheckResult[]
): { readiness: ReadinessVerdict; score: number } {
  const outcomes: CheckOutcome[] = [];
  for (const finding of staticAudit.findings) {
    if (finding.severity === "blocker") outcomes.push("fail");
    else if (finding.severity === "warning") outcomes.push("review");
    else if (finding.severity === "pass") outcomes.push("pass");
  }
  let failedRuntimeChecks = 0;
  for (const check of runtimeChecks) {
    if (check.status === "failed") {
      outcomes.push("fail");
      failedRuntimeChecks += 1;
    } else if (check.status === "passed") {
      outcomes.push("pass");
    }
  }
  const readiness = evaluateReadiness(outcomes.length ? outcomes : ["pass"]);
  const score = Math.max(0, Math.min(100, staticAudit.score - failedRuntimeChecks * 15));
  return { readiness, score };
}

export function validateEvidenceBundle(input: unknown): EvidenceBundle {
  if (!input || typeof input !== "object") {
    throw new Error("Evidence bundle must be a JSON object.");
  }
  const obj = input as Record<string, unknown>;
  if (obj.schema !== "apppulse.bundle.v1") {
    throw new Error("Unsupported bundle schema. Expected 'apppulse.bundle.v1'.");
  }
  if (typeof obj.targetUrl !== "string" || !obj.targetUrl.trim()) {
    throw new Error("Evidence bundle is missing a valid 'targetUrl'.");
  }
  if (
    !obj.staticAudit ||
    typeof obj.staticAudit !== "object" ||
    !Array.isArray((obj.staticAudit as { findings?: unknown }).findings)
  ) {
    throw new Error("Evidence bundle is missing 'staticAudit.findings'.");
  }
  if (!Array.isArray(obj.runtimeChecks)) {
    throw new Error("Evidence bundle is missing 'runtimeChecks' array.");
  }
  if (!obj.captures || typeof obj.captures !== "object") {
    throw new Error("Evidence bundle is missing 'captures' object.");
  }
  const validReadiness: ReadinessVerdict[] = ["READY", "NEEDS REVIEW", "INCOMPLETE", "BLOCKED"];
  if (typeof obj.readiness !== "string" || !validReadiness.includes(obj.readiness as ReadinessVerdict)) {
    throw new Error("Evidence bundle has an invalid 'readiness' value.");
  }
  if (typeof obj.score !== "number" || !Number.isFinite(obj.score)) {
    throw new Error("Evidence bundle is missing a numeric 'score'.");
  }
  return obj as unknown as EvidenceBundle;
}

export function compareEvidenceBundles(
  baseline: EvidenceBundle,
  candidate: EvidenceBundle,
  toleranceInput: number | string = 0.1
): BundleComparisonResult {
  const tolerance = validateTolerance(toleranceInput);
  const runtimeDiffs = compareResults(baseline.runtimeChecks, candidate.runtimeChecks);

  const baselineIssues = new Map(
    baseline.staticAudit.findings
      .filter(f => f.severity === "blocker" || f.severity === "warning")
      .map(f => [f.id, f])
  );
  const candidateIssues = new Map(
    candidate.staticAudit.findings
      .filter(f => f.severity === "blocker" || f.severity === "warning")
      .map(f => [f.id, f])
  );

  const newBlockers: AuditFinding[] = [];
  const newWarnings: AuditFinding[] = [];
  const resolvedIssues: AuditFinding[] = [];

  for (const [id, finding] of candidateIssues) {
    if (!baselineIssues.has(id)) {
      if (finding.severity === "blocker") newBlockers.push(finding);
      else newWarnings.push(finding);
    }
  }
  for (const [id, finding] of baselineIssues) {
    if (!candidateIssues.has(id)) {
      resolvedIssues.push(finding);
    }
  }

  const visualDiffs: VisualDiffEntry[] = (["desktop", "mobile"] as const).map(viewport => {
    const before = baseline.captures[viewport];
    const after = candidate.captures[viewport];
    if (!before?.pngBase64 || !after?.pngBase64) {
      return {
        viewport,
        status: "missing",
        changedPixels: null,
        percent: null,
        tolerance,
        ...(before?.pngBase64 ? { baselinePngBase64: before.pngBase64 } : {}),
        ...(after?.pngBase64 ? { candidatePngBase64: after.pngBase64 } : {})
      };
    }
    try {
      const beforeBuf = Buffer.from(before.pngBase64, "base64");
      const afterBuf = Buffer.from(after.pngBase64, "base64");
      const result = comparePng(beforeBuf, afterBuf, tolerance);
      return {
        viewport,
        status: result.status,
        changedPixels: result.changedPixels,
        percent: Number(result.percent.toFixed(3)),
        tolerance,
        baselinePngBase64: before.pngBase64,
        candidatePngBase64: after.pngBase64,
        diffPngBase64: result.diff.toString("base64")
      };
    } catch (err) {
      return {
        viewport,
        status: "error",
        changedPixels: null,
        percent: null,
        tolerance,
        baselinePngBase64: before.pngBase64,
        candidatePngBase64: after.pngBase64,
        error: err instanceof Error ? err.message : "Failed to compare PNG screenshots."
      };
    }
  });

  const hasNewlyFailedRuntime = runtimeDiffs.some(d => d.change === "Newly failed");
  const hasVisualError = visualDiffs.some(v => v.status === "error");
  const hasVisualChange = visualDiffs.some(v => v.status === "changed");

  let verdict: BundleComparisonResult["verdict"] = "PASS";
  if (hasNewlyFailedRuntime || newBlockers.length > 0 || hasVisualError) {
    verdict = "REGRESSION";
  } else if (hasVisualChange || newWarnings.length > 0) {
    verdict = "REVIEW";
  }

  return {
    verdict,
    baselineTarget: baseline.targetUrl,
    candidateTarget: candidate.targetUrl,
    ...(baseline.buildLabel ? { baselineBuild: baseline.buildLabel } : {}),
    ...(candidate.buildLabel ? { candidateBuild: candidate.buildLabel } : {}),
    scoreDelta: candidate.score - baseline.score,
    runtimeDiffs,
    staticDiff: {
      newBlockers,
      newWarnings,
      resolvedIssues
    },
    visualDiffs
  };
}

function fillRect(
  png: PNG,
  x0: number,
  y0: number,
  w: number,
  h: number,
  rgba: [number, number, number, number]
) {
  const xEnd = Math.min(png.width, x0 + w);
  const yEnd = Math.min(png.height, y0 + h);
  for (let y = Math.max(0, y0); y < yEnd; y += 1) {
    for (let x = Math.max(0, x0); x < xEnd; x += 1) {
      const idx = (png.width * y + x) << 2;
      png.data[idx] = rgba[0];
      png.data[idx + 1] = rgba[1];
      png.data[idx + 2] = rgba[2];
      png.data[idx + 3] = rgba[3];
    }
  }
}

function renderSampleCapture(
  viewport: ViewportName,
  width: number,
  height: number,
  variant: "baseline" | "candidate"
): ViewportCapture {
  const png = new PNG({ width, height });
  // Background (#f5f7fb)
  fillRect(png, 0, 0, width, height, [245, 247, 251, 255]);
  // Top nav (#151e33)
  fillRect(png, 0, 0, width, 24, [21, 30, 51, 255]);
  // Brand mark (#555de4)
  fillRect(png, 10, 6, 12, 12, [85, 93, 228, 255]);
  // Main card (#ffffff)
  fillRect(png, 12, 34, width - 24, height - 46, [255, 255, 255, 255]);
  // Hero heading placeholder
  fillRect(png, 22, 46, width - 64, 10, [24, 35, 57, 255]);
  fillRect(png, 22, 62, width - 84, 6, [150, 162, 185, 255]);

  if (variant === "baseline") {
    // Clean indigo CTA button
    fillRect(png, 22, 84, 72, 18, [59, 70, 201, 255]);
    // Green status strip
    fillRect(png, 22, height - 30, width - 44, 10, [23, 96, 68, 255]);
  } else {
    // Regression: shifted CTA button + red error banner + overflow bar
    fillRect(png, 22, 84, width - 44, 16, [157, 41, 64, 255]);
    fillRect(png, viewport === "mobile" ? 46 : 74, 110, 72, 18, [186, 118, 20, 255]);
    if (viewport === "mobile") {
      fillRect(png, width - 14, 136, 14, 24, [220, 48, 72, 255]);
    }
  }

  const buffer = PNG.sync.write(png);
  return {
    viewport,
    width,
    height,
    sha256: sha256Hex(buffer),
    pngBase64: buffer.toString("base64")
  };
}

export function createSampleBundles(): { baseline: EvidenceBundle; candidate: EvidenceBundle } {
  const baselineHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="description" content="Demo web app baseline build." />
  <title>Northstar Web Demo</title>
</head>
<body>
  <main>
    <h1>Northstar Web Demo</h1>
    <img src="https://example.com/hero.png" alt="Northstar hero banner" />
    <a href="https://example.com/docs" target="_blank" rel="noopener noreferrer">Docs</a>
    <button type="button">Get started</button>
  </main>
</body>
</html>`;

  const candidateHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Northstar Web Demo</title>
</head>
<body>
  <main>
    <h1>Northstar Web Demo</h1>
    <img src="https://example.com/hero.png" alt="Northstar hero banner" />
    <a href="#">Pricing</a>
    <button type="button">Get started</button>
  </main>
</body>
</html>`;

  const baselineStatic = runStaticAudit({
    mode: "url",
    target: "https://demo.apppulse.dev/",
    html: baselineHtml,
    headers: {
      "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      "x-content-type-options": "nosniff"
    },
    httpStatus: 200,
    durationMs: 42
  });

  const candidateStatic = runStaticAudit({
    mode: "url",
    target: "https://demo.apppulse.dev/",
    html: candidateHtml,
    headers: {
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      "x-content-type-options": "nosniff"
    },
    httpStatus: 200,
    durationMs: 58
  });

  const baselineRuntime: RuntimeCheckResult[] = [
    { id: "page-load", name: "Page load (HTTP < 400)", status: "passed", duration_ms: 412, detail: "Loaded with HTTP 200." },
    { id: "console-errors", name: "Zero console errors", status: "passed", duration_ms: 85, detail: "No console.error entries recorded." },
    { id: "uncaught-exceptions", name: "Zero uncaught page errors", status: "passed", duration_ms: 12, detail: "No uncaught runtime exceptions." },
    { id: "failed-requests", name: "No failed network requests", status: "passed", duration_ms: 60, detail: "All same-origin requests succeeded." },
    { id: "broken-images", name: "All images loaded cleanly", status: "passed", duration_ms: 34, detail: "1/1 images have naturalWidth > 0." },
    { id: "mobile-overflow", name: "No horizontal overflow (390px)", status: "passed", duration_ms: 48, detail: "scrollWidth (390) <= clientWidth (390)." }
  ];

  const candidateRuntime: RuntimeCheckResult[] = [
    { id: "page-load", name: "Page load (HTTP < 400)", status: "passed", duration_ms: 438, detail: "Loaded with HTTP 200." },
    {
      id: "console-errors",
      name: "Zero console errors",
      status: "failed",
      duration_ms: 91,
      detail: "1 console error captured during load.",
      evidence: "TypeError: Cannot read properties of undefined (reading 'ctaLabel')"
    },
    { id: "uncaught-exceptions", name: "Zero uncaught page errors", status: "passed", duration_ms: 15, detail: "No uncaught runtime exceptions." },
    { id: "failed-requests", name: "No failed network requests", status: "passed", duration_ms: 64, detail: "All same-origin requests succeeded." },
    { id: "broken-images", name: "All images loaded cleanly", status: "passed", duration_ms: 36, detail: "1/1 images have naturalWidth > 0." },
    {
      id: "mobile-overflow",
      name: "No horizontal overflow (390px)",
      status: "failed",
      duration_ms: 52,
      detail: "Mobile layout overflows horizontally by 44px.",
      evidence: "scrollWidth (434) > clientWidth (390)"
    }
  ];

  const baseEval = computeBundleScoreAndReadiness(baselineStatic, baselineRuntime);
  const candEval = computeBundleScoreAndReadiness(candidateStatic, candidateRuntime);

  const baseline: EvidenceBundle = {
    schema: "apppulse.bundle.v1",
    tool: "AppPulse QA",
    version: "0.2.0",
    createdAt: "2026-12-20T02:00:00.000Z",
    targetUrl: "https://demo.apppulse.dev/",
    buildLabel: "v1.4.0 (baseline)",
    environment: "staging",
    staticAudit: baselineStatic,
    runtimeChecks: baselineRuntime,
    captures: {
      desktop: renderSampleCapture("desktop", 240, 150, "baseline"),
      mobile: renderSampleCapture("mobile", 120, 180, "baseline")
    },
    readiness: baseEval.readiness,
    score: baseEval.score
  };

  const candidate: EvidenceBundle = {
    schema: "apppulse.bundle.v1",
    tool: "AppPulse QA",
    version: "0.2.0",
    createdAt: "2026-12-20T02:50:00.000Z",
    targetUrl: "https://demo.apppulse.dev/",
    buildLabel: "v1.5.0-rc1 (candidate)",
    environment: "staging",
    staticAudit: candidateStatic,
    runtimeChecks: candidateRuntime,
    captures: {
      desktop: renderSampleCapture("desktop", 240, 150, "candidate"),
      mobile: renderSampleCapture("mobile", 120, 180, "candidate")
    },
    readiness: candEval.readiness,
    score: candEval.score
  };

  return { baseline, candidate };
}
