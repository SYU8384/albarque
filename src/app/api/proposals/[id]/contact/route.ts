import {NextRequest,NextResponse} from "next/server";
import {withRouteAuth} from "@/lib/server/route-envelope";
import {createSupabaseAdmin} from "@/lib/server/supabase-admin";
import {getReviewPacket} from "@/lib/server/review-store";
import {normalizeLocalizedLabels} from "@/lib/contact-names";
import {decideContactReconciliation,loadContactSnapshot} from "@/lib/server/contact-reconciliation";
export const PATCH=withRouteAuth(async(user,request:NextRequest,context:{params:Promise<{id:string}>})=>{
 const {id}=await context.params;const body=await request.json();const f=body.fields;
 if(!f||typeof f.label!=="string"||!f.label.trim()||Object.entries(f).some(([k,v])=>k!=="localizedLabels"&&!(k==="parentOrganizationId"&&v===null)&&(typeof v!=="string"||v.length>1200))||f.localizedLabels!==undefined&&JSON.stringify(normalizeLocalizedLabels(f.localizedLabels))!==JSON.stringify(f.localizedLabels)||f.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)||!body.expectedUpdatedAt||typeof body.mutationId!=="string")return NextResponse.json({error:"Check the contact fields."},{status:400});
 const db=createSupabaseAdmin();const {error}=await db.rpc("om_edit_contact_proposal",{p_user_id:user.id,p_id:id,p_expected:body.expectedUpdatedAt,p_mutation_id:body.mutationId,p_fields:f,p_contact_id:body.linkContactId??null});
 if(error)return NextResponse.json({error:"This proposal changed or could not be saved. Reopen it and try again."},{status:409});
 const snapshot=await loadContactSnapshot(user.id,body.mutationId,db);
 if(snapshot){const result=decideContactReconciliation(snapshot);const saved=await db.rpc("om_commit_contact_reconciliation",{p_user_id:user.id,p_mutation_id:body.mutationId,p_fingerprint:snapshot.fingerprint,p_result:result});if(saved.error)return NextResponse.json({error:"This proposal changed. Reopen it to review your saved edits."},{status:409});}
 return NextResponse.json({proposal:await getReviewPacket(user.id,id,db)});
});
