import { NextResponse } from "next/server";
import { withRouteAuth } from "@/lib/server/route-envelope";
import { undoNotebookChange } from "@/lib/server/memory-notebook";
export const runtime = "nodejs";
export const POST = withRouteAuth(async (user, _request, context: {params: Promise<{id:string}>}) => {
 const { id } = await context.params;
 if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({error:"Invalid change."},{status:400});
 await undoNotebookChange(user.id,id);
 return NextResponse.json({ undone:true });
}, { mappers: [(error) => error instanceof Error && /MEMORY_NOT_FOUND/.test(error.message) ? 404 : error instanceof Error && /MEMORY_STALE/.test(error.message) ? 409 : undefined] });
