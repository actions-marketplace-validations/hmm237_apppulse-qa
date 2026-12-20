import { runStaticAudit, type AuditFinding, type AuditReport } from "./audit";
import { evaluateReadiness, type CheckOutcome, type ReadinessVerdict } from "./quality";
import {
  safeFetchHtml,
  safeFetchSameOriginScripts,
  safeFetchXml,
  validateExternalHttpsUrl
} from "./target-safety";

export interface SitePageAuditEntry {
  url: string;
  httpStatus?: number;
  score: number;
  readiness: ReadinessVerdict;
  blockers: number;
  warnings: number;
  info: number;
  passed: number;
  durationMs: number;
  error?: string;
  report?: AuditReport;
}

export interface SiteAggregatedIssue {
  id: string;
  category: AuditFinding["category"];
  severity: Exclude<AuditFinding["severity"], "pass">;
  title: string;
  fix: string;
  affectedPages: number;
  sampleUrls: string[];
}

export interface SiteAuditReport {
  tool: "AppPulse QA";
  version: "0.2.0";
  mode: "site";
  siteUrl: string;
  discoverySource: "sitemap.xml" | "internal-links";
  auditedAt: string;
  durationMs: number;
  readiness: ReadinessVerdict;
  averageScore: number;
  lowestScore: number;
  pagesDiscovered: number;
  pagesAudited: number;
  pagesFailed: number;
  summary: {
    blockers: number;
    warnings: number;
    info: number;
    passed: number;
  };
  topIssues: SiteAggregatedIssue[];
  pages: SitePageAuditEntry[];
}

const SKIP_EXTENSION_RE =
  /\.(?:png|jpe?g|gif|webp|svg|ico|pdf|zip|gz|tar|mp4|webm|mp3|wav|woff2?|ttf|eot|css|js|mjs|json|xml|txt)$/i;

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

export function extractSitemapUrls(xml: string, baseOrigin: string, maxUrls = 10): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const match of xml.matchAll(/<loc\b[^>]*>([\s\S]*?)<\/loc>/gi)) {
    const raw = decodeXmlEntities(match[1].trim());
    if (!raw) continue;
    try {
      const parsed = validateExternalHttpsUrl(raw);
      if (parsed.origin !== baseOrigin) continue;
      if (SKIP_EXTENSION_RE.test(parsed.pathname)) continue;
      parsed.hash = "";
      const normalized = parsed.toString();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      urls.push(normalized);
      if (urls.length >= maxUrls) break;
    } catch {
      continue;
    }
  }
  return urls;
}

export function extractInternalLinks(html: string, baseUrl: string, maxUrls = 10): string[] {
  let base: URL;
  try {
    base = validateExternalHttpsUrl(baseUrl);
  } catch {
    return [];
  }
  const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, "");
  const urls: string[] = [];
  const seen = new Set<string>();

  base.hash = "";
  const rootNormalized = base.toString();
  seen.add(rootNormalized);
  urls.push(rootNormalized);

  for (const match of cleanHtml.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi)) {
    const rawHref = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:") || rawHref.startsWith("javascript:")) {
      continue;
    }
    try {
      const resolved = new URL(rawHref, base);
      if (resolved.origin !== base.origin || resolved.protocol !== "https:") continue;
      if (SKIP_EXTENSION_RE.test(resolved.pathname)) continue;
      resolved.hash = "";
      const normalized = resolved.toString();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      urls.push(normalized);
      if (urls.length >= maxUrls) break;
    } catch {
      continue;
    }
  }
  return urls;
}

