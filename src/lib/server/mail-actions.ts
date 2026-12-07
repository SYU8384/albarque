import { createSupabaseAdmin } from "./supabase-admin";
import {
  claimMailAccount,
  loadMailAccount,
  releaseMailAccount,
  MailAccountError,
  requireMailAccounts,
} from "./mail-accounts";
import { createMailAdapter, type MailAction } from "./mail-adapters";
import { setTimeout as delay } from "node:timers/promises";

async function claimForMessageAction(userId: string, accountId: string, action: MailAction) {
  const retryDelays = action === "read" || action === "unread" ? [200, 400, 800, 1600, 1600] : [];
  for (const retryDelay of retryDelays) {
    try {
      return await claimMailAccount(userId, accountId);
    } catch (error) {
      if (!(error instanceof MailAccountError) || error.code !== "MAIL_ACCOUNT_LEASE_UNAVAILABLE") throw error;
      await delay(retryDelay);
    }
  }
  return claimMailAccount(userId, accountId);
}

const GRAPH_ONLY_ACTIONS = new Set<MailAction>(["flag", "unflag", "spam", "not_spam", "restore"]);

type ReadAction = Extract<MailAction, "read" | "unread">;
type ReadMessage = { id: string; account_id?: string | null };

export async function mirrorBulkAccountReadState(userId: string, messages: ReadMessage[], action: ReadAction) {
  const successful = new Set<string>();
  const byAccount = new Map<string, string[]>();
  for (const message of messages) {
    if (!message.account_id) {
      successful.add(message.id);
      continue;
    }
    const ids = byAccount.get(message.account_id) ?? [];
    ids.push(message.id);
    byAccount.set(message.account_id, ids);
  }

  for (const [accountId, ids] of byAccount) {
    try {
      const account = await loadMailAccount(userId, accountId);
      if (account.enabled === false || !account.sync_actions || account.transport === "legacy_smtp") {
        for (const id of ids) successful.add(id);
      } else if ((account.transport === "gmail_api" || account.transport === "graph") && ids.length > 1) {
        requireMailAccounts(account.provider);
        for (const id of await mirrorBatchReadState(userId, accountId, ids, action)) successful.add(id);
      } else {
        for (const id of ids) {
          try {
            await mirrorAccountMessageAction(userId, id, action);
            successful.add(id);
          } catch {
            // The caller reports unsuccessful IDs and leaves their local state intact.
          }
        }
      }
    } catch {
      // Other accounts in the selection can still be updated.
    }
  }

  return successful;
}

async function mirrorBatchReadState(userId: string, accountId: string, ids: string[], action: ReadAction) {
  const db = createSupabaseAdmin();
  const mappings = new Map<string, { provider_id: string; removed: boolean }>();
  const pageSize = 500;
  // Prefer active folder memberships, as the single-message action does.
  for (let offset = 0; mappings.size < ids.length; offset += pageSize) {
    const { data, error } = await db
      .from("email_provider_messages")
      .select("message_id,provider_id,removed")
      .eq("user_id", userId)
      .eq("account_id", accountId)
      .in("message_id", ids)
      .order("removed", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    for (const mapping of data ?? []) {
      if (!mappings.has(mapping.message_id)) mappings.set(mapping.message_id, mapping);
    }
    if (!data || data.length < pageSize) break;
  }

  const retainedIds: string[] = [];
  const providerIds = new Set<string>();
  for (const [id, mapping] of mappings) {
    if (mapping.removed) retainedIds.push(id);
    else providerIds.add(mapping.provider_id);
  }
  if (providerIds.size === 0) return retainedIds;

  try {
    const leased = await claimForMessageAction(userId, accountId, action);
    let adapter: Awaited<ReturnType<typeof createMailAdapter>> | undefined;
    try {
      if (!leased.account.sync_actions) return ids;
      adapter = await createMailAdapter(leased.account);
      if (!adapter.batchReadState) throw new Error("Mailbox adapter does not support batch read updates.");
      await adapter.batchReadState([...providerIds], action);
      return [...mappings.keys()];
    } finally {
      try {
        await adapter?.close();
      } finally {
        await releaseMailAccount(leased.account, leased.leaseId);
      }
    }
  } catch {
    return retainedIds;
  }
}

export async function mirrorAccountMessageAction(
  userId: string,
  messageId: string,
  action: MailAction,
  options?: { expectedOpenedAt: string },
) {
  if (process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL !== "true")
    return { localOnly: true };
  const db = createSupabaseAdmin();
  const { data: message, error } = await db
    .from("email_messages")
    .select("account_id")
    .eq("user_id", userId)
    .eq("id", messageId)
    .maybeSingle();
  if (error || !message) throw new MailAccountError("Message not found.", 404);
  if (!message.account_id) return { localOnly: true };
  const account = await loadMailAccount(userId, message.account_id);
  if (account.enabled === false || !account.sync_actions || account.transport === "legacy_smtp")
    return { localOnly: true };
  // Flags, spam and restore are mirrored for Outlook only; Gmail and IMAP keep them local here.
  if (GRAPH_ONLY_ACTIONS.has(action) && account.transport !== "graph") return { localOnly: true };
  requireMailAccounts(account.provider);
  const { data: mapping, error: mapError } = await db
    .from("email_provider_messages")
    .select("provider_id,removed,email_account_folders!inner(provider_id,name,role)")
    .eq("user_id", userId)
    .eq("account_id", account.id)
    .eq("message_id", messageId)
    .order("removed", { ascending: true })
    .limit(1)
    .maybeSingle();
  // A flag is Albarque's own marker first; with no mailbox copy to mirror, it stays local.
  if (!mapError && !mapping && (action === "flag" || action === "unflag")) return { localOnly: true };
  if (mapError || !mapping)
    throw new MailAccountError(
      "Synchronize this account before applying mailbox actions.",
      409,
    );
  // A provider tombstone retains the saved copy, but there is no remote
  // message left to update. Its read state still belongs to Albarque.
  if (mapping.removed) {
    if (action === "read" || action === "unread" || action === "flag" || action === "unflag") return { localOnly: true };
    // Graph immutable IDs survive a move, so mail that left the Inbox (often for
    // Junk or Deleted Items, which are not synchronized) can still be moved back.
    if (!(account.transport === "graph" && (action === "restore" || action === "not_spam")))
      throw new MailAccountError(
        "Synchronize this account before applying mailbox actions.",
        409,
      );
  }
  const leased = await claimForMessageAction(userId, account.id, action);
  let adapter: Awaited<ReturnType<typeof createMailAdapter>> | undefined;
  try {
    // A delayed automatic read may have been superseded by a newer action.
    if (options) {
      const { data: current, error: readError } = await db.from("email_messages")
        .select("id")
        .eq("user_id", userId)
        .eq("id", messageId)
        .eq("opened_at", options.expectedOpenedAt)
        .maybeSingle();
      if (readError) throw new Error(readError.message);
      if (!current) return { localOnly: true };
    }
    adapter = await createMailAdapter(leased.account);
    const folder = mapping.email_account_folders as unknown as {
      provider_id: string;
      name: string;
      role: string;
    };
    try {
      await adapter.action(
        { id: folder.provider_id, name: folder.name, role: folder.role },
        mapping.provider_id,
        action,
      );
    } catch (error) {
      // The message is gone from the mailbox; returning it to the Inbox can only happen here.
      if (mapping.removed && error instanceof MailAccountError && error.status === 404) return { localOnly: true };
      throw error;
    }
    return { localOnly: false };
  } finally {
    try {
      await adapter?.close();
    } finally {
      await releaseMailAccount(leased.account, leased.leaseId);
    }
  }
}
