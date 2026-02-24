import { NextResponse } from "next/server";
import { generateBriefing } from "@/lib/vibo-service";

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { projectId: string };
    const result = await generateBriefing(body.projectId);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}
