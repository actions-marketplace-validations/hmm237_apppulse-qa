import { runStaticAudit } from "./audit";
import {
  computeBundleScoreAndReadiness,
  sha256Hex,
  type EvidenceBundle,
  type RuntimeCheckResult
} from "./bundle";
import { viewports } from "./quality";
import { safeFetchHtml, safeFetchSameOriginScripts, validateExternalHttpsUrl } from "./target-safety";

export interface HostedBrowserStatus {
  configured: boolean;
  provider: "cloudflare-browser-rendering" | "none";
}

export function getHostedBrowserStatus(): HostedBrowserStatus {
  const configured = Boolean(
    process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN
  );
  return {
    configured,
    provider: configured ? "cloudflare-browser-rendering" : "none"
  };
}

async function cfBrowserScreenshot(
  accountId: string,
  token: string,
  url: string,
  width: number,
  height: number
): Promise<Buffer> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/browser-rendering/screenshot`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        url,
        viewport: { width, height },
        gotoOptions: { waitUntil: "networkidle2", timeout: 15000 }
      })
    }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Cloudflare Browser Rendering screenshot failed (HTTP ${res.status}): ${errText.slice(0, 140)}`);
  }
  const arrayBuf = await res.arrayBuffer();
  return Buffer.from(arrayBuf);
}

async function cfBrowserContent(accountId: string, token: string, url: string): Promise<string> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/browser-rendering/content`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        url,
        gotoOptions: { waitUntil: "networkidle2", timeout: 15000 }
      })
    }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Cloudflare Browser Rendering content failed (HTTP ${res.status}): ${errText.slice(0, 140)}`);
  }
  const data = (await res.json()) as { result?: string; success?: boolean; errors?: Array<{ message?: string }> };
  if (!data.success || typeof data.result !== "string") {
    throw new Error(data.errors?.[0]?.message ?? "Cloudflare Browser Rendering returned empty content.");
  }
  return data.result;
}

export async function runHostedBrowserAudit(inputUrl: string): Promise<EvidenceBundle> {
  const safeUrl = validateExternalHttpsUrl(inputUrl).toString();
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();

  if (!accountId || !token) {
    throw new Error(
      "Hosted Deep Browser Audit requires Cloudflare Browser Rendering (set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN on Cloudflare Workers Paid $5/mo, or run the free local Playwright CLI)."
    );
  }

  // 1. Fetch HTTP headers & same-origin JS bundles via DNS-pinned SSRF guard first
  const fetched = await safeFetchHtml(safeUrl);
  const externalScripts = await safeFetchSameOriginScripts(fetched.finalUrl, fetched.html, {
    maxScripts: 5
  });

  // 2. Render hydrated DOM + desktop & mobile screenshots via Cloudflare Browser Rendering
  const startedAt = Date.now();
  const [renderedHtml, desktopPng, mobilePng] = await Promise.all([
    cfBrowserContent(accountId, token, fetched.finalUrl),
    cfBrowserScreenshot(accountId, token, fetched.finalUrl, viewports.desktop.width, viewports.desktop.height),
    cfBrowserScreenshot(accountId, token, fetched.finalUrl, viewports.mobile.width, viewports.mobile.height)
  ]);
  const renderDuration = Date.now() - startedAt;

  // 3. Audit the hydrated DOM (catches SPA-rendered <h1>, buttons, images, etc.) + headers + JS chunks
  const staticAudit = runStaticAudit({
    mode: "url",
    target: fetched.finalUrl,
    html: renderedHtml,
    headers: fetched.headers,
    httpStatus: fetched.status,
    byteLength: Buffer.byteLength(renderedHtml, "utf8"),
    durationMs: renderDuration,
    externalScripts,
    cookieIssues: fetched.cookieIssues,
    redirectChain: fetched.redirectChain
  });

  const hasHydratedH1 = /<h1\b[^>]*>[\s\S]*?<\/h1>/i.test(renderedHtml);
  const runtimeChecks: RuntimeCheckResult[] = [
    {
      id: "cf-http-status",
      name: "Page loads with HTTP 2xx/3xx",
      status: fetched.status < 400 ? "passed" : "failed",
      duration_ms: fetched.durationMs,
      detail: `Responded with HTTP ${fetched.status}.`
    },
    {
      id: "cf-hydrated-dom",
      name: "Hydrated DOM renders visible content",
      status: renderedHtml.trim().length > 100 ? "passed" : "failed",
      duration_ms: renderDuration,
      detail: hasHydratedH1
        ? "Hydrated DOM rendered successfully with <h1> heading."
        : "Hydrated DOM rendered, but no <h1> heading was found after JS execution."
    },
    {
      id: "cf-desktop-screenshot",
      name: "Desktop (1280x800) Chromium capture",
      status: desktopPng.byteLength > 0 ? "passed" : "failed",
      duration_ms: renderDuration,
      detail: `Captured ${Math.round(desktopPng.byteLength / 1024)} KB PNG via Cloudflare Browser Rendering.`
    },
    {
      id: "cf-mobile-screenshot",
      name: "Mobile (390x844) Chromium capture",
      status: mobilePng.byteLength > 0 ? "passed" : "failed",
      duration_ms: renderDuration,
      detail: `Captured ${Math.round(mobilePng.byteLength / 1024)} KB PNG via Cloudflare Browser Rendering.`
    }
  ];

  const evaluated = computeBundleScoreAndReadiness(staticAudit, runtimeChecks);

  return {
    schema: "apppulse.bundle.v1",
    tool: "AppPulse QA",
    version: "0.2.0",
    createdAt: new Date().toISOString(),
    targetUrl: fetched.finalUrl,
    buildLabel: "hosted-browser",
    environment: "cloudflare-browser-rendering",
    staticAudit,
    runtimeChecks,
    captures: {
      desktop: {
        viewport: "desktop",
        width: viewports.desktop.width,
        height: viewports.desktop.height,
        sha256: sha256Hex(desktopPng),
        pngBase64: desktopPng.toString("base64")
      },
      mobile: {
        viewport: "mobile",
        width: viewports.mobile.width,
        height: viewports.mobile.height,
        sha256: sha256Hex(mobilePng),
        pngBase64: mobilePng.toString("base64")
      }
    },
    readiness: evaluated.readiness,
    score: evaluated.score
  };
}
