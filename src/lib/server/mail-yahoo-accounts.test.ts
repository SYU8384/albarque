import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ existing: null as null | { id: string; generation: number; lease_until: string | null; provider_subject: string | null }, rows: [] as Array<Record<string, unknown>> }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: () => {
  let write: Record<string, unknown> | null = null;
  const builder = {
    select: () => write ? Promise.resolve({ data: [{ id: write.id }], error: null }) : builder,
    eq: () => builder, or: () => builder,
    maybeSingle: async () => ({ data: state.existing, error: null }),
    insert: (row: Record<string, unknown>) => { write = row; state.rows.push(row); return builder; },
    update: (row: Record<string, unknown>) => { write = row; state.rows.push(row); return builder; },
  }; return builder;
} }) }));
import { saveMailAccount } from "./mail-accounts";
import { decryptSecret } from "./secret-crypto";
import { MAIL_PRESETS } from "../email-accounts";
describe("IMAP/SMTP persisted account credentials", () => {
  beforeEach(() => {
    state.existing = null; state.rows = [];
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true"); vi.stubEnv("ALBARQUE_ADDITIONAL_EMAIL_PROVIDERS", "true");
    vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef");
  });
  afterEach(() => vi.unstubAllEnvs());
  it.each(["yahoo", "yahoo_japan", "126"] as const)("stores %s secrets encrypted and reconnects the same account", async provider => {
    const credentials = { ...MAIL_PRESETS[provider], username: "owner@example.com", password: "private-fixture-password" };
    const id = await saveMailAccount("owner", provider, "Owner@example.com", credentials);
    expect(state.rows[0]).toMatchObject({ id, user_id: "owner", provider, email: "owner@example.com", transport: "imap_smtp", generation: 1 });
    expect(state.rows[0]).toMatchObject({ enabled: true, ai_enabled: false, learning_source_enabled: false });
    expect(state.rows[0].encrypted_credentials).not.toContain("private-fixture-password");
    expect(JSON.parse(decryptSecret(String(state.rows[0].encrypted_credentials)))).toEqual(credentials);
    state.existing = { id, generation: 1, lease_until: null, provider_subject: null };
    expect(await saveMailAccount("owner", provider, "owner@example.com", { ...credentials, password: "replacement" }, id)).toBe(id);
    expect(state.rows[1].generation).toBe(2);
    for (const key of ["enabled", "ai_enabled", "learning_source_enabled", "drafting_overrides"]) expect(state.rows[1]).not.toHaveProperty(key);
    await expect(saveMailAccount("owner", provider, "owner@example.com", credentials, "different-id")).rejects.toThrow("same mailbox");
    expect(state.rows).toHaveLength(2);
  });
});
