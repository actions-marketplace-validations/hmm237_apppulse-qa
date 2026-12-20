import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runStaticAudit } from "../../lib/audit";
import { createSampleBundles, compareEvidenceBundles } from "../../lib/bundle";
import {
  generatePrCommentMarkdown,
  generateSiteBriefMarkdown,
  generateSiteFixPrompt
} from "../../lib/prompts";
import {
  aggregateSiteAudit,
  extractInternalLinks,
  extractSitemapUrls
} from "../../lib/sitemap";

describe("sitemap discovery & site aggregation", () => {
  it("extracts same-origin HTTPS URLs from sitemap.xml and skips assets/external hosts", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>https://example.com/</loc></url>
        <url><loc>https://example.com/pricing?plan=pro&amp;ref=nav</loc></url>
        <url><loc>https://example.com/logo.png</loc></url>
        <url><loc>https://evil.other.com/page</loc></url>
      </urlset>`;
    const urls = extractSitemapUrls(xml, "https://example.com", 10);
    assert.deepEqual(urls, [
      "https://example.com/",
      "https://example.com/pricing?plan=pro&ref=nav"
    ]);
  });

  it("extracts internal links as fallback and ignores anchors/mailto/external links", () => {
    const html = `<html><body>
      <a href="/docs">Docs</a>
      <a href="/pricing#pro">Pricing</a>
      <a href="mailto:test@example.com">Email</a>
      <a href="https://external.com/">External</a>
    </body></html>`;
    const urls = extractInternalLinks(html, "https://example.com/", 10);
    assert.deepEqual(urls, [
      "https://example.com/",
      "https://example.com/docs",
      "https://example.com/pricing"
    ]);
  });

  it("aggregates cross-page issues and generates site-wide fix prompt & BRIEF.md", () => {
    const p1 = runStaticAudit({
      mode: "url",
      target: "https://example.com/",
      html: `<html lang="en"><head><meta name="viewport" content="width=device-width"><title>Home</title></head><body><h1>Home</h1></body></html>`,
      headers: {}
    });
    const p2 = runStaticAudit({
      mode: "url",
      target: "https://example.com/about",
      html: `<html lang="en"><head><meta name="viewport" content="width=device-width"><title>About</title></head><body><h1>About</h1></body></html>`,
      headers: {}
    });

    const site = aggregateSiteAudit(
      "https://example.com",
      "sitemap.xml",
      2,
      [
        {
          url: p1.target,
          score: p1.score,
          readiness: p1.readiness,
          blockers: p1.summary.blockers,
          warnings: p1.summary.warnings,
          info: p1.summary.info,
          passed: p1.summary.passed,
          durationMs: 10,
          report: p1
        },
        {
          url: p2.target,
          score: p2.score,
          readiness: p2.readiness,
          blockers: p2.summary.blockers,
          warnings: p2.summary.warnings,
          info: p2.summary.info,
          passed: p2.summary.passed,
          durationMs: 10,
          report: p2
        }
      ],
      20
    );

    assert.equal(site.pagesAudited, 2);
    const cspIssue = site.topIssues.find(i => i.id === "header-csp-missing");
    assert.ok(cspIssue);
    assert.equal(cspIssue.affectedPages, 2);

    const prompt = generateSiteFixPrompt(site);
    assert.match(prompt, /affects 2\/2 page\(s\)/);
    const brief = generateSiteBriefMarkdown(site);
    assert.match(brief, /2 pages/);
  });

  it("formats GitHub PR comment Markdown with marker, verdict, and collapsible AI Fix Prompt", () => {
    const { baseline, candidate } = createSampleBundles();
    const comparison = compareEvidenceBundles(baseline, candidate, 0.1);
    const comment = generatePrCommentMarkdown(candidate, comparison);
    assert.match(comment, /<!-- apppulse-qa-pr-comment -->/);
    assert.match(comment, /REGRESSION/);
    assert.match(comment, /<details>/);
    assert.match(comment, /Copy-paste AI Fix Prompt/);
  });
});
