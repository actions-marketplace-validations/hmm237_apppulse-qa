import { createHmac, timingSafeEqual } from "node:crypto";

export type PlanId = "free" | "pro" | "team";

export interface PlanDefinition {
  id: PlanId;
  name: string;
  priceMonthlyUsd: number;
  tagline: string;
  limits: {
    maxSitemapPages: number;
    maxCloudBaselines: number;
    maxWatchdogMonitors: number;
    cronIntervalHours: number;
  };
  features: string[];
}

export const PLANS: Record<PlanId, PlanDefinition> = {
  free: {
    id: "free",
    name: "Community (MIT)",
    priceMonthlyUsd: 0,
    tagline: "Zero-install static pre-flight + BYO Playwright CLI",
    limits: {
      maxSitemapPages: 8,
      maxCloudBaselines: 2,
      maxWatchdogMonitors: 1,
      cronIntervalHours: 24
    },
    features: [
      "Unlimited single-URL & HTML static audits",
      "Same-origin JS bundle secret scanner",
      "Reusable GitHub Action PR Bot & local MCP Server",
      "Interactive Visual Diff (Swipe, Onion Skin, Zoom)",
      "Portable shareable report links"
    ]
  },
  pro: {
    id: "pro",
    name: "Pro",
    priceMonthlyUsd: 19,
    tagline: "Automated cloud baselines, watchdog monitoring & alerts for solo builders",
    limits: {
      maxSitemapPages: 50,
      maxCloudBaselines: 50,
      maxWatchdogMonitors: 10,
      cronIntervalHours: 6
    },
    features: [
      "Everything in Community",
      "Cloudflare R2 baseline storage & 1-click baseline approval",
      "Up to 10 scheduled Watchdog monitors (every 6h)",
      "Discord, Slack & Resend email regression alerts",
      "Up to 50 pages per sitemap crawl"
    ]
  },
  team: {
    id: "team",
    name: "Team",
    priceMonthlyUsd: 79,
    tagline: "Multi-project QA gate for AI-native product teams & agencies",
    limits: {
      maxSitemapPages: 200,
      maxCloudBaselines: 500,
      maxWatchdogMonitors: 50,
      cronIntervalHours: 1
    },
    features: [
      "Everything in Pro",
      "Up to 50 hourly Watchdog monitors",
      "500 cloud visual baselines across branches",
      "Multi-project workspaces & shared approval audit trail",
      "Priority Cloudflare Browser Rendering runner support"
    ]
  }
};

export function getStripePriceId(plan: Exclude<PlanId, "free">): string | undefined {
  if (plan === "pro") return process.env.STRIPE_PRICE_PRO;
  return process.env.STRIPE_PRICE_TEAM;
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
  toleranceSeconds = 300
): boolean {
  if (!signatureHeader || !webhookSecret) return false;
  const parts = Object.fromEntries(
    signatureHeader.split(",").map(pair => {
      const idx = pair.indexOf("=");
      return idx > 0 ? [pair.slice(0, idx).trim(), pair.slice(idx + 1).trim()] : ["", ""];
    })
  );
  const timestamp = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(timestamp) || !v1) return false;

  const age = Math.abs(Math.floor(Date.now() / 1000) - timestamp);
  if (age > toleranceSeconds) return false;

  const expected = createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(v1, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

export async function createStripeCheckoutSession(params: {
  plan: Exclude<PlanId, "free">;
  customerEmail?: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<{ url: string; sessionId: string }> {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  const priceId = getStripePriceId(params.plan);
  if (!secretKey || !priceId) {
    throw new Error(
      `Stripe billing is not yet configured (set STRIPE_SECRET_KEY and STRIPE_PRICE_${params.plan.toUpperCase()} in Cloudflare/Vercel env).`
    );
  }

  const form = new URLSearchParams();
  form.set("mode", "subscription");
  form.set("line_items[0][price]", priceId);
  form.set("line_items[0][quantity]", "1");
  form.set("success_url", params.successUrl);
  form.set("cancel_url", params.cancelUrl);
  form.set("metadata[plan]", params.plan);
  if (params.customerEmail) {
    form.set("customer_email", params.customerEmail);
  }

  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: form.toString()
  });

  const data = (await res.json()) as { id?: string; url?: string; error?: { message?: string } };
  if (!res.ok || !data.url || !data.id) {
    throw new Error(data.error?.message ?? `Stripe API error (HTTP ${res.status}).`);
  }
  return { url: data.url, sessionId: data.id };
}
