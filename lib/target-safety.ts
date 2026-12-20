import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import ipaddr from "ipaddr.js";

export type PinnedAddress = { address: string; family: number };

export interface SafeFetchResult {
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  html: string;
  byteLength: number;
  durationMs: number;
  redirectChain: string[];
  cookieIssues: string[];
}

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  followRedirects?: boolean;
  maxRedirects?: number;
  resolve?: (hostname: string) => Promise<PinnedAddress[]>;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_REDIRECTS = 3;
const DNS_TIMEOUT_MS = 3000;
const MAX_SCRIPT_COUNT = 5;
const MAX_SCRIPT_BYTES = 512 * 1024;
const SCRIPT_TIMEOUT_MS = 3000;
const EXCLUDED_HEADERS = new Set([
  "connection",
  "transfer-encoding",
  "set-cookie",
  "alt-svc"
]);

export function inspectSetCookieHeaders(rawCookies: string | string[] | undefined): string[] {
  if (!rawCookies) return [];
  const list = Array.isArray(rawCookies) ? rawCookies : [rawCookies];
  const issues: string[] = [];
  for (const entry of list) {
    const parts = entry.split(";").map(part => part.trim()).filter(Boolean);
    if (!parts.length) continue;
    const cookieName = (parts[0].split("=")[0] ?? "cookie").trim().slice(0, 40) || "cookie";
    const attrs = parts.slice(1).map(p => p.toLowerCase());
    const missing: string[] = [];
    if (!attrs.includes("secure")) missing.push("Secure");
    if (!attrs.includes("httponly")) missing.push("HttpOnly");
    if (!attrs.some(a => a.startsWith("samesite="))) missing.push("SameSite");
    if (missing.length > 0) {
      issues.push(`${cookieName} (missing ${missing.join(", ")})`);
    }
  }
  return issues;
}

export function isPublicAddress(input: string): boolean {
  if (!ipaddr.isValid(input)) return false;
  const address = ipaddr.process(input);
  if (address.range() !== "unicast") return false;
  if (address instanceof ipaddr.IPv6) {
    return (
      address.match(ipaddr.IPv6.parse("2000::"), 3) &&
      !address.match(ipaddr.IPv6.parse("2001::"), 23) &&
      !address.match(ipaddr.IPv6.parse("3fff::"), 20)
    );
  }
  return true;
}

export function validateExternalHttpsUrl(input: string): URL {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Enter a public HTTPS URL.");
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Enter a valid HTTPS URL (for example, https://example.com).");
  }
  if (url.protocol !== "https:") {
    throw new Error("Only public HTTPS URLs are allowed.");
  }
  if (url.username || url.password) {
    throw new Error("URLs with embedded credentials are not allowed.");
  }
  if (url.port && url.port !== "443") {
    throw new Error("External targets must use default HTTPS port 443.");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
    throw new Error("Local or private hostnames are not allowed.");
  }
  if (ipaddr.isValid(hostname) && !isPublicAddress(hostname)) {
    throw new Error("Private or reserved IP addresses are not allowed.");
  }
  return url;
}

export async function pinPublicEndpoint(
  target: URL,
  resolve: (hostname: string) => Promise<PinnedAddress[]> = hostname => lookup(hostname, { all: true })
): Promise<PinnedAddress> {
  if (target.protocol !== "https:" || (target.port && target.port !== "443")) {
    throw new Error("External targets must use HTTPS on port 443.");
  }
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  if (ipaddr.isValid(hostname)) {
    if (!isPublicAddress(hostname)) {
      throw new Error("Target resolved to a private or reserved address.");
    }
    return { address: hostname, family: hostname.includes(":") ? 6 : 4 };
  }
  const addresses = await Promise.race([
    resolve(hostname),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("Target DNS lookup timed out.")), DNS_TIMEOUT_MS).unref();
    })
  ]);
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error("Target DNS resolved to a private or reserved address.");
  }
  return addresses[0];
}

async function fetchPinnedOnce(
  target: URL,
  pinned: PinnedAddress,
  options: {
    maxBytes: number;
    timeoutMs: number;
    accept: string;
    allowedContentType: RegExp;
  }
): Promise<
  | { kind: "redirect"; status: number; location: string }
  | {
      kind: "ok";
      status: number;
      headers: Record<string, string>;
      cookieIssues: string[];
      body: Buffer;
    }
> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      target,
      {
        method: "GET",
        agent: false,
        family: pinned.family,
        rejectUnauthorized: true,
        lookup: (_hostname, _opts, callback) => callback(null, pinned.address, pinned.family),
        headers: {
          accept: options.accept,
          "accept-language": "en-US,en;q=0.9",
          "user-agent": "AppPulse-QA-Static-Audit/0.2"
        },
        signal: AbortSignal.timeout(options.timeoutMs)
      },
      res => {
        const status = res.statusCode ?? 502;
        if (status >= 300 && status < 400) {
          const location = res.headers.location ?? "";
          res.destroy();
          resolve({ kind: "redirect", status, location });
          return;
        }
        const safeHeaders: Record<string, string> = {};
        for (const [key, value] of Object.entries(res.headers)) {
          const lower = key.toLowerCase();
          if (value !== undefined && !EXCLUDED_HEADERS.has(lower)) {
            safeHeaders[lower] = Array.isArray(value) ? value.join(", ") : value;
          }
        }
        const cookieIssues = inspectSetCookieHeaders(res.headers["set-cookie"]);
        const contentType = safeHeaders["content-type"] ?? "";
        if (contentType && !options.allowedContentType.test(contentType)) {
          res.destroy();
          reject(new Error(`Unsupported content type: ${contentType.split(";")[0].trim()}.`));
          return;
        }

        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > options.maxBytes) {
            res.destroy(new Error(`Response exceeds the ${Math.round(options.maxBytes / (1024 * 1024))} MB limit.`));
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          resolve({
            kind: "ok",
            status,
            headers: safeHeaders,
            cookieIssues,
            body: Buffer.concat(chunks)
          });
        });
      }
    );

    req.on("error", reject);
    req.end();
  });
}

