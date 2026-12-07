import {NextRequest,NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {createSupabaseAdmin} from "@/lib/server/supabase-admin";
import {SuggestionIdentityChangedError} from "@/lib/server/suggestion-identity";
export const runtime="nodejs";
export const POST=withRouteAuth(async(user,request:NextRequest,context:{params:Promise<{id:string}>})=>{
 const {id}=await context.params;const body=await request.json();
 if(!/^[0-9a-f-]{36}$/i.test(id)||!body||!Number.isFinite(Date.parse(body.expectedUpdatedAt))||!body.choices||typeof body.choices!=="object"||Array.isArray(body.choices)||Object.values(body.choices).some(v=>!["existing","incoming"].includes(String(v))))throw new SuggestionIdentityChangedError("Review the current conflicting values before saving.");
 const {error}=await createSupabaseAdmin().rpc("om_resolve_suggestion_conflicts",{p_user_id:user.id,p_proposal_id:id,p_expected:body.expectedUpdatedAt,p_choices:body.choices});
 if(error)throw new SuggestionIdentityChangedError(error.message);
 return NextResponse.json({saved:true});
},{mappers:[(e:unknown)=>e instanceof SuggestionIdentityChangedError?{status:409,body:{error:e.message}}:undefined]});
