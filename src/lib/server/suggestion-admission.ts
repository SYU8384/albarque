import {createHash} from "node:crypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import type {ProposedWorkspaceMutation} from "@/lib/types";

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,stable(v)]));
  return value;
}

/** Reservation identities describe observations; only the database establishes entity identity. */
export function suggestionObservationKey(source: string, mutation: ProposedWorkspaceMutation | Record<string,unknown>) {
  const value = Object.fromEntries(Object.entries(mutation).filter(([key]) =>
    !["id","proposalBatchId","sequenceNo","dedupeKey","selected","reason","confidence","evidence","dependsOnMutationIds","sourceRefs"].includes(key)));
  if (value.task && typeof value.task === "object") {
    value.task = Object.fromEntries(Object.entries(value.task).filter(([key])=>!["sourceProposalBatchId","sourceEmailMessageId","sourceEmailWorkItemId","sourceRefs"].includes(key)));
  }
  return "observation:" + createHash("sha256").update(JSON.stringify(stable({source, value}))).digest("hex");
}

export async function reserveSuggestionObservation(userId: string, key: string, sourceType: string, sourceId: string, title: string, mutation: ProposedWorkspaceMutation | null, db: Pick<SupabaseClient,"from"> & Partial<Pick<SupabaseClient,"rpc">>) {
  if (!db.rpc) return;
  const result = await db.rpc("om_reserve_suggestion", {p_user_id:userId,p_key:key,p_source_type:sourceType,p_source_id:sourceId,p_title:title,p_mutation:mutation});
  if (result?.error) throw new Error(result.error.message);
}

/** Preserve every explicitly edited path when a source observation is refreshed. */
export function preserveSuggestionEdits(existing: ProposedWorkspaceMutation, incoming: ProposedWorkspaceMutation, fields: string[]) {
  const result = structuredClone(incoming) as unknown as Record<string,unknown>;
  for (const field of fields) {
    const path = field.split(".");
    let old: unknown = existing, target: Record<string,unknown> = result;
    for (const part of path) old = old && typeof old === "object" ? (old as Record<string,unknown>)[part] : undefined;
    if (old === undefined) continue;
    for (const part of path.slice(0,-1)) {
      if (!target[part] || typeof target[part] !== "object") target[part] = {};
      target = target[part] as Record<string,unknown>;
    }
    target[path.at(-1)!] = structuredClone(old);
  }
  return result as unknown as ProposedWorkspaceMutation;
}

export async function storeSuggestionObservationMutations(userId: string, mutations: ProposedWorkspaceMutation[], db: Pick<SupabaseClient,"from"> & Partial<Pick<SupabaseClient,"rpc">>) {
  if (!db.rpc) return false;
  const result = await db.rpc("om_store_suggestion_mutations",{p_user_id:userId,p_mutations:mutations});
  if(result?.error)throw new Error(result.error.message);
  if(result?.data?.stored!==true)throw new Error("Suggestion persistence was not confirmed.");
  return true;
}
export async function bindSuggestionReferences(userId: string, references: Record<string,string>, db: Pick<SupabaseClient,"from"> & Partial<Pick<SupabaseClient,"rpc">>) {
  if(!db.rpc||!Object.keys(references).length)return;
  const result=await db.rpc("om_bind_suggestion_references",{p_user_id:userId,p_references:references});
  if(result?.error)throw new Error(result.error.message);
}
