import { NextResponse } from "next/server";
import { createSampleBundles } from "@/lib/bundle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const samples = createSampleBundles();
  return NextResponse.json(samples, {
    status: 200,
    headers: { "Cache-Control": "no-store" }
  });
}
