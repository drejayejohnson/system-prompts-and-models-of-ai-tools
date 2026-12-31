import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { getPipelines, getOpportunities, updateOpportunityStage, ghlConfigured } from "@/lib/ghl";

export async function GET(req: NextRequest) {
  const { denied } = await requireSession();
  if (denied) return denied;
  if (!ghlConfigured()) return NextResponse.json({ error: "GHL not configured" }, { status: 500 });
  const { searchParams } = new URL(req.url);
  const pipelineId = searchParams.get("pipelineId") ?? undefined;
  const includePipelines = searchParams.get("includePipelines") === "true";
  try {
    const pipelines = await getPipelines();
    const opportunities = await getOpportunities(pipelineId, pipelines);
    return NextResponse.json({ opportunities, pipelines: includePipelines ? pipelines : [] });
  } catch (err) {
    console.error("GHL opportunities error:", err);
    return NextResponse.json({ error: "Failed to fetch opportunities" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  const { denied } = await requireSession();
  if (denied) return denied;
  if (!ghlConfigured()) return NextResponse.json({ error: "GHL not configured" }, { status: 500 });
  const { opportunityId, stageId } = await req.json();
  if (!opportunityId || !stageId) return NextResponse.json({ error: "opportunityId and stageId required" }, { status: 400 });
  try {
    const opportunity = await updateOpportunityStage(opportunityId, stageId);
    return NextResponse.json({ opportunity });
  } catch (err) {
    console.error("GHL update stage error:", err);
    return NextResponse.json({ error: "Failed to update opportunity stage" }, { status: 500 });
  }
}
