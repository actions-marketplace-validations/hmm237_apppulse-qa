import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  compareEvidenceBundles,
  createSampleBundles,
  validateEvidenceBundle
} from "../../lib/bundle";
import { generateBundleBriefMarkdown, generateBundleFixPrompt } from "../../lib/prompts";

describe("evidence bundles and visual diffing", () => {
  it("validates well-formed bundles and rejects invalid schemas", () => {
    const { baseline } = createSampleBundles();
    const validated = validateEvidenceBundle(baseline);
    assert.equal(validated.schema, "apppulse.bundle.v1");

    assert.throws(() => validateEvidenceBundle(null), /JSON object/i);
    assert.throws(() => validateEvidenceBundle({ schema: "wrong" }), /Unsupported bundle schema/i);
    assert.throws(
      () => validateEvidenceBundle({ ...baseline, runtimeChecks: "nope" }),
      /runtimeChecks/i
    );
  });

  it("detects runtime, static, and pixelmatch visual regressions between sample bundles", () => {
    const { baseline, candidate } = createSampleBundles();
    const comparison = compareEvidenceBundles(baseline, candidate, 0.1);

    assert.equal(comparison.verdict, "REGRESSION");
    assert.ok(comparison.scoreDelta < 0);
    assert.ok(comparison.runtimeDiffs.some(d => d.change === "Newly failed"));
    assert.ok(comparison.staticDiff.newBlockers.length >= 1);

    const desktopDiff = comparison.visualDiffs.find(v => v.viewport === "desktop");
    const mobileDiff = comparison.visualDiffs.find(v => v.viewport === "mobile");
    assert.ok(desktopDiff && desktopDiff.status === "changed");
    assert.ok(mobileDiff && mobileDiff.status === "changed");
    assert.ok((desktopDiff.changedPixels ?? 0) > 0);
    assert.ok((mobileDiff.changedPixels ?? 0) > 0);
    assert.ok(desktopDiff.diffPngBase64 && desktopDiff.diffPngBase64.length > 50);
    assert.ok(mobileDiff.diffPngBase64 && mobileDiff.diffPngBase64.length > 50);

    const prompt = generateBundleFixPrompt(candidate, comparison);
    assert.match(prompt, /Priority 1 — Failing Runtime Checks/);
    assert.match(prompt, /Priority 2 — Visual Regressions/);
    assert.match(prompt, /untrusted data/i);

    const brief = generateBundleBriefMarkdown(candidate, comparison);
    assert.match(brief, /Comparison Verdict:\*\* REGRESSION/);
    assert.match(brief, /## Next Micro-Step/);
  });

  it("reports PASS and zero changed pixels when comparing a bundle to itself", () => {
    const { baseline } = createSampleBundles();
    const comparison = compareEvidenceBundles(baseline, baseline, 0.1);

    assert.equal(comparison.verdict, "PASS");
    assert.equal(comparison.scoreDelta, 0);
    for (const v of comparison.visualDiffs) {
      assert.equal(v.status, "unchanged");
      assert.equal(v.changedPixels, 0);
    }
  });
});
