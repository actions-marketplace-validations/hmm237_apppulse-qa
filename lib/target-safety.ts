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
}

export interface SafeFetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  resolve?: (hostname: string) => Promise<PinnedAddress[]>;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 8000;
const DNS_TIMEOUT_MS = 3000;
const EXCLUDED_HEADERS = new Set([
  "connection",
  "transfer-encoding",
  "set-cookie",
  "alt-svc"
]);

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

export async function safeFetchHtml(input: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const target = validateExternalHttpsUrl(input);
  const pinned = await pinPublicEndpoint(target, options.resolve);
  const startedAt = Date.now();

  return new Promise<SafeFetchResult>((resolve, reject) => {
    const req = httpsRequest(
      target,
      {
        method: "GET",
        agent: false,
        family: pinned.family,
        rejectUnauthorized: true,
        lookup: (_hostname, _opts, callback) => callback(null, pinned.address, pinned.family),
        headers: {
          accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
          "accept-language": "en-US,en;q=0.9",
          "user-agent": "AppPulse-QA-Static-Audit/0.1"
        },
        signal: AbortSignal.timeout(timeoutMs)
      },
      res => {
        const status = res.statusCode ?? 502;
        if (status >= 300 && status < 400) {
          const location = res.headers.location ?? "(unknown)";
          res.destroy();
          reject(new Error(`Redirect blocked (${status} -> ${location}). Submit the final HTTPS URL directly.`));
          return;
        }
        const safeHeaders: Record<string, string> = {};
        for (const [key, value] of Object.entries(res.headers)) {
          const lower = key.toLowerCase();
          if (value !== undefined && !EXCLUDED_HEADERS.has(lower)) {
            safeHeaders[lower] = Array.isArray(value) ? value.join(", ") : value;
          }
        }
        const contentType = safeHeaders["content-type"] ?? "";
        if (
          contentType &&
          !/\b(text\/html|application\/xhtml\+xml|text\/plain)\b/i.test(contentType)
        ) {
          res.destroy();
          reject(new Error(`Unsupported content type: ${contentType.split(";")[0].trim()}.`));
          return;
        }

        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > maxBytes) {
            res.destroy(new Error(`Response exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`));
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          const body = Buffer.concat(chunks);
          resolve({
            finalUrl: target.toString(),
            status,
            headers: safeHeaders,
            html: body.toString("utf8"),
            byteLength: body.byteLength,
            durationMs: Date.now() - startedAt
          });
        });
      }
    );

    req.on("error", reject);
    req.end();
  });
}