export async function safeFetchHtml(input: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const followRedirects = options.followRedirects ?? true;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const startedAt = Date.now();

  let currentTarget = validateExternalHttpsUrl(input);
  const redirectChain: string[] = [];

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const pinned = await pinPublicEndpoint(currentTarget, options.resolve);
    const result = await fetchPinnedOnce(currentTarget, pinned, {
      maxBytes,
      timeoutMs,
      accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
      allowedContentType: /\b(text\/html|application\/xhtml\+xml|text\/plain)\b/i
    });

    if (result.kind === "ok") {
      return {
        finalUrl: currentTarget.toString(),
        status: result.status,
        headers: result.headers,
        html: result.body.toString("utf8"),
        byteLength: result.body.byteLength,
        durationMs: Date.now() - startedAt,
        redirectChain,
        cookieIssues: result.cookieIssues
      };
    }

    const location = result.location.trim();
    if (!followRedirects) {
      throw new Error(
        `Redirect blocked (${result.status} -> ${location || "(unknown)"}). Submit the final HTTPS URL directly.`
      );
    }
    if (!location) {
      throw new Error(`Redirect (${result.status}) missing Location header.`);
    }
    if (hop >= maxRedirects) {
      throw new Error(`Too many redirects (max ${maxRedirects}). Submit the final HTTPS URL directly.`);
    }

    let nextUrl: URL;
    try {
      nextUrl = new URL(location, currentTarget);
    } catch {
      throw new Error(`Redirect target is not a valid URL (${location}).`);
    }
    redirectChain.push(currentTarget.toString());
    currentTarget = validateExternalHttpsUrl(nextUrl.toString());
  }

  throw new Error(`Too many redirects (max ${maxRedirects}). Submit the final HTTPS URL directly.`);
}

export function extractSameOriginScriptUrls(baseUrl: string, html: string, maxScripts = MAX_SCRIPT_COUNT): string[] {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }
  const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, "");
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const match of cleanHtml.matchAll(/<script\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi)) {
    const rawSrc = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!rawSrc || rawSrc.startsWith("data:") || rawSrc.startsWith("javascript:")) continue;
    try {
      const resolved = new URL(rawSrc, base);
      if (resolved.origin !== base.origin || resolved.protocol !== "https:") continue;
      const normalized = resolved.toString();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      urls.push(normalized);
      if (urls.length >= maxScripts) break;
    } catch {
      continue;
    }
  }
  return urls;
}

export async function safeFetchXml(
  input: string,
  options: { maxBytes?: number; timeoutMs?: number; resolve?: (hostname: string) => Promise<PinnedAddress[]> } = {}
): Promise<{ finalUrl: string; status: number; xml: string }> {
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 5000;
  let currentTarget = validateExternalHttpsUrl(input);

  for (let hop = 0; hop <= DEFAULT_MAX_REDIRECTS; hop += 1) {
    const pinned = await pinPublicEndpoint(currentTarget, options.resolve);
    const result = await fetchPinnedOnce(currentTarget, pinned, {
      maxBytes,
      timeoutMs,
      accept: "application/xml,text/xml,text/plain;q=0.9,*/*;q=0.1",
      allowedContentType: /\b(application\/xml|text\/xml|text\/plain|application\/rss\+xml)\b/i
    });

    if (result.kind === "ok") {
      return {
        finalUrl: currentTarget.toString(),
        status: result.status,
        xml: result.body.toString("utf8")
      };
    }

    const location = result.location.trim();
    if (!location || hop >= DEFAULT_MAX_REDIRECTS) {
      throw new Error("Could not follow sitemap redirect.");
    }
    currentTarget = validateExternalHttpsUrl(new URL(location, currentTarget).toString());
  }

  throw new Error("Could not follow sitemap redirect.");
}

export async function safeFetchSameOriginScripts(
  baseUrl: string,
  html: string,
  options: { resolve?: (hostname: string) => Promise<PinnedAddress[]>; maxScripts?: number } = {}
): Promise<Array<{ url: string; content: string }>> {
  const scriptUrls = extractSameOriginScriptUrls(baseUrl, html, options.maxScripts ?? MAX_SCRIPT_COUNT);
  if (!scriptUrls.length) return [];

  const settled = await Promise.allSettled(
    scriptUrls.map(async scriptUrl => {
      const target = validateExternalHttpsUrl(scriptUrl);
      const pinned = await pinPublicEndpoint(target, options.resolve);
      const res = await fetchPinnedOnce(target, pinned, {
        maxBytes: MAX_SCRIPT_BYTES,
        timeoutMs: SCRIPT_TIMEOUT_MS,
        accept: "application/javascript,text/javascript,*/*;q=0.1",
        allowedContentType: /\b(javascript|ecmascript|text\/plain|application\/octet-stream)\b/i
      });
      if (res.kind !== "ok" || res.status >= 400) return null;
      return { url: scriptUrl, content: res.body.toString("utf8") };
    })
  );

  const scripts: Array<{ url: string; content: string }> = [];
  for (const item of settled) {
    if (item.status === "fulfilled" && item.value) {
      scripts.push(item.value);
    }
  }
  return scripts;
}
