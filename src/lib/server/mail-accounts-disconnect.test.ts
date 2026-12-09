// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  revoke: vi.fn(),
  decrypt: vi.fn(),
  accountRow: null as Record<string, unknown> | null,
  deletedTables: [] as string[],
  deleteFilters: [] as Array<[string, string, unknown]>,
}));

vi.mock("./gmail-oauth", () => ({ revokeGmailOAuthToken: state.revoke }));
vi.mock("./secret-crypto", () => ({
  decryptSecret: state.decrypt,
  encryptSecret: vi.fn(),
}));
vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: (table: string) => {
      const filters: Array<[string, unknown]> = [];
      const query: any = {
        select: () => query,
        update: () => query,
        delete: () => {
          state.deletedTables.push(table);
          return query;
        },
        eq: (k: string, v: unknown) => {
          filters.push([k, v]);
          state.deleteFilters.push([table, k, v]);
          return query;
        },
        or: () => query,
        maybeSingle: async () => ({ data: state.accountRow, error: null }),
        then: (resolve: (val: unknown) => unknown) => {
          if (table === "email_accounts") {
            return Promise.resolve(resolve({ data: [{ id: "11111111-1111-4111-8111-111111111111" }], error: null }));
          }
          return Promise.resolve(resolve({ error: null }));
        },
      };
      return query;
    },
  }),
}));

import { disconnectMailAccount } from "./mail-accounts";

const ACCOUNT_ID = "11111111-1111-4111-8111-111111111111";

describe("disconnectMailAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.deletedTables.length = 0;
    state.deleteFilters.length = 0;
    state.decrypt.mockReturnValue(JSON.stringify({ refreshToken: "oauth-refresh-secret" }));
    state.accountRow = {
      id: ACCOUNT_ID,
      user_id: "owner",
      provider: "gmail",
      transport: "gmail_api",
      email: "work@hollin.jp",
      status: "connected",
      encrypted_credentials: "enc-blob",
      generation: 2,
      lease_until: null,
      legacy_connector_id: null,
    };
  });

  it("revokes stored Gmail OAuth tokens when disconnecting an email_accounts row", async () => {
    await disconnectMailAccount("owner", ACCOUNT_ID);
    expect(state.decrypt).toHaveBeenCalledWith("enc-blob");
    expect(state.revoke).toHaveBeenCalledWith("oauth-refresh-secret");
    expect(state.deletedTables).toEqual([]);
  });

  it("reports unconfirmed Google revocation while completing local disconnect", async () => {
    state.revoke.mockRejectedValueOnce(new Error("offline"));
    await expect(disconnectMailAccount("owner", ACCOUNT_ID)).resolves.toMatchObject({ googleRevocationUnconfirmed: true });
  });

  it("purges account-scoped mail tables in FK-safe order when purgeData is true", async () => {
    await disconnectMailAccount("owner", ACCOUNT_ID, { purgeData: true });
    expect(state.revoke).toHaveBeenCalledWith("oauth-refresh-secret");
    expect(state.deletedTables).toEqual([
      "email_provider_messages",
      "email_account_folders",
      "email_send_attempts",
      "email_messages",
      "email_drafts",
    ]);
    for (const table of state.deletedTables) {
      expect(state.deleteFilters).toContainEqual([table, "user_id", "owner"]);
      expect(state.deleteFilters).toContainEqual([table, "account_id", ACCOUNT_ID]);
    }
  });

  it("deletes Outlook tokens without revoking every Microsoft sign-in session", async () => {
    state.accountRow = { ...state.accountRow!, provider: "outlook", transport: "graph" };
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await disconnectMailAccount("owner", ACCOUNT_ID);
    expect(state.revoke).not.toHaveBeenCalled();
    expect(state.decrypt).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
