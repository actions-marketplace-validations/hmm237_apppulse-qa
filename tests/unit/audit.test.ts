import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { redactSecret, runStaticAudit, SAMPLE_FAILING_HTML } from "../../lib/audit";

const CLEAN_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="description" content="A clean accessible demo page." />
  <title>Clean App</title>
</head>
<body>
  <main>
    <h1>Clean App</h1>
    <img src="https://example.com/hero.png" alt="Hero preview" />
    <a href="https://example.com/docs" target="_blank" rel="noopener noreferrer">Docs</a>
    <button type="button">Get started</button>
  </main>
</body>
</html>`;

describe("redactSecret", () => {
  it("redacts API keys without exposing the full value", () => {
    const raw = "sk-proj-SYNTHETIC0000000000000000000000000000";
    const redacted = redactSecret(raw);
    assert.equal(redacted, "sk-pro...0000");
    assert.equal(redacted.includes("SYNTHETIC"), false);
  });
});

describe("runStaticAudit", () => {
  it("scores clean HTML as READY with 100/100", () => {
    const report = runStaticAudit({ mode: "html", target: "clean.html", html: CLEAN_HTML });
    assert.equal(report.readiness, "READY");
    assert.equal(report.score, 100);
    assert.equal(report.summary.blockers, 0);
    assert.equal(report.summary.warnings, 0);
  });

  it("flags sample failing HTML as BLOCKED and redacts exposed secrets", () => {
    const report = runStaticAudit({
      mode: "html",
      target: "sample-failing-app.html",
      html: SAMPLE_FAILING_HTML
    });
    assert.equal(report.readiness, "BLOCKED");
    assert.ok(report.summary.blockers >= 2);
    assert.ok(report.summary.warnings >= 4);

    const secretFinding = report.findings.find(f => f.id === "secret-openai");
    assert.ok(secretFinding, "Expected OpenAI secret blocker finding");
    assert.equal(secretFinding.severity, "blocker");
    assert.equal(secretFinding.evidence?.includes("SYNTHETIC"), false);

    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes("sk-proj-SYNTHETIC"), false);
  });

  it("evaluates HTTP security headers in url mode", () => {
    const missingHeaders = runStaticAudit({
      mode: "url",
      target: "https://example.com/",
      html: CLEAN_HTML,
      headers: {},
      httpStatus: 200
    });
    assert.equal(missingHeaders.readiness, "NEEDS REVIEW");
    assert.ok(missingHeaders.findings.some(f => f.id === "header-csp-missing"));
    assert.ok(missingHeaders.findings.some(f => f.id === "header-hsts-missing"));
    assert.ok(missingHeaders.findings.some(f => f.id === "header-xcto-missing"));

    const hardenedHeaders = runStaticAudit({
      mode: "url",
      target: "https://example.com/",
      html: CLEAN_HTML,
      headers: {
        "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
        "strict-transport-security": "max-age=31536000; includeSubDomains",
        "x-content-type-options": "nosniff"
      },
      httpStatus: 200
    });
    assert.equal(hardenedHeaders.readiness, "READY");
    assert.equal(hardenedHeaders.score, 100);
  });
});
