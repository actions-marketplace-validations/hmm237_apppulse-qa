import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runStaticAudit, SAMPLE_FAILING_HTML } from "../../lib/audit";
import { generateBriefMarkdown, generateFixPrompt } from "../../lib/prompts";

describe("prompt and brief generators", () => {
  it("generates a prioritized fix prompt and BRIEF.md without leaking raw secrets", () => {
    const report = runStaticAudit({
      mode: "html",
      target: "sample-failing-app.html",
      html: SAMPLE_FAILING_HTML
    });

    const prompt = generateFixPrompt(report);
    assert.match(prompt, /Priority 1 — Blockers/);
    assert.match(prompt, /Guardrails/);
    assert.match(prompt, /untrusted data/i);
    assert.equal(prompt.includes("sk-proj-SYNTHETIC"), false);

    const brief = generateBriefMarkdown(report);
    assert.match(brief, /^# BRIEF\.md — sample-failing-app\.html/);
    assert.match(brief, /Readiness:\*\* BLOCKED/);
    assert.match(brief, /## Next Micro-Step/);
    assert.equal(brief.includes("sk-proj-SYNTHETIC"), false);
  });
});
