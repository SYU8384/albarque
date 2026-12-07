import { AsyncLocalStorage } from "node:async_hooks";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "./supabase-admin";

type Db = Pick<SupabaseClient, "from"> & Partial<Pick<SupabaseClient, "rpc">>;
type Policy = { id: string; enabled: boolean; ai_enabled: boolean; learning_source_enabled: boolean; automation_revision: number; automation_since: string | null; status: string; sourceCreatedAt?: string; sourceReceivedAt?: string };
/** An owner-requested recent-mail triage request that admitted this message (om_recent_triage_grant). */
export type RecentTriageGrant = { requestId: string; accountId: string; revision: number; from: string; through: string };
type Scope = { userId: string; messageId: string; revision?: number; accountId?: string; grant?: RecentTriageGrant | null; db: Db };
const scope = new AsyncLocalStorage<Scope>();
export class EmailAutomationStopped extends Error {
  constructor() { super("Automatic assistance is disabled or its account policy changed."); }
}

export async function emailAccountPolicy(userId: string, messageId: string, db: Db = createSupabaseAdmin()): Promise<Policy | null> {
  if (process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL !== "true") return null;
  const message = await db.from("email_messages").select("account_id,provider,processed_at,received_at").eq("user_id", userId).eq("id", messageId).maybeSingle();
  if (message.error) throw new Error(message.error.message);
  if (!message.data) throw new EmailAutomationStopped();
  let query = db.from("email_accounts").select("id,enabled,ai_enabled,learning_source_enabled,automation_revision,automation_since,status").eq("user_id", userId);
  if (message.data.account_id) query = query.eq("id", message.data.account_id);
  else query = query.eq("provider", message.data.provider).not("legacy_connector_id", "is", null);
  const account = await query.maybeSingle();
  if (account.error) throw new Error(account.error.message);
  if (!account.data) throw new EmailAutomationStopped();
  return { ...account.data, sourceCreatedAt: message.data.processed_at, sourceReceivedAt: message.data.received_at } as Policy;
}
export function policyAllowsAutomation(policy: Policy | null, createdAt?: string, learning = false, grant?: RecentTriageGrant | null) {
  if (!policy) return true;
  if (!(policy.enabled && policy.ai_enabled && policy.status === "connected" && (!learning || policy.learning_source_enabled))) return false;
  // The only way past the epoch: mail the owner explicitly asked to have sorted, while the
  // account is still in the state they asked under. Learning never uses it.
  if (!learning && recentTriageCovers(policy, grant)) return true;
  return (!createdAt || !policy.automation_since || Date.parse(createdAt) >= Date.parse(policy.automation_since)) &&
    (!policy.sourceCreatedAt || !policy.automation_since || Date.parse(policy.sourceCreatedAt) >= Date.parse(policy.automation_since)) &&
    (!policy.sourceReceivedAt || !policy.automation_since || Date.parse(policy.sourceReceivedAt) >= Date.parse(policy.automation_since));
}
function recentTriageCovers(policy: Policy, grant?: RecentTriageGrant | null) {
  if (!grant || grant.accountId !== policy.id || grant.revision !== policy.automation_revision || !policy.sourceReceivedAt) return false;
  const received = Date.parse(policy.sourceReceivedAt);
  return received >= Date.parse(grant.from) && received < Date.parse(grant.through);
}
export async function loadRecentTriageGrant(userId: string, messageId: string, db: Db): Promise<RecentTriageGrant | null> {
  if (!db.rpc) return null;
  const { data, error } = await db.rpc("om_recent_triage_grant", { p_user: userId, p_message: messageId });
  if (error) throw new Error(error.message);
  const grant = data as RecentTriageGrant | null;
  return grant && typeof grant.requestId === "string" ? { ...grant, revision: Number(grant.revision) } : null;
}
export async function canAutomateEmail(userId: string, messageId: string, db: Db = createSupabaseAdmin(), createdAt?: string, learning = false) {
  try { return policyAllowsAutomation(await emailAccountPolicy(userId, messageId, db), createdAt, learning); }
  catch (error) { if (error instanceof EmailAutomationStopped) return false; throw error; }
}
export async function assertEmailAutomationCurrent() {
  const active = scope.getStore();
  if (!active) return;
  const current = await emailAccountPolicy(active.userId, active.messageId, active.db);
  if (!policyAllowsAutomation(current, undefined, false, active.grant) || current?.id !== active.accountId || current?.automation_revision !== active.revision) throw new EmailAutomationStopped();
}
/**
 * Only background entrypoints establish this scope. Explicit user requests do not.
 * `recentTriage` lets a job admitted by an owner's recent-mail request past the epoch.
 */
export async function withEmailAutomation<T>(userId: string, messageId: string, createdAt: string | undefined, db: Db, run: () => Promise<T>, options: { recentTriage?: boolean } = {}): Promise<T | undefined> {
  try {
    const policy = await emailAccountPolicy(userId, messageId, db);
    const grant = options.recentTriage && policy ? await loadRecentTriageGrant(userId, messageId, db) : null;
    if (!policyAllowsAutomation(policy, createdAt, false, grant)) return undefined;
    return await scope.run({ userId, messageId, db, accountId: policy?.id, revision: policy?.automation_revision, grant }, run);
  } catch (error) { if (error instanceof EmailAutomationStopped) return undefined; throw error; }
}
