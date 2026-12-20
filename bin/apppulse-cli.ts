#!/usr/bin/env node
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { runStaticAudit } from "../lib/audit";
import {
  compareEvidenceBundles,
  computeBundleScoreAndReadiness,
  sha256Hex,
  validateEvidenceBundle,
  type EvidenceBundle,
  type RuntimeCheckResult
} from "../lib/bundle";
import {
  generateBriefMarkdown,
  generateBundleBriefMarkdown,
  generateBundleFixPrompt,
  generateFixPrompt,
  generatePrCommentMarkdown,
  generateSiteBriefMarkdown,
  generateSiteFixPrompt
} from "../lib/prompts";
import { viewports } from "../lib/quality";
import { runSiteAudit } from "../lib/sitemap";
import { pinPublicEndpoint, safeFetchHtml, validateExternalHttpsUrl } from "../lib/target-safety";

const MAX_LOCAL_HTML_BYTES = 2 * 1024 * 1024;

interface MinimalPlaywrightResponse {
  status(): number;
  headers(): Record<string, string>;
}

interface MinimalPlaywrightPage {
  on(event: "console", listener: (msg: { type(): string; text(): string }) => void): void;
  on(event: "pageerror", listener: (err: Error) => void): void;
  on(
    event: "response",
    listener: (res: { status(): number; url(): string }) => void
  ): void;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  goto(url: string, options: { waitUntil: "networkidle" | "load"; timeout: number }): Promise<MinimalPlaywrightResponse | null>;
  content(): Promise<string>;
  evaluate<T>(fn: () => T): Promise<T>;
  screenshot(options: { fullPage: boolean; animations: "disabled" }): Promise<Buffer>;
}

interface MinimalPlaywrightContext {
  newPage(): Promise<MinimalPlaywrightPage>;
  close(): Promise<void>;
}

interface MinimalPlaywrightBrowser {
  newContext(options: { viewport: { width: number; height: number }; ignoreHTTPSErrors: boolean }): Promise<MinimalPlaywrightContext>;
  close(): Promise<void>;
}

interface MinimalPlaywrightModule {
  chromium: {
    launch(options: { headless: boolean }): Promise<MinimalPlaywrightBrowser>;
  };
}

function getFlag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  return args[index + 1];
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function printHelp() {
  console.log(`AppPulse QA CLI v0.2.0

Usage:
  apppulse-qa static <url-or-html-path> [--out <file>] [--brief <file>] [--prompt <file>] [--fail-on blocker|warning|none]
  apppulse-qa run <url> [--allow-local] [--out apppulse-bundle.json] [--no-screenshots] [--build <label>] [--env <name>] [--timeout <ms>]
  apppulse-qa compare <baseline.json> <candidate.json> [--tolerance 0.1] [--out <file>] [--brief <file>] [--prompt <file>]
  apppulse-qa --help

Examples:
  npm run cli -- static https://example.com --brief BRIEF.md
  npm run cli -- static ./index.html --out report.json --prompt fix.txt --fail-on blocker
  npm run cli -- run http://127.0.0.1:3000 --allow-local --out apppulse-bundle.json --build v1.0.0
  npm run cli -- compare baseline.json candidate.json --tolerance 0.1 --out diff.json
`);
}

