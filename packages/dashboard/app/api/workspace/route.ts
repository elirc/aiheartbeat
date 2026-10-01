import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { deleteWorkspaceItem, getWorkspaceDb, readWorkspace, saveWorkspaceItem, WorkspaceInputError, WorkspaceNotFoundError } from "@/lib/workspace-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const itemId = z.number().int().positive().safe().optional();
const envelope = z.object({ collection: z.enum(["projects", "tasks", "applications"]), id: itemId, data: z.unknown().optional() });

export function GET() {
  try { return NextResponse.json(readWorkspace(getWorkspaceDb()), { headers: { "Cache-Control": "no-store" } }); }
  catch { return NextResponse.json({ error: "Unable to load your workspace. Check that the database is writable." }, { status: 500 }); }
}

async function mutate(request: NextRequest) {
  // This is a local, single-user app. Block cross-origin browser writes.
  if (request.headers.get("origin") !== request.nextUrl.origin || !request.headers.get("content-type")?.includes("application/json")) {
    return NextResponse.json({ error: "Only requests from this workspace are allowed." }, { status: 403 });
  }
  try {
    const parsed = envelope.safeParse(await request.json());
    if (!parsed.success) throw new WorkspaceInputError("Invalid request");
    const { collection, id, data } = parsed.data;
    if (request.method !== "POST" && id === undefined) throw new WorkspaceInputError("An item ID is required");
    if (request.method === "POST" && id !== undefined) throw new WorkspaceInputError("New items cannot specify an ID");
    const db = getWorkspaceDb();
    if (request.method === "DELETE") deleteWorkspaceItem(db, collection, id!);
    else saveWorkspaceItem(db, collection, data, id);
    return NextResponse.json(readWorkspace(db));
  } catch (error) {
    const status = error instanceof WorkspaceNotFoundError ? 404 : error instanceof WorkspaceInputError || error instanceof SyntaxError ? 400 : 500;
    return NextResponse.json({ error: status === 500 ? "Your changes could not be saved. Please try again." : (error as Error).message }, { status });
  }
}
export const POST = mutate;
export const PATCH = mutate;
export const DELETE = mutate;
