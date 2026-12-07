import type {SupabaseClient} from "@supabase/supabase-js";
import type {SuggestionDuplicateGroup, SuggestionIdentityDecision} from "@/lib/suggestion-identity";

type Db = Pick<SupabaseClient, "from"> & Partial<Pick<SupabaseClient, "rpc">>;
export class SuggestionIdentityChangedError extends Error {}

export async function canonicalSuggestionId(userId: string, id: string, db: Db) {
  if (!db.rpc) return id;
  const result = await db.rpc("om_suggestion_canonical", {p_user_id: userId, p_id: id});
  if (result?.error) throw new Error(result.error.message);
  return typeof result?.data === "string" && /^[0-9a-f-]{36}$/i.test(result.data) ? result.data : id;
}

export async function suggestionReviewGroups(userId: string, ids: string[], db: Db) {
  const groups = new Map<string, SuggestionDuplicateGroup>();
  if (!db.rpc || !ids.length) return groups;
  const result = await db.rpc("om_suggestion_review_groups", {p_user_id: userId, p_ids: ids});
  if (result?.error) throw new Error(result.error.message);
  for (const row of result?.data ?? []) {
    if (row.group) groups.set(row.proposalId, row.group);
  }
  return groups;
}

export async function decideSuggestionGroup(userId: string, groupId: string, input: SuggestionIdentityDecision, db: Db) {
  if (!/^[0-9a-f-]{36}$/i.test(groupId) || !input || !["same", "separate"].includes(input.decision) ||
      !Number.isInteger(input.version) || !Array.isArray(input.members) || input.members.length < 1 || input.members.length > 100 ||
      input.members.some(m => !m || !/^[0-9a-f-]{36}$/i.test(m.id) || !Number.isFinite(Date.parse(m.updatedAt))) || !db.rpc) {
    throw new SuggestionIdentityChangedError("Refresh this identity review before deciding.");
  }
  const result = await db.rpc("om_decide_suggestion_group", {
    p_user_id: userId, p_group_id: groupId, p_version: input.version,
    p_members: input.members, p_decision: input.decision, p_saved_records: input.savedRecords ?? [],
  });
  if (result.error) throw new SuggestionIdentityChangedError(result.error.message);
  return {proposalId: result.data as string};
}