async function handleStatic(args: string[]): Promise<number> {
  const target = args[0];
  if (!target) {
    console.error("Error: Missing <url-or-html-path> argument.");
    printHelp();
    return 2;
  }

  const outFile = getFlag(args, "--out");
  const briefFile = getFlag(args, "--brief");
  const promptFile = getFlag(args, "--prompt");
  const failOn = (getFlag(args, "--fail-on") ?? "blocker").toLowerCase();

  let report;
  if (/^https?:\/\//i.test(target)) {
    const fetched = await safeFetchHtml(target);
    report = runStaticAudit({
      mode: "url",
      target: fetched.finalUrl,
      html: fetched.html,
      headers: fetched.headers,
      httpStatus: fetched.status,
      byteLength: fetched.byteLength,
      durationMs: fetched.durationMs
    });
  } else {
    const fullPath = resolve(target);
    const info = await stat(fullPath);
    if (info.size > MAX_LOCAL_HTML_BYTES) {
      throw new Error(`HTML file exceeds the 2 MB limit (${info.size} bytes).`);
    }
    const startedAt = Date.now();
    const html = await readFile(fullPath, "utf8");
    report = runStaticAudit({
      mode: "html",
      target: basename(fullPath),
      html,
      byteLength: Buffer.byteLength(html, "utf8"),
      durationMs: Date.now() - startedAt
    });
  }

  const fixPrompt = generateFixPrompt(report);
  const briefMarkdown = generateBriefMarkdown(report);

  if (outFile) await writeFile(resolve(outFile), JSON.stringify(report, null, 2), "utf8");
  if (briefFile) await writeFile(resolve(briefFile), briefMarkdown, "utf8");
  if (promptFile) await writeFile(resolve(promptFile), fixPrompt, "utf8");

  console.log(
    `[AppPulse QA] ${report.target} -> ${report.readiness} (${report.score}/100) | ` +
      `${report.summary.blockers} blocker(s), ${report.summary.warnings} warning(s), ${report.summary.passed} passed`
  );

  if (failOn === "none") return 0;
  if (failOn === "warning" && (report.summary.blockers > 0 || report.summary.warnings > 0)) return 1;
  if (report.summary.blockers > 0) return 1;
  return 0;
}

