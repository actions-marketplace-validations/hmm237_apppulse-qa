import { evaluateReadiness, type CheckOutcome, type ReadinessVerdict } from "./quality";

export type AuditCategory = "security" | "mobile-ux" | "accessibility";
export type AuditSeverity = "pass" | "info" | "warning" | "blocker";

export interface AuditFinding {
  id: string;
  category: AuditCategory;
  severity: AuditSeverity;
  title: string;
  detail: string;
  evidence?: string;
  fix: string;
}

export interface AuditInput {
  mode: "url" | "html";
  target: string;
  html: string;
  headers?: Record<string, string>;
  httpStatus?: number;
  byteLength?: number;
  durationMs?: number;
}

export interface AuditSummary {
  blockers: number;
  warnings: number;
  info: number;
  passed: number;
  totalChecks: number;
}

export interface AuditReport {
  tool: "AppPulse QA";
  version: "0.2.0";
  mode: "url" | "html";
  target: string;
  auditedAt: string;
  httpStatus?: number;
  byteLength: number;
  durationMs: number;
  readiness: ReadinessVerdict;
  score: number;
  summary: AuditSummary;
  findings: AuditFinding[];
}

export const SAMPLE_FAILING_HTML = `<!DOCTYPE html>
<html>
<head>
  <title></title>
  <script>
    const apiKey = "sk-proj-SYNTHETIC0000000000000000000000000000";
    console.log("Demo app initialized");
  </script>
</head>
<body>
  <header>
    <img src="http://cdn.example.invalid/logo.png">
    <button><svg width="16" height="16"></svg></button>
  </header>
  <main>
    <p>Welcome to the sample vibe-coded app.</p>
    <a href="#">Learn more</a>
    <a href="https://example.com" target="_blank">External Docs</a>
  </main>
</body>
</html>
`;

const SECRET_PATTERNS: ReadonlyArray<{ id: string; label: string; pattern: RegExp }> = [
  { id: "secret-openai", label: "OpenAI API key", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/g },
  { id: "secret-anthropic", label: "Anthropic API key", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { id: "secret-aws", label: "AWS access key ID", pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: "secret-google", label: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: "secret-stripe", label: "Stripe live secret key", pattern: /\bsk_live_[0-9A-Za-z]{20,}\b/g },
  { id: "secret-github", label: "GitHub token", pattern: /\b(?:ghp_[0-9A-Za-z]{30,}|github_pat_[0-9A-Za-z_]{22,})\b/g },
  {
    id: "secret-private-key",
    label: "Private key block",
    pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g
  },
  {
    id: "secret-jwt-service-role",
    label: "JWT token containing service_role",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]*c2VydmljZV9yb2xl[A-Za-z0-9_-]*\.[A-Za-z0-9_-]{10,}\b/g
  }
];

const INLINE_DATA_URI_LIMIT_BYTES = 100 * 1024;
const HTML_SIZE_LIMIT_BYTES = 500 * 1024;

export function redactSecret(value: string): string {
  const clean = value.trim();
  if (clean.includes("PRIVATE KEY")) {
    return `${clean.slice(0, 14)}...`;
  }
  if (clean.length <= 12) {
    return `${clean.slice(0, 3)}...`;
  }
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
}

function hasAttribute(tag: string, name: string): boolean {
  const re = new RegExp(`\\s${name}(?:\\s*=|\\s|>|\\/)`, "i");
  return re.test(tag);
}

function getAttributeValue(tag: string, name: string): string | null {
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + "`" + `]+))`, "i");
  const match = tag.match(re);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? "";
}

function normalizeTarget(raw: string): string {
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, 240) : "Uploaded HTML";
}

function severityToOutcome(severity: AuditSeverity): CheckOutcome {
  if (severity === "blocker") return "fail";
  if (severity === "warning") return "review";
  return "pass";
}

