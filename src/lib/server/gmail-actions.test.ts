import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyGmailLabelMutation,
  applyGmailPermanentDelete,
  isGmailActionSyncEnabled,
  GmailActionPermissionError,
  GmailActionReauthRequiredError,
  GmailActionType
} from "./gmail-actions";

const state = vi.hoisted(() => ({
  connector: null as null | Record<string, unknown>,
  auditRows: [] as Array<Record<string, unknown>>,
  fetchCalls: [] as Array<{ url: string; method: string; body?: unknown }>
}));

function buildChain(table: string) {
  const chain: any = {
    select: () => chain,
    update: (patch: Record<string, unknown>) => {
      return {
        eq: () => ({
          eq: () => Promise.resolve({ error: null })
        })
      };
    },
    insert: (rows: Array<Record<string, unknown>>) => {
      state.auditRows.push(...rows);
      return Promise.resolve({ error: null });
    },
    eq: () => chain,
    maybeSingle: async () => {
      if (table === "email_connectors") return { data: state.connector, error: null };
      return { data: null, error: null };
    }
  };
  return chain;
}

vi.mock("@/lib/server/secret-crypto", () => ({
  decryptSecret: () => "decrypted-access-token",
  encryptSecret: () => "v1:iv:tag:encrypted"
}));

vi.mock("@/lib/server/gmail-oauth", () => ({
  GmailOAuthReauthRequiredError: class GmailOAuthReauthRequiredError extends Error {
    constructor() {
      super("Reauth required");
    }
  },
  refreshGmailAccessToken: vi.fn(async () => ({ accessToken: "fresh", expiresInSeconds: 3600 }))
}));

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: (table: string) => buildChain(table)
  })
}));

beforeEach(() => {
  state.connector = {
    user_id: "u1",
    auth_method: "oauth",
    status: "configured",
    gmail_sync_actions_back: true,
    oauth_scopes: "openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.modify",
    encrypted_oauth_refresh_token: "v1:iv:tag:encrypted",
    encrypted_oauth_access_token: "v1:iv:tag:encrypted-access",
    oauth_access_token_expires_at: new Date(Date.now() + 600_000).toISOString()
  };
  state.auditRows.length = 0;
  state.fetchCalls.length = 0;
  vi.unstubAllGlobals();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      state.fetchCalls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });

      // Label fetch (used for audit trail) - check first since it shares the /messages/ prefix.
      if (url.includes("/messages/") && url.includes("fields=labelIds")) {
        return new Response(JSON.stringify({ labelIds: ["INBOX", "UNREAD"] }), { status: 200 });
      }
      if (url.includes("/messages/batchModify")) {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/messages/batchDelete")) {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/messages/") && method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/messages/") && url.includes("/modify")) {
        return new Response(JSON.stringify({ id: "msg-1", labelIds: ["INBOX"] }), { status: 200 });
      }
      throw new Error(`Unmocked fetch: ${method} ${url}`);
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("gmail-actions", () => {
  it("reports whether the per-connector Gmail action preference is enabled", async () => {
    await expect(isGmailActionSyncEnabled("u1")).resolves.toBe(true);

    state.connector = { ...state.connector, gmail_sync_actions_back: false };
    await expect(isGmailActionSyncEnabled("u1")).resolves.toBe(false);
  });

  it("applies label mutations to a single target", async () => {
    const result = await applyGmailLabelMutation("u1", "star", [
      { emailMessageId: "em-1", gmailMessageId: "g1" }
    ]);

    expect(result.successful).toEqual(["g1"]);
    expect(result.failed).toEqual([]);
    expect(state.auditRows).toHaveLength(1);
    expect(state.auditRows[0]).toMatchObject({
      user_id: "u1",
      email_message_id: "em-1",
      gmail_message_id: "g1",
      action_type: "star",
      labels_before: ["INBOX", "UNREAD"],
      labels_after: ["INBOX", "UNREAD", "STARRED"],
      status: "success"
    });
    const modifyCall = state.fetchCalls.find((call) => call.url.includes("/messages/g1/modify"));
    expect(modifyCall?.body).toEqual({
      addLabelIds: ["STARRED"],
      removeLabelIds: []
    });
  });

  it("applies label mutations via batchModify for 5+ targets", async () => {
    const targets = Array.from({ length: 6 }, (_, index) => ({
      emailMessageId: `em-${index}`,
      gmailMessageId: `g${index}`
    }));
    const result = await applyGmailLabelMutation("u1", "trash", targets);

    expect(result.successful).toHaveLength(6);
    expect(state.fetchCalls.filter((call) => call.url.includes("/batchModify"))).toHaveLength(1);
    const batchCall = state.fetchCalls.find((call) => call.url.includes("/batchModify"));
    expect(batchCall?.body).toEqual({
      ids: ["g0", "g1", "g2", "g3", "g4", "g5"],
      addLabelIds: ["TRASH"],
      removeLabelIds: []
    });
    expect(state.auditRows).toHaveLength(6);
  });

  it("permanently deletes via batchDelete for 5+ targets", async () => {
    const targets = Array.from({ length: 7 }, (_, index) => ({
      emailMessageId: `em-${index}`,
      gmailMessageId: `g${index}`
    }));
    const result = await applyGmailPermanentDelete("u1", targets);

    expect(result.successful).toHaveLength(7);
    expect(state.fetchCalls.filter((call) => call.url.includes("/batchDelete"))).toHaveLength(1);
    expect(state.auditRows.filter((row) => row.action_type === "permanent_delete")).toHaveLength(7);
  });

  it("permanently deletes a single target via users.messages.delete", async () => {
    const result = await applyGmailPermanentDelete("u1", [
      { emailMessageId: "em-1", gmailMessageId: "g1" }
    ]);

    expect(result.successful).toEqual(["g1"]);
    expect(state.fetchCalls.some((call) => call.method === "DELETE" && call.url.includes("/messages/g1"))).toBe(true);
  });

  it("rejects when the connector is not authorized for actions", async () => {
    state.connector = { ...state.connector, gmail_sync_actions_back: false };

    await expect(
      applyGmailLabelMutation("u1", "star", [{ emailMessageId: null, gmailMessageId: "g1" }])
    ).rejects.toThrow(GmailActionPermissionError);
  });

  it("rejects when the connector is missing gmail.modify scope", async () => {
    state.connector = { ...state.connector, oauth_scopes: "openid email https://www.googleapis.com/auth/gmail.send" };

    await expect(
      applyGmailLabelMutation("u1", "star", [{ emailMessageId: null, gmailMessageId: "g1" }])
    ).rejects.toThrow(GmailActionReauthRequiredError);
  });
});