async function handleRun(args: string[]): Promise<number> {
  const rawUrl = args[0];
  if (!rawUrl) {
    console.error("Error: Missing <url> argument.");
    printHelp();
    return 2;
  }

  const allowLocal = hasFlag(args, "--allow-local");
  const noScreenshots = hasFlag(args, "--no-screenshots");
  const outFile = getFlag(args, "--out") ?? "apppulse-bundle.json";
  const buildLabel = getFlag(args, "--build");
  const environment = getFlag(args, "--env");
  const timeoutMs = Number(getFlag(args, "--timeout") ?? "15000");

  const parsedUrl = new URL(rawUrl);
  const isLoopback =
    parsedUrl.protocol === "http:" &&
    (parsedUrl.hostname === "127.0.0.1" || parsedUrl.hostname === "localhost" || parsedUrl.hostname === "[::1]");

  if (isLoopback) {
    if (!allowLocal) {
      throw new Error("Local HTTP targets require the explicit --allow-local flag.");
    }
  } else {
    const validated = validateExternalHttpsUrl(rawUrl);
    await pinPublicEndpoint(validated);
  }

  let playwrightMod: MinimalPlaywrightModule;
  try {
    const moduleName = "playwright";
    playwrightMod = (await import(moduleName)) as MinimalPlaywrightModule;
  } catch {
    console.error(
      "Error: Playwright is not installed in this environment.\n" +
        "Install it to run browser checks:\n" +
        "  npm i -D playwright && npx playwright install chromium"
    );
    return 2;
  }

  const browser = await playwrightMod.chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: viewports.desktop,
      ignoreHTTPSErrors: false
    });
    try {
      const page = await context.newPage();
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      const failedRequests: string[] = [];

      page.on("console", msg => {
        if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 200));
      });
      page.on("pageerror", err => {
        pageErrors.push((err.message || String(err)).slice(0, 200));
      });
      page.on("response", res => {
        try {
          if (res.status() >= 400 && new URL(res.url()).origin === parsedUrl.origin) {
            failedRequests.push(`${res.status()} ${res.url().slice(0, 120)}`);
          }
        } catch {
          // Ignore malformed response URLs.
        }
      });

      const loadStart = Date.now();
      const response = await page.goto(parsedUrl.toString(), {
        waitUntil: "networkidle",
        timeout: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 15000
      });
      const loadDuration = Date.now() - loadStart;
      const httpStatus = response?.status() ?? 0;
      const headers = response?.headers() ?? {};
      const html = await page.content();

      const desktopPng = noScreenshots
        ? undefined
        : await page.screenshot({ fullPage: false, animations: "disabled" });

      const brokenImagesStart = Date.now();
      const imageStats = await page.evaluate(() => {
        const imgs = Array.from(document.querySelectorAll("img"));
        const broken = imgs.filter(img => !img.complete || img.naturalWidth === 0).length;
        return { total: imgs.length, broken };
      });
      const brokenImagesDuration = Date.now() - brokenImagesStart;

      // Mobile viewport check
      await page.setViewportSize(viewports.mobile);
      const overflowStart = Date.now();
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth
      }));
      const overflowDuration = Date.now() - overflowStart;
      const mobilePng = noScreenshots
        ? undefined
        : await page.screenshot({ fullPage: false, animations: "disabled" });

      const runtimeChecks: RuntimeCheckResult[] = [
        {
          id: "page-load",
          name: "Page load (HTTP < 400)",
          status: httpStatus > 0 && httpStatus < 400 ? "passed" : "failed",
          duration_ms: loadDuration,
          detail: httpStatus ? `Loaded with HTTP ${httpStatus}.` : "No HTTP response received."
        },
        {
          id: "console-errors",
          name: "Zero console errors",
          status: consoleErrors.length === 0 ? "passed" : "failed",
          duration_ms: 1,
          detail:
            consoleErrors.length === 0
              ? "No console.error entries recorded."
              : `${consoleErrors.length} console error(s) captured.`,
          ...(consoleErrors.length ? { evidence: consoleErrors.slice(0, 3).join(" | ") } : {})
        },
        {
          id: "uncaught-exceptions",
          name: "Zero uncaught page errors",
          status: pageErrors.length === 0 ? "passed" : "failed",
          duration_ms: 1,
          detail:
            pageErrors.length === 0
              ? "No uncaught runtime exceptions."
              : `${pageErrors.length} uncaught exception(s) captured.`,
          ...(pageErrors.length ? { evidence: pageErrors.slice(0, 3).join(" | ") } : {})
        },
        {
          id: "failed-requests",
          name: "No failed network requests",
          status: failedRequests.length === 0 ? "passed" : "failed",
          duration_ms: 1,
          detail:
            failedRequests.length === 0
              ? "All same-origin requests succeeded."
              : `${failedRequests.length} same-origin request(s) returned HTTP >= 400.`,
          ...(failedRequests.length ? { evidence: failedRequests.slice(0, 3).join(" | ") } : {})
        },
        {
          id: "broken-images",
          name: "All images loaded cleanly",
          status: imageStats.broken === 0 ? "passed" : "failed",
          duration_ms: brokenImagesDuration,
          detail: `${imageStats.total - imageStats.broken}/${imageStats.total} images loaded with naturalWidth > 0.`
        },
        {
          id: "mobile-overflow",
          name: "No horizontal overflow (390px)",
          status: overflow.scrollWidth <= overflow.clientWidth ? "passed" : "failed",
          duration_ms: overflowDuration,
          detail:
            overflow.scrollWidth <= overflow.clientWidth
              ? `scrollWidth (${overflow.scrollWidth}) <= clientWidth (${overflow.clientWidth}).`
              : `Mobile layout overflows horizontally by ${overflow.scrollWidth - overflow.clientWidth}px.`,
          ...(overflow.scrollWidth > overflow.clientWidth
            ? { evidence: `scrollWidth (${overflow.scrollWidth}) > clientWidth (${overflow.clientWidth})` }
            : {})
        }
      ];

      const staticAudit = runStaticAudit({
        mode: "url",
        target: parsedUrl.toString(),
        html,
        headers,
        httpStatus,
        durationMs: loadDuration
      });

      const evaluated = computeBundleScoreAndReadiness(staticAudit, runtimeChecks);
      const bundle: EvidenceBundle = {
        schema: "apppulse.bundle.v1",
        tool: "AppPulse QA",
        version: "0.2.0",
        createdAt: new Date().toISOString(),
        targetUrl: parsedUrl.toString(),
        ...(buildLabel ? { buildLabel } : {}),
        ...(environment ? { environment } : {}),
        staticAudit,
        runtimeChecks,
        captures: {
          ...(desktopPng
            ? {
                desktop: {
                  viewport: "desktop",
                  width: viewports.desktop.width,
                  height: viewports.desktop.height,
                  sha256: sha256Hex(desktopPng),
                  pngBase64: desktopPng.toString("base64")
                }
              }
            : {}),
          ...(mobilePng
            ? {
                mobile: {
                  viewport: "mobile",
                  width: viewports.mobile.width,
                  height: viewports.mobile.height,
                  sha256: sha256Hex(mobilePng),
                  pngBase64: mobilePng.toString("base64")
                }
              }
            : {})
        },
        readiness: evaluated.readiness,
        score: evaluated.score
      };

      const prCommentFile = getFlag(args, "--pr-comment");
      await writeFile(resolve(outFile), JSON.stringify(bundle, null, 2), "utf8");
      if (prCommentFile) {
        await writeFile(resolve(prCommentFile), generatePrCommentMarkdown(bundle), "utf8");
      }
      console.log(
        `[AppPulse QA] Saved bundle to ${outFile} | ${bundle.readiness} (${bundle.score}/100) | ` +
          `${runtimeChecks.filter(c => c.status === "failed").length} failed runtime check(s)`
      );
      return bundle.readiness === "BLOCKED" ? 1 : 0;
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

