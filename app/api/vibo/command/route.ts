import { NextResponse } from "next/server";
import { mutateProjectAction } from "@/lib/vibo-service";

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      type: Parameters<typeof mutateProjectAction>[0]["type"];
      projectId: string;
      payload?: Record<string, unknown>;
    };

    const result = await mutateProjectAction(body);
    return NextResponse.json(result, { status: result.ok ? 200 : 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ ok: false, message }, { status: 500 });
  }
}
