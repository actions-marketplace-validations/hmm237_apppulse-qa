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

  it("omits contradictory fix instructions when audit score is 100/100 READY", () => {
    const clean = runStaticAudit({
      mode: "html",
      target: "clean.html",
      html: `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="Clean"><title>Clean</title></head><body><h1>Clean</h1></body></html>`
    });
    const prompt = generateFixPrompt(clean);
    assert.match(prompt, /No static audit issues were detected/i);
    assert.equal(prompt.includes("Apply only the targeted fixes above"), false);
  });
});
