import {NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {refreshAgentMemoryIndex} from "@/lib/server/agent-memory";
import {requireAiAccess} from "@/lib/server/ai-capabilities";
export const runtime="nodejs";export const maxDuration=60;
export const POST=withRouteAuth(async user=>{await requireAiAccess(user.id);return NextResponse.json(await refreshAgentMemoryIndex(user.id));},{bearer:true});
