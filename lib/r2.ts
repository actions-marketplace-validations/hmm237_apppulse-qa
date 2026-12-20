import { createHash, createHmac } from "node:crypto";

export interface R2Config {
  accountId: string;
  bucketName: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export function getR2Config(): R2Config | null {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const bucketName = process.env.CLOUDFLARE_R2_BUCKET_NAME?.trim();
  const accessKeyId = process.env.CLOUDFLARE_R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY?.trim();
  if (!accountId || !bucketName || !accessKeyId || !secretAccessKey) return null;
  return { accountId, bucketName, accessKeyId, secretAccessKey };
}

function sha256Hex(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

export function signR2Request(params: {
  config: R2Config;
  method: "GET" | "PUT" | "DELETE";
  key: string;
  body?: string;
  contentType?: string;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const { config, method, key, body = "", contentType } = params;
  const now = params.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const region = "auto";
  const service = "s3";

  const host = `${config.accountId}.r2.cloudflarestorage.com`;
  const encodedKey = key
    .split("/")
    .map(segment => encodeURIComponent(segment))
    .join("/");
  const canonicalUri = `/${encodeURIComponent(config.bucketName)}/${encodedKey}`;
  const payloadHash = sha256Hex(body);

  const headersToSign: Record<string, string> = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate
  };
  if (contentType) {
    headersToSign["content-type"] = contentType;
  }

  const sortedKeys = Object.keys(headersToSign).sort();
  const canonicalHeaders = sortedKeys.map(k => `${k}:${headersToSign[k]}\n`).join("");
  const signedHeaders = sortedKeys.join(";");

  const canonicalRequest = [
    method,
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join("\n");

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: `https://${host}${canonicalUri}`,
    headers: {
      ...headersToSign,
      Authorization: authorization
    }
  };
}

export async function putR2Json(key: string, payload: unknown): Promise<boolean> {
  const config = getR2Config();
  if (!config) return false;
  const body = JSON.stringify(payload);
  const signed = signR2Request({
    config,
    method: "PUT",
    key,
    body,
    contentType: "application/json"
  });
  const res = await fetch(signed.url, {
    method: "PUT",
    headers: signed.headers,
    body
  });
  if (!res.ok) {
    throw new Error(`Cloudflare R2 PUT failed (HTTP ${res.status}).`);
  }
  return true;
}

export async function getR2Json<T = unknown>(key: string): Promise<T | null> {
  const config = getR2Config();
  if (!config) return null;
  const signed = signR2Request({ config, method: "GET", key });
  const res = await fetch(signed.url, { method: "GET", headers: signed.headers });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Cloudflare R2 GET failed (HTTP ${res.status}).`);
  }
  return (await res.json()) as T;
}

export async function deleteR2Object(key: string): Promise<boolean> {
  const config = getR2Config();
  if (!config) return false;
  const signed = signR2Request({ config, method: "DELETE", key });
  const res = await fetch(signed.url, { method: "DELETE", headers: signed.headers });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Cloudflare R2 DELETE failed (HTTP ${res.status}).`);
  }
  return true;
}
