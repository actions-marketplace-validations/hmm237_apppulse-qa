import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";

export const viewports = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 }
} as const;

export type ViewportName = keyof typeof viewports;
export type VisualStatus = "missing" | "unchanged" | "changed" | "error";
export type CaseStatus = "passed" | "failed" | "skipped";
export type CheckOutcome = "pass" | "fail" | "missing" | "review";
export type ReadinessVerdict = "READY" | "NEEDS REVIEW" | "INCOMPLETE" | "BLOCKED";

export interface ComparableResult {
  name: string;
  status: CaseStatus;
  duration_ms: number;
}

export function validateTolerance(value: string | number): number {
  const tolerance = Number(value);
  if (!String(value).trim() || !Number.isFinite(tolerance) || tolerance < 0 || tolerance > 5) {
    throw new Error("Visual threshold must be between 0 and 5 percent.");
  }
  return tolerance;
}

export function comparePng(before: Buffer, after: Buffer, tolerance: number) {
  const first = PNG.sync.read(before);
  const next = PNG.sync.read(after);
  if (first.width !== next.width || first.height !== next.height) {
    throw new Error("Screenshot dimensions do not match the baseline.");
  }
  const { width, height } = first;
  const diff = new PNG({ width, height });
  const changedPixels = pixelmatch(first.data, next.data, diff.data, width, height, {
    threshold: 0.1,
    includeAA: true,
    diffColor: [240, 30, 50]
  });
  const percent = (100 * changedPixels) / (width * height);
  const status: VisualStatus = percent > tolerance ? "changed" : "unchanged";
  return { status, changedPixels, percent, diff: PNG.sync.write(diff) } as const;
}

export function approvalError(
  confirmed: boolean,
  status: VisualStatus,
  hasImage: boolean,
  expected: string | null,
  latest: string | null,
  alreadyApproved = false
): string | null {
  if (!confirmed) return "Confirm that you reviewed the screenshot before accepting it.";
  if (alreadyApproved) return "This screenshot was already approved.";
  if (!hasImage || !["missing", "changed"].includes(status)) {
    return "This screenshot is not eligible for approval.";
  }
  if (expected !== latest) {
    return "A newer baseline exists. Run the suite again before accepting this capture.";
  }
  return null;
}

export function compareResults<T extends ComparableResult>(older: T[], newer: T[]) {
  const before = new Map(older.map(item => [item.name, item]));
  const after = new Map(newer.map(item => [item.name, item]));
  return [...new Set([...before.keys(), ...after.keys()])].sort().map(name => {
    const previous = before.get(name);
    const current = after.get(name);
    let change = "Unchanged status";
    if (!previous) change = "Added";
    else if (!current) change = "Removed";
    else if (current.status === "failed" && previous.status !== "failed") change = "Newly failed";
    else if (current.status === "passed" && previous.status === "failed") change = "Now passing";
    else if (current.status === "passed" && previous.status === "passed") change = "Passing in both";
    else if (current.status === "failed" && previous.status === "failed") change = "Still failing";
    else if (current.status !== previous.status) change = "Status changed";
    return {
      name,
      previous,
      current,
      change,
      delta: previous && current ? current.duration_ms - previous.duration_ms : null
    };
  });
}

export function evaluateReadiness(checks: CheckOutcome[]): ReadinessVerdict {
  if (checks.includes("fail")) return "BLOCKED";
  if (!checks.length || checks.includes("missing")) return "INCOMPLETE";
  if (checks.includes("review")) return "NEEDS REVIEW";
  return "READY";
}
