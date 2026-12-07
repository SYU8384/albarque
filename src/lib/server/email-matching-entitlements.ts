import { isLocalMode } from "@/lib/local-user";
import { createSupabaseAdmin } from "./supabase-admin";
import type { EmailMatchingEntitlement } from "./email-policy-engine";

type EntitlementSource = "free" | "temporary_trial" | "grandfathered_alpha" | "billing";

export type ServerEmailMatchingEntitlement = EmailMatchingEntitlement & {
  source: EntitlementSource;
  accessStartedAt?: string;
};

export type WorkspaceEntitlementRow = {
  ai_access_started_at?: unknown;
  email_matching_status?: unknown;
  email_smart_matching_enabled?: unknown;
  email_ai_first_allowance?: unknown;
  email_ai_first_used?: unknown;
  email_allowance_reset_at?: unknown;
  email_trial_ends_at?: unknown;
  email_upgrade_url?: unknown;
  email_entitlement_source?: unknown;
};

type SupabaseLike = ReturnType<typeof createSupabaseAdmin>;

export function temporaryGrandfatheredEntitlement(): ServerEmailMatchingEntitlement {
  return {
    status: "active",
    smartMatchingEnabled: true,
    aiFirstAllowance: null,
    aiFirstUsed: 0,
    allowanceResetAt: null,
    trialEndsAt: null,
    source: "grandfathered_alpha"
  };
}

export function temporaryTrialEntitlement(now = new Date()): ServerEmailMatchingEntitlement {
  const trialEndsAt = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).toISOString();
  return {
    status: "trial",
    smartMatchingEnabled: true,
    aiFirstAllowance: 100,
    aiFirstUsed: 0,
    allowanceResetAt: trialEndsAt,
    trialEndsAt,
    source: "temporary_trial"
  };
}

export function entitlementFromWorkspaceSettings(
  row: WorkspaceEntitlementRow,
  now = new Date()
): ServerEmailMatchingEntitlement {
  const storedStatus = isStatus(row.email_matching_status) ? row.email_matching_status : "expired";
  const trialEndsAt = typeof row.email_trial_ends_at === "string" ? row.email_trial_ends_at : null;
  const trialExpired = storedStatus === "trial" && trialEndsAt !== null && new Date(trialEndsAt).getTime() <= now.getTime();
  const status = trialExpired ? "expired" : storedStatus;
  const allowance = typeof row.email_ai_first_allowance === "number" && Number.isInteger(row.email_ai_first_allowance)
    ? Math.max(0, row.email_ai_first_allowance)
    : null;
  const used = typeof row.email_ai_first_used === "number" && Number.isInteger(row.email_ai_first_used)
    ? Math.max(0, row.email_ai_first_used)
    : 0;
  const upgradeUrl = validUpgradeUrl(row.email_upgrade_url);
  return {
    status,
    smartMatchingEnabled: trialExpired ? false : typeof row.email_smart_matching_enabled === "boolean"
      ? row.email_smart_matching_enabled
      : status === "trial" || status === "active",
    aiFirstAllowance: allowance,
    aiFirstUsed: used,
    allowanceResetAt: typeof row.email_allowance_reset_at === "string" ? row.email_allowance_reset_at : null,
    trialEndsAt,
    ...(upgradeUrl ? { upgradeUrl } : {}),
    accessStartedAt: typeof row.ai_access_started_at === "string" ? row.ai_access_started_at : undefined,
    source: isSource(row.email_entitlement_source) ? row.email_entitlement_source : "free"
  };
}

export async function getEmailMatchingEntitlement(
  userId: string,
  db: Pick<SupabaseLike, "from"> = createSupabaseAdmin(),
  now = new Date()
): Promise<ServerEmailMatchingEntitlement> {
  // Albarque has no paid plan: on the desktop, AI is open to anyone who adds
  // their own provider key, and they pay the provider directly.
  if (isLocalMode()) return temporaryGrandfatheredEntitlement();
  const table = db.from("workspace_settings") as unknown as { select?: (columns: string) => {
    eq: (column: string, value: string) => { maybeSingle: () => Promise<{ data: unknown; error: { message: string } | null }> }
  } };
  if (typeof table.select !== "function") return freeEntitlement();
  const { data, error } = await table.select("ai_access_started_at,email_matching_status,email_smart_matching_enabled,email_ai_first_allowance,email_ai_first_used,email_allowance_reset_at,email_trial_ends_at,email_upgrade_url,email_entitlement_source")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {

    throw new Error(error.message);
  }
  return data ? entitlementFromWorkspaceSettings(data as WorkspaceEntitlementRow, now) : freeEntitlement();
}

// Free access is derived without changing stored trial provenance or schema.
// Existing explicit grandfathered_alpha and billing grants remain intact.
function freeEntitlement(): ServerEmailMatchingEntitlement {
  return { status: "expired", smartMatchingEnabled: false, aiFirstAllowance: 0, aiFirstUsed: 0, allowanceResetAt: null, trialEndsAt: null, source: "free" };
}

export async function reserveAiFirstAllowance(
  userId: string,
  messageId: string,
  cacheKey: string,
  db: Pick<SupabaseLike, "rpc"> = createSupabaseAdmin()
): Promise<{ reserved: boolean; remaining: number | null; reservationId?: string }> {
  const { data, error } = await db.rpc("reserve_email_ai_first_allowance", {
    p_user_id: userId,
    p_message_id: messageId,
    p_cache_key: cacheKey,
    p_units: 1
  });
  if (error) throw new Error(error.message);
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") throw new Error("AI-first allowance reservation returned no result.");
  const record = row as Record<string, unknown>;
  const reservationId = typeof record.reservation_id === "string" ? record.reservation_id : undefined;
  return {
    reserved: record.reserved === true,
    remaining: typeof record.remaining === "number" ? record.remaining : null,
    ...(reservationId ? { reservationId } : {})
  };
}

export async function settleAiFirstAllowance(
  reservationId: string,
  outcome: "settled" | "refunded",
  runtimeRequestId?: string,
  db: Pick<SupabaseLike, "rpc"> = createSupabaseAdmin()
) {
  const { error } = await db.rpc("settle_email_ai_first_allowance", {
    p_reservation_id: reservationId,
    p_outcome: outcome,
    p_runtime_request_id: runtimeRequestId ?? null
  });
  if (error) throw new Error(error.message);
}

function isStatus(value: unknown): value is EmailMatchingEntitlement["status"] {
  return value === "trial" || value === "active" || value === "past_due" || value === "expired";
}

function isSource(value: unknown): value is EntitlementSource {
  return value === "free" || value === "temporary_trial" || value === "grandfathered_alpha" || value === "billing";
}

function validUpgradeUrl(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}
