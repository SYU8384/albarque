import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enqueueSentEmailLearning } from "./email-learning";
import { accountSendReceipt } from "@/lib/email-accounts";

function fixture(provider: string) {
  const accountId = `account-${provider}`;
  const account = { enabled: true, ai_enabled: true, learning_source_enabled: true, status: "connected" };
  const seen = new Set<string>();
  const observations: Record<string, unknown>[] = [];
  const db = { from(table: string) {
    let values: Record<string, unknown> | undefined;
    const query = {
      select: () => query, eq: () => query,
      insert: (value: Record<string, unknown>) => { values = value; return query; },
      maybeSingle: async () => {
        if (table === "email_learning_settings") return { data: { enabled: true, policy_accepted_at: "2026-10-01" }, error: null };
        if (table === "email_accounts") return { data: account, error: null };
        if (table === "email_messages") return { data: { account_id: accountId, direction: "outgoing", gmail_message_id: provider === "gmail" ? "native-1" : null, message_id: "<sent@example.invalid>", received_at: "2026-10-19" }, error: null };
        if (table === "email_drafts") return { data: { account_id: accountId, state: "sent", provider, sent_message_id: accountSendReceipt(accountId, "native-1"), updated_at: "2026-10-19" }, error: null };
        if (values) {
          const key = String(values.source_fingerprint);
          if (seen.has(key)) return { data: null, error: { message: "duplicate key" } };
          seen.add(key); observations.push(values);
        }
        return { data: { id: "observation-1" }, error: null };
      },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 0 }).then(resolve),
    };
    return query;
  } };
  return { db, account, accountId, observations };
}
describe("sent learning account provenance", () => {
  beforeEach(() => vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true"));
  afterEach(() => vi.unstubAllEnvs());
  it.each(["gmail", "outlook", "yahoo", "yahoo_japan", "qq", "163", "126", "imap"])("deduplicates confirmed %s sends and later provider imports", async provider => {
    const { db, accountId, observations } = fixture(provider);
    expect(await enqueueSentEmailLearning({ userId: "owner", sourceKind: "albarque_sent", draftId: "draft-1", db: db as never })).toMatchObject({ enqueued: true });
    expect(await enqueueSentEmailLearning({ userId: "owner", sourceKind: "provider_sent", emailMessageId: "message-1", sourceFingerprint: `account-sent:${accountId}:${accountSendReceipt(accountId, "native-1")}`, db: db as never })).toMatchObject({ enqueued: false, duplicate: true });
    expect(observations).toHaveLength(1);
    expect(observations[0].account_id).toBe(accountId);
  });
  it.each(["enabled", "ai_enabled", "learning_source_enabled"] as const)("does not create learning work when %s is off", async field => {
    const { db, account, observations } = fixture("outlook"); account[field] = false;
    expect(await enqueueSentEmailLearning({ userId: "owner", sourceKind: "provider_sent", emailMessageId: "message-1", db: db as never })).toMatchObject({ enqueued: false, disabled: true });
    expect(observations).toHaveLength(0);
  });
});