export function runStaticAudit(input: AuditInput): AuditReport {
  const html = input.html ?? "";
  const byteLength = input.byteLength ?? Buffer.byteLength(html, "utf8");
  const durationMs = input.durationMs ?? 0;
  const headers = input.headers ?? {};
  const findings: AuditFinding[] = [];

  // ── 1. Security & Secrets ────────────────────────────────────────────────
  let secretCount = 0;
  for (const rule of SECRET_PATTERNS) {
    const matches = html.match(rule.pattern);
    if (!matches?.length) continue;
    secretCount += matches.length;
    const redactedSamples = [...new Set(matches)].slice(0, 3).map(redactSecret);
    findings.push({
      id: rule.id,
      category: "security",
      severity: "blocker",
      title: `Potential ${rule.label} exposed in client HTML`,
      detail: `Found ${matches.length} match${matches.length === 1 ? "" : "es"} in the HTML response. Client-side keys can be extracted by any visitor.`,
      evidence: redactedSamples.join(", "),
      fix: `Move this credential to a server-side environment variable, proxy calls through a backend route, and rotate the exposed ${rule.label}.`
    });
  }
  if (secretCount === 0) {
    findings.push({
      id: "secrets-clean",
      category: "security",
      severity: "pass",
      title: "No common leaked secrets detected",
      detail: "Scanned HTML for OpenAI, Anthropic, AWS, Google, Stripe, GitHub, private key, and Supabase service_role JWT patterns.",
      fix: "No action required."
    });
  }

  // Mixed content (ignore XML namespaces like w3.org)
  const mixedMatches: string[] = [];
  for (const match of html.matchAll(/\b(?:src|href)\s*=\s*(?:"(http:\/\/[^"]*)"|'(http:\/\/[^']*)')/gi)) {
    const url = match[1] ?? match[2] ?? "";
    if (!/^http:\/\/(?:www\.)?w3\.org\//i.test(url)) {
      mixedMatches.push(url.slice(0, 90));
    }
  }
  if (mixedMatches.length > 0) {
    findings.push({
      id: "mixed-content",
      category: "security",
      severity: "warning",
      title: `Found ${mixedMatches.length} insecure http:// link${mixedMatches.length === 1 ? "" : "s"} or asset${mixedMatches.length === 1 ? "" : "s"}`,
      detail: "Plain HTTP resources can trigger mixed-content warnings or be blocked on HTTPS deployments.",
      evidence: [...new Set(mixedMatches)].slice(0, 3).join(", "),
      fix: "Switch external asset and link URLs to https://."
    });
  } else {
    findings.push({
      id: "mixed-content-clean",
      category: "security",
      severity: "pass",
      title: "No mixed http:// content found",
      detail: "All scanned src/href URLs avoid plain HTTP external references.",
      fix: "No action required."
    });
  }

  // javascript: URIs
  const jsLinkMatches = html.match(/\bhref\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi) ?? [];
  if (jsLinkMatches.length > 0) {
    findings.push({
      id: "javascript-uri",
      category: "security",
      severity: "warning",
      title: `Found ${jsLinkMatches.length} javascript: href link${jsLinkMatches.length === 1 ? "" : "s"}`,
      detail: "Inline javascript: links increase XSS risk and degrade accessibility and keyboard navigation.",
      evidence: `${jsLinkMatches.length} occurrence${jsLinkMatches.length === 1 ? "" : "s"}`,
      fix: "Replace javascript: links with <button type=\"button\"> and event listeners."
    });
  }

  // target="_blank" without noopener/noreferrer
  let unsafeBlankCount = 0;
  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const tag = match[0];
    const target = getAttributeValue(tag, "target");
    if (target?.toLowerCase() !== "_blank") continue;
    const rel = (getAttributeValue(tag, "rel") ?? "").toLowerCase();
    if (!/\b(?:noopener|noreferrer)\b/.test(rel)) {
      unsafeBlankCount += 1;
    }
  }
  if (unsafeBlankCount > 0) {
    findings.push({
      id: "unsafe-target-blank",
      category: "security",
      severity: "warning",
      title: `${unsafeBlankCount} target="_blank" link${unsafeBlankCount === 1 ? "" : "s"} missing rel="noopener"`,
      detail: "External links opening in a new tab should include rel=\"noopener noreferrer\" as defense-in-depth.",
      evidence: `${unsafeBlankCount} anchor tag${unsafeBlankCount === 1 ? "" : "s"}`,
      fix: "Add rel=\"noopener noreferrer\" to every anchor with target=\"_blank\"."
    });
  } else {
    findings.push({
      id: "target-blank-clean",
      category: "security",
      severity: "pass",
      title: "External new-tab links are safe",
      detail: "No target=\"_blank\" links missing rel=\"noopener\" or \"noreferrer\" were found.",
      fix: "No action required."
    });
  }

  // URL-mode HTTP security headers
  if (input.mode === "url") {
    const csp = getHeader(headers, "content-security-policy");
    const hsts = getHeader(headers, "strict-transport-security");
    const xcto = getHeader(headers, "x-content-type-options");
    const xfo = getHeader(headers, "x-frame-options");

    if (!csp) {
      findings.push({
        id: "header-csp-missing",
        category: "security",
        severity: "warning",
        title: "Missing Content-Security-Policy header",
        detail: "CSP helps prevent XSS and unauthorized script injection in deployed web apps.",
        fix: "Add a Content-Security-Policy response header (start with default-src 'self' and tighten as needed)."
      });
    } else {
      findings.push({
        id: "header-csp-present",
        category: "security",
        severity: "pass",
        title: "Content-Security-Policy header present",
        detail: "The response defines a Content-Security-Policy header.",
        evidence: csp.slice(0, 120),
        fix: "No action required."
      });
    }

    if (!hsts) {
      findings.push({
        id: "header-hsts-missing",
        category: "security",
        severity: "warning",
        title: "Missing Strict-Transport-Security (HSTS) header",
        detail: "HSTS instructs browsers to always connect over HTTPS and helps prevent downgrade attacks.",
        fix: "Add Strict-Transport-Security: max-age=31536000; includeSubDomains."
      });
    } else {
      findings.push({
        id: "header-hsts-present",
        category: "security",
        severity: "pass",
        title: "Strict-Transport-Security header present",
        detail: "The response enforces HTTPS via HSTS.",
        evidence: hsts.slice(0, 120),
        fix: "No action required."
      });
    }

    if (!xcto || xcto.toLowerCase() !== "nosniff") {
      findings.push({
        id: "header-xcto-missing",
        category: "security",
        severity: "warning",
        title: "Missing or weak X-Content-Type-Options header",
        detail: "Without nosniff, browsers may MIME-sniff responses into executable content.",
        evidence: xcto ? xcto.slice(0, 60) : "Header absent",
        fix: "Set X-Content-Type-Options: nosniff on HTTP responses."
      });
    } else {
      findings.push({
        id: "header-xcto-present",
        category: "security",
        severity: "pass",
        title: "X-Content-Type-Options: nosniff set",
        detail: "MIME-type sniffing protection is enabled.",
        fix: "No action required."
      });
    }

    const hasFrameAncestors = Boolean(csp && /\bframe-ancestors\b/i.test(csp));
    if (!xfo && !hasFrameAncestors) {
      findings.push({
        id: "header-frame-missing",
        category: "security",
        severity: "info",
        title: "Missing X-Frame-Options / CSP frame-ancestors",
        detail: "Clickjacking protection is not declared via X-Frame-Options or CSP frame-ancestors.",
        fix: "Add X-Frame-Options: DENY (or SAMEORIGIN) or frame-ancestors in your CSP."
      });
    } else {
      findings.push({
        id: "header-frame-present",
        category: "security",
        severity: "pass",
        title: "Clickjacking protection configured",
        detail: hasFrameAncestors
          ? "CSP defines frame-ancestors."
          : `X-Frame-Options is set to ${xfo}.`,
        fix: "No action required."
      });
    }
  }

  // ── 2. Mobile & UX Readiness ─────────────────────────────────────────────
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  const hasViewport = metaTags.some(tag => {
    const name = getAttributeValue(tag, "name")?.toLowerCase();
    const content = getAttributeValue(tag, "content")?.toLowerCase() ?? "";
    return name === "viewport" && content.includes("width=device-width");
  });
  if (!hasViewport) {
    findings.push({
      id: "viewport-missing",
      category: "mobile-ux",
      severity: "blocker",
      title: "Missing responsive viewport meta tag",
      detail: "Without <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">, mobile browsers zoom out the desktop layout.",
      fix: "Add <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" /> inside <head>."
    });
  } else {
    findings.push({
      id: "viewport-present",
      category: "mobile-ux",
      severity: "pass",
      title: "Responsive viewport meta tag present",
      detail: "Found width=device-width viewport configuration.",
      fix: "No action required."
    });
  }

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const titleText = titleMatch ? stripTags(titleMatch[1]) : "";
  if (!titleText) {
    findings.push({
      id: "title-missing",
      category: "mobile-ux",
      severity: "warning",
      title: "Missing or empty <title> tag",
      detail: "Browser tabs, bookmarks, and search results rely on a clear page title.",
      fix: "Add a concise, descriptive <title> inside <head>."
    });
  } else {
    findings.push({
      id: "title-present",
      category: "mobile-ux",
      severity: "pass",
      title: "Page <title> present",
      detail: "The document defines a non-empty title.",
      evidence: titleText.slice(0, 80),
      fix: "No action required."
    });
  }

  const hasDescription = metaTags.some(tag => {
    const name = getAttributeValue(tag, "name")?.toLowerCase();
    const content = (getAttributeValue(tag, "content") ?? "").trim();
    return name === "description" && content.length > 0;
  });
  if (!hasDescription) {
    findings.push({
      id: "meta-description-missing",
      category: "mobile-ux",
      severity: "info",
      title: "Missing meta description",
      detail: "Search engines and link previews fall back to arbitrary page snippets without a meta description.",
      fix: "Add <meta name=\"description\" content=\"Short summary of your app.\" /> inside <head>."
    });
  }

  // Dead placeholder links
  let deadLinkCount = 0;
  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const tag = match[0];
    if (!hasAttribute(tag, "href")) continue;
    const href = (getAttributeValue(tag, "href") ?? "").trim();
    if (href === "" || href === "#") {
      deadLinkCount += 1;
    }
  }
  if (deadLinkCount > 0) {
    findings.push({
      id: "dead-links",
      category: "mobile-ux",
      severity: "warning",
      title: `Found ${deadLinkCount} dead placeholder link${deadLinkCount === 1 ? "" : "s"} (href="#" or empty)`,
      detail: "Placeholder links jump users to the top of the page and signal unfinished AI-generated UI.",
      evidence: `${deadLinkCount} anchor tag${deadLinkCount === 1 ? "" : "s"}`,
      fix: "Wire these links to real routes or replace interactive actions with <button type=\"button\">."
    });
  } else {
    findings.push({
      id: "dead-links-clean",
      category: "mobile-ux",
      severity: "pass",
      title: "No dead placeholder links found",
      detail: "No anchors with empty or '#' href values were detected.",
      fix: "No action required."
    });
  }

  // Oversized inline data URIs or HTML payload
  let oversizedDataUriCount = 0;
  let maxDataUriBytes = 0;
  for (const match of html.matchAll(/data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi)) {
    const uriLen = match[0].length;
    if (uriLen > INLINE_DATA_URI_LIMIT_BYTES) {
      oversizedDataUriCount += 1;
      maxDataUriBytes = Math.max(maxDataUriBytes, uriLen);
    }
  }
  if (oversizedDataUriCount > 0) {
    findings.push({
      id: "oversized-data-uri",
      category: "mobile-ux",
      severity: "warning",
      title: `Found ${oversizedDataUriCount} oversized inline data: URI (>100 KB)`,
      detail: "Large base64 assets embedded in HTML slow initial paint and prevent browser caching.",
      evidence: `Largest ~${Math.round(maxDataUriBytes / 1024)} KB`,
      fix: "Extract large images or fonts into static files served with cache headers."
    });
  }
  if (byteLength > HTML_SIZE_LIMIT_BYTES) {
    findings.push({
      id: "oversized-html",
      category: "mobile-ux",
      severity: "warning",
      title: `HTML payload is ${Math.round(byteLength / 1024)} KB (>500 KB)`,
      detail: "Oversized HTML documents delay first render on mobile connections.",
      fix: "Move bundled scripts, styles, and large data arrays out of the initial HTML document."
    });
  }

  // ── 3. Accessibility Basics ──────────────────────────────────────────────
  const htmlTagMatch = html.match(/<html\b[^>]*>/i);
  const langValue = htmlTagMatch ? (getAttributeValue(htmlTagMatch[0], "lang") ?? "").trim() : "";
  if (!langValue) {
    findings.push({
      id: "html-lang-missing",
      category: "accessibility",
      severity: "warning",
      title: "Missing lang attribute on <html>",
      detail: "Screen readers need the document language to select the right pronunciation profile.",
      fix: "Add lang=\"en\" (or your app's primary BCP 47 language tag) to the <html> element."
    });
  } else {
    findings.push({
      id: "html-lang-present",
      category: "accessibility",
      severity: "pass",
      title: `Document language declared (${langValue})`,
      detail: "The <html> element includes a lang attribute.",
      fix: "No action required."
    });
  }

  let missingAltCount = 0;
  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = match[0];
    if (!hasAttribute(tag, "alt")) {
      missingAltCount += 1;
    }
  }
  if (missingAltCount > 0) {
    findings.push({
      id: "img-alt-missing",
      category: "accessibility",
      severity: "warning",
      title: `${missingAltCount} <img> element${missingAltCount === 1 ? "" : "s"} missing alt attribute`,
      detail: "Images without alt text cannot be described to screen-reader users.",
      evidence: `${missingAltCount} image tag${missingAltCount === 1 ? "" : "s"}`,
      fix: "Add descriptive alt=\"...\" text for informative images, or alt=\"\" for purely decorative ones."
    });
  } else {
    findings.push({
      id: "img-alt-clean",
      category: "accessibility",
      severity: "pass",
      title: "All <img> elements have alt attributes",
      detail: "No image tags were missing an alt attribute.",
      fix: "No action required."
    });
  }

  let unlabeledButtonCount = 0;
  for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    const attrs = match[1] ?? "";
    const inner = match[2] ?? "";
    const text = stripTags(inner);
    const hasAriaLabel = Boolean((getAttributeValue(` ${attrs}`, "aria-label") ?? "").trim());
    const hasAriaLabelledBy = Boolean((getAttributeValue(` ${attrs}`, "aria-labelledby") ?? "").trim());
    const hasTitle = Boolean((getAttributeValue(` ${attrs}`, "title") ?? "").trim());
    if (!text && !hasAriaLabel && !hasAriaLabelledBy && !hasTitle) {
      unlabeledButtonCount += 1;
    }
  }
  if (unlabeledButtonCount > 0) {
    findings.push({
      id: "button-unlabeled",
      category: "accessibility",
      severity: "warning",
      title: `${unlabeledButtonCount} unlabeled <button> element${unlabeledButtonCount === 1 ? "" : "s"}`,
      detail: "Icon-only buttons without text or aria-label are invisible to assistive technology.",
      evidence: `${unlabeledButtonCount} button tag${unlabeledButtonCount === 1 ? "" : "s"}`,
      fix: "Add visible button text or an aria-label describing the button's action."
    });
  } else {
    findings.push({
      id: "button-labeled-clean",
      category: "accessibility",
      severity: "pass",
      title: "All <button> elements have accessible names",
      detail: "No empty buttons without text, aria-label, aria-labelledby, or title were found.",
      fix: "No action required."
    });
  }

  const hasH1 = /<h1\b[^>]*>[\s\S]*?<\/h1>/i.test(html);
  if (!hasH1) {
    findings.push({
      id: "h1-missing",
      category: "accessibility",
      severity: "info",
      title: "No <h1> heading found",
      detail: "A single top-level heading helps screen readers and users understand the page structure.",
      fix: "Add a clear <h1> heading describing the primary purpose of the page."
    });
  }

  // ── Compute summary, score & readiness ───────────────────────────────────
  const blockers = findings.filter(f => f.severity === "blocker").length;
  const warnings = findings.filter(f => f.severity === "warning").length;
  const info = findings.filter(f => f.severity === "info").length;
  const passed = findings.filter(f => f.severity === "pass").length;

  const rawScore = 100 - blockers * 25 - warnings * 8 - info * 2;
  const score = Math.max(0, Math.min(100, rawScore));

  const outcomes = findings
    .filter(f => f.severity !== "info")
    .map(f => severityToOutcome(f.severity));
  const readiness = evaluateReadiness(outcomes.length ? outcomes : ["pass"]);

  return {
    tool: "AppPulse QA",
    version: "0.2.0",
    mode: input.mode,
    target: normalizeTarget(input.target),
    auditedAt: new Date().toISOString(),
    ...(input.httpStatus !== undefined ? { httpStatus: input.httpStatus } : {}),
    byteLength,
    durationMs,
    readiness,
    score,
    summary: {
      blockers,
      warnings,
      info,
      passed,
      totalChecks: findings.length
    },
    findings
  };
}