async function handleSite(args: string[]): Promise<number> {
  const targetUrl = args[0];
  if (!targetUrl) {
    console.error("Error: Missing <https://url> argument for site audit.");
    printHelp();
    return 2;
  }
  const maxPages = Number(getFlag(args, "--max-pages") ?? "8");
  const outFile = getFlag(args, "--out");
  const briefFile = getFlag(args, "--brief");
  const promptFile = getFlag(args, "--prompt");

  const report = await runSiteAudit(targetUrl, {
    maxPages: Number.isFinite(maxPages) ? maxPages : 8
  });

  if (outFile) await writeFile(resolve(outFile), JSON.stringify(report, null, 2), "utf8");
  if (briefFile) await writeFile(resolve(briefFile), generateSiteBriefMarkdown(report), "utf8");
  if (promptFile) await writeFile(resolve(promptFile), generateSiteFixPrompt(report), "utf8");

  console.log(
    `[AppPulse QA] Site ${report.siteUrl} (${report.pagesAudited} pages via ${report.discoverySource}) | ` +
      `${report.readiness} | avg ${report.averageScore}/100 (lowest ${report.lowestScore}/100)`
  );
  return report.readiness === "BLOCKED" ? 1 : 0;
}

async function handleCompare(args: string[]): Promise<number> {
  const baselinePath = args[0];
  const candidatePath = args[1];
  if (!baselinePath || !candidatePath) {
    console.error("Error: Missing <baseline.json> <candidate.json> arguments.");
    printHelp();
    return 2;
  }

  const tolerance = getFlag(args, "--tolerance") ?? "0.1";
  const outFile = getFlag(args, "--out");
  const briefFile = getFlag(args, "--brief");
  const promptFile = getFlag(args, "--prompt");
  const prCommentFile = getFlag(args, "--pr-comment");

  const baseline = validateEvidenceBundle(JSON.parse(await readFile(resolve(baselinePath), "utf8")));
  const candidate = validateEvidenceBundle(JSON.parse(await readFile(resolve(candidatePath), "utf8")));
  const comparison = compareEvidenceBundles(baseline, candidate, tolerance);

  if (outFile) await writeFile(resolve(outFile), JSON.stringify(comparison, null, 2), "utf8");
  if (briefFile) await writeFile(resolve(briefFile), generateBundleBriefMarkdown(candidate, comparison), "utf8");
  if (promptFile) await writeFile(resolve(promptFile), generateBundleFixPrompt(candidate, comparison), "utf8");
  if (prCommentFile) await writeFile(resolve(prCommentFile), generatePrCommentMarkdown(candidate, comparison), "utf8");

  console.log(
    `[AppPulse QA] Compare verdict: ${comparison.verdict} (score delta ${comparison.scoreDelta >= 0 ? "+" : ""}${comparison.scoreDelta}) | ` +
      `new blockers: ${comparison.staticDiff.newBlockers.length}, new warnings: ${comparison.staticDiff.newWarnings.length}`
  );
  return comparison.verdict === "REGRESSION" ? 1 : 0;
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === "--help" || argv[0] === "-h") {
    printHelp();
    return;
  }

  const [command, ...rest] = argv;
  let exitCode = 0;
  if (command === "static") {
    exitCode = await handleStatic(rest);
  } else if (command === "site") {
    exitCode = await handleSite(rest);
  } else if (command === "run") {
    exitCode = await handleRun(rest);
  } else if (command === "compare") {
    exitCode = await handleCompare(rest);
  } else {
    console.error(`Unknown command: ${command}`);
    printHelp();
    exitCode = 2;
  }
  process.exitCode = exitCode;
}

main().catch(err => {
  console.error(`[AppPulse QA] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
