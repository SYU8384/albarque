import {NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {memoryContactLinks} from "@/lib/server/memory-contact-proposals";
import {createSupabaseAdmin} from "@/lib/server/supabase-admin";
import { requireAiAccess } from "@/lib/server/ai-capabilities";
export const GET=withRouteAuth(async user=>NextResponse.json({links:await memoryContactLinks(user.id)}));
export const POST=withRouteAuth(async user=>{await requireAiAccess(user.id);const {data,error}=await createSupabaseAdmin().rpc("om_request_memory_contacts",{p_user_id:user.id});if(error)throw error;return NextResponse.json({enqueued:data});});
