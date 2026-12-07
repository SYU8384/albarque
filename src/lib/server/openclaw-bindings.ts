import { createHash, randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdmin } from "./supabase-admin";

type SupabaseLike = Pick<SupabaseClient, "from">;

export type OpenClawUserBinding = {
  userId: string;
  agentId: string;
  workspaceSlug: string;
  lastProvisionedAt?: string | null;
  lastSyncedAt?: string | null;
  lastVerifiedAt?: string | null;
  verificationStatus: OpenClawVerificationStatus;
  verificationError?: string | null;
};

type OpenClawVerificationStatus = "pending" | "ok" | "warning" | "error";

export type OpenClawProvisioningResult = {
  userId: string;
  status: OpenClawVerificationStatus;
  provisionedAt?: string;
  syncedAt?: string;
  verifiedAt?: string;
  error?: string | null;
};

type OpenClawUserBindingRow = {
  user_id: string;
  agent_id: string;
  workspace_slug: string;
  last_provisioned_at?: string | null;
  last_synced_at?: string | null;
  last_verified_at?: string | null;
  verification_status?: OpenClawVerificationStatus | null;
  verification_error?: string | null;
};

export async function ensureOpenClawUserBinding(
  userId: string,
  db: SupabaseLike = createSupabaseAdmin()
): Promise<OpenClawUserBinding> {
  const existing = await checkedMaybe<OpenClawUserBindingRow>(
    db.from("openclaw_user_bindings").select("*").eq("user_id", userId).maybeSingle()
  );

  if (existing) {
    return bindingFromRow(existing);
  }

  const workspaceSlug = `u-${createHash("sha256").update(userId).digest("hex").slice(0, 16)}`;
  const row = await checkedSingle<OpenClawUserBindingRow>(
    db
      .from("openclaw_user_bindings")
      .insert({
        user_id: userId,
        agent_id: `albarque-${workspaceSlug}`,
        workspace_slug: workspaceSlug
      })
      .select("*")
      .single()
  );

  return bindingFromRow(row);
}

export async function rotateOpenClawUserBinding(
  userId: string,
  db: SupabaseLike = createSupabaseAdmin()
): Promise<OpenClawUserBinding> {
  const workspaceSlug = `u-${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const row = await checkedSingle<OpenClawUserBindingRow>(
    db
      .from("openclaw_user_bindings")
      .upsert(
        {
          user_id: userId,
          agent_id: `albarque-${workspaceSlug}`,
          workspace_slug: workspaceSlug
        },
        { onConflict: "user_id" }
      )
      .select("*")
      .single()
  );

  return bindingFromRow(row);
}

export async function updateOpenClawProvisioningResult(
  result: OpenClawProvisioningResult,
  db: SupabaseLike = createSupabaseAdmin()
): Promise<OpenClawUserBinding> {
  const now = new Date().toISOString();
  const row = await checkedSingle<OpenClawUserBindingRow>(
    db
      .from("openclaw_user_bindings")
      .update({
        last_provisioned_at: result.provisionedAt ?? now,
        last_synced_at: result.syncedAt ?? now,
        last_verified_at: result.verifiedAt ?? now,
        verification_status: result.status,
        verification_error: result.error ?? null,
        updated_at: now
      })
      .eq("user_id", result.userId)
      .select("*")
      .single()
  );

  return bindingFromRow(row);
}

function bindingFromRow(row: OpenClawUserBindingRow): OpenClawUserBinding {
  return {
    userId: row.user_id,
    agentId: row.agent_id,
    workspaceSlug: row.workspace_slug,
    lastProvisionedAt: row.last_provisioned_at,
    lastSyncedAt: row.last_synced_at,
    lastVerifiedAt: row.last_verified_at,
    verificationStatus: row.verification_status ?? "pending",
    verificationError: row.verification_error
  };
}

async function checkedMaybe<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data;
}

async function checkedSingle<T>(query: PromiseLike<{ data: T | null; error: { message: string } | null }>) {
  const data = await checkedMaybe<T>(query);
  if (!data) throw new Error("Expected one OpenClaw binding row.");
  return data;
}
