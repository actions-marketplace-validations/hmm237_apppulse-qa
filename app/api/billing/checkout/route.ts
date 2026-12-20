import { NextResponse } from "next/server";
import { createStripeCheckoutSession, PLANS, type PlanId } from "@/lib/billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    {
      plans: Object.values(PLANS),
      stripeConfigured: Boolean(process.env.STRIPE_SECRET_KEY)
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { plan?: unknown; email?: unknown };
    const plan = body.plan as PlanId;
    if (plan !== "pro" && plan !== "team") {
      return NextResponse.json(
        { error: "Select 'pro' or 'team' plan to start checkout." },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const origin = new URL(request.url).origin;
    const session = await createStripeCheckoutSession({
      plan,
      customerEmail: typeof body.email === "string" && body.email.trim() ? body.email.trim() : undefined,
      successUrl: `${origin}/?checkout=success&plan=${plan}`,
      cancelUrl: `${origin}/?checkout=cancelled`
    });

    return NextResponse.json(session, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not start Stripe checkout." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
}
