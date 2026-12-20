import { NextResponse } from "next/server";
import { SAMPLE_FAILING_HTML } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    {
      label: "sample-failing-app.html",
      html: SAMPLE_FAILING_HTML
    },
    {
      status: 200,
      headers: { "Cache-Control": "no-store" }
    }
  );
}
