import { NextResponse } from "next/server";
import { loadProjectContext } from "@/lib/vibo-service";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const context = await loadProjectContext(id);
    return NextResponse.json({ ok: true, context });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}
