import { NextResponse } from "next/server";
import { verifyStripeWebhookSignature, type PlanId } from "@/lib/billing";
import { upsertSubscriptionPlan } from "@/lib/cloud-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return NextResponse.json(
      { error: "STRIPE_WEBHOOK_SECRET is not configured." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const rawBody = await request.text();
  const signature = request.headers.get("stripe-signature");
  if (!verifyStripeWebhookSignature(rawBody, signature, webhookSecret)) {
    return NextResponse.json(
      { error: "Invalid Stripe webhook signature." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  let event: {
    type?: string;
    data?: {
      object?: {
        customer?: string;
        subscription?: string;
        customer_email?: string;
        customer_details?: { email?: string };
        metadata?: { plan?: string };
        status?: string;
      };
    };
  };

  try {
    event = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON webhook payload." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const obj = event.data?.object;
  const email = obj?.customer_details?.email ?? obj?.customer_email;
  const planRaw = obj?.metadata?.plan;
  const plan: PlanId = planRaw === "team" ? "team" : planRaw === "pro" ? "pro" : "free";

  if (event.type === "checkout.session.completed" && email) {
    await upsertSubscriptionPlan({
      email,
      plan,
      stripeCustomerId: obj?.customer,
      stripeSubscriptionId: obj?.subscription,
      status: "active"
    });
  } else if (event.type === "customer.subscription.deleted" && email) {
    await upsertSubscriptionPlan({
      email,
      plan: "free",
      stripeCustomerId: obj?.customer,
      status: "canceled"
    });
  }

  return NextResponse.json({ received: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
}