export function aggregateSiteAudit(
  siteUrl: string,
  discoverySource: "sitemap.xml" | "internal-links",
  pagesDiscovered: number,
  pages: SitePageAuditEntry[],
  durationMs: number
): SiteAuditReport {
  const succeeded = pages.filter(p => !p.error && p.report);
  const failed = pages.filter(p => Boolean(p.error));

  const averageScore = succeeded.length
    ? Math.round(succeeded.reduce((sum, p) => sum + p.score, 0) / succeeded.length)
    : 0;
  const lowestScore = succeeded.length ? Math.min(...succeeded.map(p => p.score)) : 0;

  const outcomes: CheckOutcome[] = [];
  for (const p of pages) {
    if (p.error) {
      outcomes.push("fail");
    } else if (p.readiness === "BLOCKED") {
      outcomes.push("fail");
    } else if (p.readiness === "NEEDS REVIEW") {
      outcomes.push("review");
    } else {
      outcomes.push("pass");
    }
  }
  const readiness = evaluateReadiness(outcomes.length ? outcomes : ["missing"]);

  const issueMap = new Map<string, SiteAggregatedIssue>();
  for (const page of succeeded) {
    if (!page.report) continue;
    for (const f of page.report.findings) {
      if (f.severity === "pass") continue;
      const existing = issueMap.get(f.id);
      if (existing) {
        existing.affectedPages += 1;
        if (existing.sampleUrls.length < 3 && !existing.sampleUrls.includes(page.url)) {
          existing.sampleUrls.push(page.url);
        }
      } else {
        issueMap.set(f.id, {
          id: f.id,
          category: f.category,
          severity: f.severity,
          title: f.title,
          fix: f.fix,
          affectedPages: 1,
          sampleUrls: [page.url]
        });
      }
    }
  }

  const severityRank: Record<SiteAggregatedIssue["severity"], number> = {
    blocker: 0,
    warning: 1,
    info: 2
  };
  const topIssues = [...issueMap.values()].sort((a, b) => {
    const rankDiff = severityRank[a.severity] - severityRank[b.severity];
    if (rankDiff !== 0) return rankDiff;
    return b.affectedPages - a.affectedPages;
  });

  return {
    tool: "AppPulse QA",
    version: "0.2.0",
    mode: "site",
    siteUrl,
    discoverySource,
    auditedAt: new Date().toISOString(),
    durationMs,
    readiness,
    averageScore,
    lowestScore,
    pagesDiscovered,
    pagesAudited: succeeded.length,
    pagesFailed: failed.length,
    summary: {
      blockers: succeeded.reduce((sum, p) => sum + p.blockers, 0),
      warnings: succeeded.reduce((sum, p) => sum + p.warnings, 0),
      info: succeeded.reduce((sum, p) => sum + p.info, 0),
      passed: succeeded.reduce((sum, p) => sum + p.passed, 0)
    },
    topIssues,
    pages
  };
}

export async function runSiteAudit(
  inputUrl: string,
  options: { maxPages?: number } = {}
): Promise<SiteAuditReport> {
  const startedAt = Date.now();
  const maxPages = Math.max(1, Math.min(12, Math.floor(options.maxPages ?? 8)));
  const entry = validateExternalHttpsUrl(inputUrl);

  // 1. Fetch landing page first (resolves canonical origin after redirects)
  const rootFetched = await safeFetchHtml(entry.toString(), { timeoutMs: 7000 });
  const canonicalUrl = new URL(rootFetched.finalUrl);
  const canonicalOrigin = canonicalUrl.origin;

  // 2. Try sitemap.xml first, fallback to internal links from landing page
  let discoverySource: "sitemap.xml" | "internal-links" = "internal-links";
  let targetUrls: string[] = [];
  try {
    const sitemapUrl = new URL("/sitemap.xml", canonicalOrigin).toString();
    const sitemapRes = await safeFetchXml(sitemapUrl, { timeoutMs: 4000 });
    if (sitemapRes.status >= 200 && sitemapRes.status < 300) {
      const fromSitemap = extractSitemapUrls(sitemapRes.xml, canonicalOrigin, maxPages);
      if (fromSitemap.length > 0) {
        discoverySource = "sitemap.xml";
        targetUrls = fromSitemap;
      }
    }
  } catch {
    // Fallback to internal link discovery below.
  }

  if (targetUrls.length === 0) {
    targetUrls = extractInternalLinks(rootFetched.html, rootFetched.finalUrl, maxPages);
  }

  // Ensure root page is audited without re-fetching it
  const rootScripts = await safeFetchSameOriginScripts(rootFetched.finalUrl, rootFetched.html, {
    maxScripts: 3
  });
  const rootReport = runStaticAudit({
    mode: "url",
    target: rootFetched.finalUrl,
    html: rootFetched.html,
    headers: rootFetched.headers,
    httpStatus: rootFetched.status,
    byteLength: rootFetched.byteLength,
    durationMs: rootFetched.durationMs,
    externalScripts: rootScripts,
    cookieIssues: rootFetched.cookieIssues,
    redirectChain: rootFetched.redirectChain
  });

  const normalizedRoot = new URL(rootFetched.finalUrl);
  normalizedRoot.hash = "";
  const rootKey = normalizedRoot.toString();

  const pages: SitePageAuditEntry[] = [];
  const remainingUrls: string[] = [];

  for (const url of targetUrls) {
    if (url === rootKey) {
      pages.push({
        url: rootReport.target,
        httpStatus: rootReport.httpStatus,
        score: rootReport.score,
        readiness: rootReport.readiness,
        blockers: rootReport.summary.blockers,
        warnings: rootReport.summary.warnings,
        info: rootReport.summary.info,
        passed: rootReport.summary.passed,
        durationMs: rootReport.durationMs,
        report: rootReport
      });
    } else {
      remainingUrls.push(url);
    }
  }

  if (pages.length === 0) {
    pages.push({
      url: rootReport.target,
      httpStatus: rootReport.httpStatus,
      score: rootReport.score,
      readiness: rootReport.readiness,
      blockers: rootReport.summary.blockers,
      warnings: rootReport.summary.warnings,
      info: rootReport.summary.info,
      passed: rootReport.summary.passed,
      durationMs: rootReport.durationMs,
      report: rootReport
    });
  }

  // Audit remaining pages with concurrency = 3
  const CONCURRENCY = 3;
  for (let i = 0; i < remainingUrls.length; i += CONCURRENCY) {
    const batch = remainingUrls.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map(async (pageUrl): Promise<SitePageAuditEntry> => {
        const pageStart = Date.now();
        try {
          const fetched = await safeFetchHtml(pageUrl, { timeoutMs: 6000 });
          const scripts = await safeFetchSameOriginScripts(fetched.finalUrl, fetched.html, {
            maxScripts: 2
          });
          const report = runStaticAudit({
            mode: "url",
            target: fetched.finalUrl,
            html: fetched.html,
            headers: fetched.headers,
            httpStatus: fetched.status,
            byteLength: fetched.byteLength,
            durationMs: fetched.durationMs,
            externalScripts: scripts,
            cookieIssues: fetched.cookieIssues,
            redirectChain: fetched.redirectChain
          });
          return {
            url: report.target,
            httpStatus: report.httpStatus,
            score: report.score,
            readiness: report.readiness,
            blockers: report.summary.blockers,
            warnings: report.summary.warnings,
            info: report.summary.info,
            passed: report.summary.passed,
            durationMs: report.durationMs,
            report
          };
        } catch (err) {
          return {
            url: pageUrl,
            score: 0,
            readiness: "BLOCKED",
            blockers: 1,
            warnings: 0,
            info: 0,
            passed: 0,
            durationMs: Date.now() - pageStart,
            error: err instanceof Error ? err.message : "Failed to fetch page."
          };
        }
      })
    );
    pages.push(...batchResults);
  }

  return aggregateSiteAudit(
    canonicalOrigin,
    discoverySource,
    targetUrls.length,
    pages,
    Date.now() - startedAt
  );
}
