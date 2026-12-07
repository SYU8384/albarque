import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  connector: null as null | Record<string, unknown>,
  requireLegacyGmailConnector: false,
  routeKey: "rte_test",
  routeCalls: [] as Array<{
    resendEmailId: string;
    from: string;
    subject: string;
    text: string;
    attachments: unknown[];
    messageId: string;
    originalRecipientHints?: string[];
    providerRead?: boolean;
    attachmentBytesById?: Map<string, Buffer>;
  }>,
  attachmentCalls: [] as Array<{ id: string; bytes: Buffer | undefined }>,
  connectorUpdates: [] as Array<Record<string, unknown>>,
  claimGmailSync: true,
  freshClaim: null as "claimed" | "busy" | "disabled" | null,
  rpcCalls: [] as string[],
  fetchResponses: [] as Array<{
    matcher: (url: string) => boolean;
    status: number;
    payload: unknown;
  }>,
  refreshGmailAccessToken: vi.fn(async () => ({ accessToken: "refreshed-access-token", expiresInSeconds: 3600 }))
}));

function buildChain(table: string) {
  let pendingUpdate: Record<string, unknown> | null = null;
  const then: any = (resolve: (value: any) => void) => resolve({ data: null, error: null });
  const chain: any = {
    select: () => chain,
    insert: () => Promise.resolve({ data: null, error: null }),
    update: (patch: Record<string, unknown>) => {
      pendingUpdate = patch;
      state.connectorUpdates.push(patch);
      return chain;
    },
    upsert: () => Promise.resolve({ error: null }),
    eq: () => chain,
    neq: () => chain,
    lte: () => chain,
    in: () => chain,
    limit: () => chain,
    or: () => chain,
    order: () => chain,
    maybeSingle: async () => {
      if (table === "email_connectors") return { data: state.connector, error: null };
      if (table === "email_routes") return { data: { route_key: state.routeKey }, error: null };
      return { data: null, error: null };
    },
    single: async () => ({ data: null, error: null }),
    then: (resolve: (value: any) => void) => {
      if (table === "email_connectors" && pendingUpdate && state.connector) {
        state.connector = { ...state.connector, ...pendingUpdate };
      }
      resolve({ error: null });
    }
  };
  return chain;
}

vi.mock("@/lib/server/secret-crypto", () => ({
  decryptSecret: () => "decrypted-access-token",
  encryptSecret: () => "v1:iv:tag:encrypted"
}));

vi.mock("@/lib/server/email-inbound-routing", () => ({
  routeInboundEmail: vi.fn(async (event: any, options?: { attachmentBytesById?: Map<string, Buffer>; legacyGmailConnector?: { id: string; userId: string } }) => {
    if (state.requireLegacyGmailConnector &&
        (options?.legacyGmailConnector?.id !== "connector-gmail" || options.legacyGmailConnector.userId !== "u1")) {
      throw new Error("Select an email account before continuing.");
    }
    state.routeCalls.push({
      resendEmailId: event.resendEmailId,
      from: event.from,
      subject: event.subject,
      text: event.text,
      attachments: event.attachments,
      messageId: event.messageId,
      originalRecipientHints: event.originalRecipientHints,
      providerRead: event.providerRead,
      attachmentBytesById: options?.attachmentBytesById
    });
    return { routed: true, duplicate: false };
  })
}));

vi.mock("@/lib/server/supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: (table: string) => buildChain(table),
    rpc: (name: string) => {
      state.rpcCalls.push(name);
      if (name === "om_claim_gmail_fresh_sync") {
        if (!state.freshClaim) return Promise.resolve({ data: null, error: { code: "PGRST202" } });
        const data = { state: state.freshClaim, connector: state.connector, routeKey: state.routeKey };
        return Promise.resolve({ data, error: null });
      }
      if (name === "om_claim_gmail_sync") return Promise.resolve({ data: state.claimGmailSync, error: null });
      if (name === "om_release_gmail_sync") return Promise.resolve({ data: true, error: null });
      return Promise.resolve({ data: null, error: null });
    }
  })
}));

vi.mock("@/lib/server/email-routing", () => ({
  extractEmailAddress: (value: string) => value.match(/<([^>]+)>/)?.[1] ?? value,
  parseReferencesHeader: (value?: string) => (value ? value.split(/\s+/).filter(Boolean) : [])
}));

vi.mock("@/lib/server/email-config", () => ({
  getAttachmentTextLimit: () => 100_000
}));

vi.mock("./gmail-oauth", () => ({
  refreshGmailAccessToken: state.refreshGmailAccessToken
}));

import { GmailSyncBusyError, syncGmailInboundForUser } from "./gmail-inbound";

beforeEach(() => {
  state.requireLegacyGmailConnector = false;
  state.connector = {
    id: "connector-gmail",
    user_id: "u1",
    provider: "gmail",
    auth_method: "oauth",
    encrypted_oauth_refresh_token: "v1:iv:tag:encrypted",
    encrypted_oauth_access_token: "v1:iv:tag:encrypted-access",
    oauth_access_token_expires_at: new Date(Date.now() + 600_000).toISOString(),
    oauth_scopes: "openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.modify",
    gmail_history_id: null,
    gmail_last_sync_at: null,
    status: "configured",
    last_error: null,
    updated_at: "2026-07-25T00:00:00.000Z",
    from_email: "creator@gmail.com"
  };
  state.routeKey = "rte_test";
  state.routeCalls.length = 0;
  state.attachmentCalls.length = 0;
  state.connectorUpdates.length = 0;
  state.claimGmailSync = true;
  state.freshClaim = null;
  state.rpcCalls = [];
  state.fetchResponses.length = 0;
  state.refreshGmailAccessToken.mockClear();
  vi.unstubAllGlobals();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const match = state.fetchResponses.find((response) => response.matcher(url));
      if (!match) {
        throw new Error(`Unmocked fetch: ${url}`);
      }
      return new Response(JSON.stringify(match.payload), { status: match.status });
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function textPart(text: string): string {
  return Buffer.from(text, "utf8").toString("base64url");
}
function stubGmailFetchSequence(responses: Array<{ status: number; payload: unknown }>) {
  let index = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      const response = responses[index++];
      if (!response) throw new Error("Unmocked Gmail fetch");
      return new Response(JSON.stringify(response.payload), { status: response.status });
    })
  );
}

function simpleIncomingMessage(id: string, subject: string) {
  return {
    id,
    historyId: id,
    internalDate: "1700000000000",
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: subject === "Amazon order" ? "Amazon.co.jp <shipment-tracking@amazon.co.jp>" : "Sender <sender@example.com>" },
        { name: "To", value: "creator@gmail.com" },
        { name: "Subject", value: subject }
      ],
      body: { data: textPart(`${subject} body`) }
    }
  };
}

function pushBootstrapResponses(after: () => void) {
  state.fetchResponses.push({ matcher: (url) => url.includes("/profile"), status: 200, payload: { historyId: "200" } },
    { matcher: (url) => url.includes("/history?"), status: 200, payload: { history: [], historyId: "200" } });
  state.fetchResponses.push({
    matcher: (url) => url.includes("/messages?") && !url.includes("/history"),
    status: 200,
    payload: { messages: [{ id: "msg-1" }], nextPageToken: undefined }
  });
  state.fetchResponses.push({
    matcher: (url) => url.includes("/messages/msg-1") && !url.includes("/attachments"),
    status: 200,
    payload: (() => {
      const payload = after();
      return payload ?? {};
    })()
  });
  state.fetchResponses.push({
    matcher: (url) => url.includes("/attachments/att-1"),
    status: 200,
    payload: { data: Buffer.from("PDFBYTES").toString("base64url"), size: 1234 }
  });
}

describe("syncGmailInboundForUser", () => {
  it("routes mail using the selected Gmail connector when multiple accounts exist", async () => {
    state.requireLegacyGmailConnector = true;
    pushBootstrapResponses(() => simpleIncomingMessage("msg-1", "Hello"));

    await expect(syncGmailInboundForUser("u1")).resolves.toMatchObject({
      imported: 1,
      errors: 0
    });
  });

  it("does not run a second sync while the connector lease is held", async () => {
    state.claimGmailSync = false;
    await expect(syncGmailInboundForUser("u1")).rejects.toBeInstanceOf(GmailSyncBusyError);
  });

  it("performs a bootstrap sync on first connect and routes messages with attachments", async () => {
    pushBootstrapResponses(() => ({
      id: "msg-1",
      historyId: "201",
      internalDate: "1700000000000",
      payload: {
        mimeType: "multipart/mixed",
        headers: [
          { name: "From", value: "Alice <alice@example.com>" },
          { name: "To", value: "creator@gmail.com" },
          { name: "Subject", value: "Hello" },
          { name: "Message-ID", value: "<abc@example.com>" }
        ],
        parts: [
          { mimeType: "text/plain", body: { data: textPart("Hello world") } },
          {
            mimeType: "application/pdf",
            filename: "report.pdf",
            body: { attachmentId: "att-1", size: 1234 },
            headers: [{ name: "Content-Disposition", value: "attachment; filename=report.pdf" }]
          }
        ]
      }
    }));

    const result = await syncGmailInboundForUser("u1");

    expect(result.bootstrap).toBe(true);
    expect(result.imported).toBe(1);
    expect(state.routeCalls[0]).toMatchObject({
      resendEmailId: "gmail:msg-1",
      from: '"Alice" <alice@example.com>',
      subject: "Hello"
    });
    expect(state.routeCalls[0].attachments[0]).toMatchObject({
      id: "att-1",
      filename: "report.pdf"
    });
    expect(state.routeCalls[0].attachmentBytesById?.get("att-1")?.toString()).toBe("PDFBYTES");
    expect(state.attachmentCalls).toEqual([]);
    expect(result.historyId).toBeDefined();
  });

  it("stores an inline calendar part as an invite attachment instead of body text", async () => {
    const calendar = "BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:legacy-1@google.com\r\nDTSTART:20261210T150000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    pushBootstrapResponses(() => ({
      id: "msg-1",
      historyId: "201",
      internalDate: "1700000000000",
      payload: {
        mimeType: "multipart/mixed",
        headers: [
          { name: "From", value: "Dana <dana@example.com>" },
          { name: "To", value: "creator@gmail.com" },
          { name: "Subject", value: "Invitation: Planning" }
        ],
        parts: [{
          mimeType: "multipart/alternative",
          parts: [
            { partId: "0.0", mimeType: "text/plain", body: { data: textPart("You have been invited.") } },
            {
              partId: "0.1",
              mimeType: "text/calendar",
              headers: [{ name: "Content-Type", value: "text/calendar; charset=\"UTF-8\"; method=REQUEST" }],
              body: { data: textPart(calendar), size: calendar.length }
            }
          ]
        }]
      }
    }));

    await syncGmailInboundForUser("u1");

    expect(state.routeCalls[0].text).toBe("You have been invited.");
    expect(state.routeCalls[0].attachments).toEqual([expect.objectContaining({
      id: "inline-calendar:0.1", filename: "invite.ics", contentType: "text/calendar", calendarMethod: "REQUEST", size: calendar.length
    })]);
    expect(state.routeCalls[0].attachmentBytesById?.get("inline-calendar:0.1")?.toString()).toBe(calendar);
  });

  it.each([
    [["INBOX"], true],
    [["INBOX", "UNREAD"], false],
    [undefined, undefined],
  ] as const)("imports Gmail labels %j with providerRead=%s", async (labelIds, providerRead) => {
    pushBootstrapResponses(() => ({
      id: "msg-1",
      historyId: "201",
      internalDate: "1700000000000",
      ...(labelIds ? { labelIds: [...labelIds] } : {}),
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "From", value: "Alice <alice@example.com>" },
          { name: "To", value: "creator@gmail.com" },
          { name: "Subject", value: "Hello" }
        ],
        body: { data: textPart("Hello world") }
      }
    }));

    await syncGmailInboundForUser("u1");

    expect(state.routeCalls[0].providerRead).toBe(providerRead);
  });

  it("uses incremental history sync when a current historyId is present", async () => {
    state.connector = { ...(state.connector as Record<string, unknown>), gmail_history_id: "1000" };
    state.fetchResponses.push({
      matcher: (url) => url.includes("/history?") && new URL(url).searchParams.get("historyTypes") === "messageAdded",
      status: 200,
      payload: {
        history: [{ id: "1001", messagesAdded: [{ message: { id: "msg-3" } }] }],
        historyId: "1001"
      }
    });
    state.fetchResponses.push({
      matcher: (url) => url.includes("/messages/msg-3") && !url.includes("/attachments"),
      status: 200,
      payload: {
        id: "msg-3",
        historyId: "1001",
        payload: {
          mimeType: "text/plain",
          headers: [
            { name: "From", value: "Inc <inc@example.com>" },
            { name: "To", value: "creator@gmail.com" },
            { name: "Subject", value: "Incremental" }
          ],
          body: { data: textPart("incremental body") }
        }
      }
    });

    const result = await syncGmailInboundForUser("u1");

    expect(result.bootstrap).toBe(false);
    expect(result.imported).toBe(1);
    expect(state.routeCalls[0].subject).toBe("Incremental");
  });

  it("resumes a 30-day reconciliation past the first 50 messages before advancing the Gmail history cursor", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => ({ id: `bulk-${index + 1}` }));
    state.fetchResponses.push(
      { matcher: (url) => url.includes("/profile"), status: 200, payload: { historyId: "900" } },
      {
        matcher: (url) => url.includes("/messages?") && !url.includes("pageToken="),
        status: 200,
        payload: { messages: firstPage, nextPageToken: "page-2" }
      },
      {
        matcher: (url) => url.includes("/messages?") && url.includes("pageToken=page-2"),
        status: 200,
        payload: { messages: [{ id: "amazon-1" }], nextPageToken: undefined }
      },
      {
        matcher: (url) => url.includes("/history?"),
        status: 200,
        payload: { history: [], historyId: "900" }
      },
      {
        matcher: (url) => url.includes("/messages/bulk-") && !url.includes("/attachments"),
        status: 200,
        payload: simpleIncomingMessage("bulk", "Bulk")
      },
      {
        matcher: (url) => url.includes("/messages/amazon-1") && !url.includes("/attachments"),
        status: 200,
        payload: simpleIncomingMessage("amazon-1", "Amazon order")
      }
    );

    const first = await syncGmailInboundForUser("u1");

    expect(first.imported).toBe(50);
    expect(first.reconciliation).toMatchObject({ status: "in_progress", nextPageToken: "page-2" });
    expect(state.connector).toMatchObject({
      gmail_history_id: "900",
      gmail_reconciliation_page_token: "page-2",
      gmail_reconciliation_history_id: "900"
    });

    const second = await syncGmailInboundForUser("u1");

    expect(second.reconciliation).toMatchObject({ status: "complete" });
    expect(state.routeCalls.map((call) => call.subject)).toContain("Amazon order");
    expect(state.connector).toMatchObject({
      gmail_history_id: "900",
      gmail_reconciliation_started_at: null,
      gmail_reconciliation_page_token: null,
      gmail_reconciliation_history_id: null
    });
  });

  it("resumes a user-approved 90-day Gmail SENT backfill without widening normal reconciliation", async () => {
    state.connector = {
      ...(state.connector as Record<string, unknown>),
      gmail_history_id: "1000",
      gmail_sent_learning_backfill_started_at: "2026-09-03T00:00:00.000Z",
      gmail_sent_learning_backfill_cutoff_at: "2026-06-05T00:00:00.000Z"
    };
    state.fetchResponses.push(
      { matcher: (url) => url.includes("/history?"), status: 200, payload: { history: [], historyId: "1000" } },
      { matcher: (url) => url.includes("/messages?") && url.includes("in%3Asent") && !url.includes("pageToken="), status: 200, payload: { messages: [{ id: "sent-1" }], nextPageToken: "sent-page-2" } },
      { matcher: (url) => url.includes("/messages?") && url.includes("in%3Asent") && url.includes("pageToken=sent-page-2"), status: 200, payload: { messages: [{ id: "sent-2" }] } },
      { matcher: (url) => url.includes("/messages/sent-1") && !url.includes("/attachments"), status: 200, payload: { ...simpleIncomingMessage("sent-1", "Manual reply"), labelIds: ["SENT"] } },
      { matcher: (url) => url.includes("/messages/sent-2") && !url.includes("/attachments"), status: 200, payload: { ...simpleIncomingMessage("sent-2", "Manual follow-up"), labelIds: ["SENT"] } }
    );

    const first = await syncGmailInboundForUser("u1", { sentLearningBackfill: true });
    expect(first.imported).toBe(1);
    expect(state.connector).toMatchObject({ gmail_sent_learning_backfill_page_token: "sent-page-2" });

    const second = await syncGmailInboundForUser("u1", { sentLearningBackfill: true });
    expect(second.imported).toBe(1);
    expect(state.connector).toMatchObject({
      gmail_sent_learning_backfill_started_at: null,
      gmail_sent_learning_backfill_cutoff_at: null,
      gmail_sent_learning_backfill_page_token: null
    });
  });
  it("prioritizes incremental history for push while preserving an active reconciliation", async () => {
    state.connector = {
      ...(state.connector as Record<string, unknown>),
      gmail_history_id: "1000",
      gmail_reconciliation_started_at: "2026-08-05T00:00:00.000Z",
      gmail_reconciliation_cutoff_at: "2026-07-06T00:00:00.000Z",
      gmail_reconciliation_page_token: "page-2",
      gmail_reconciliation_history_id: "1200"
    };
    state.fetchResponses.push(
      {
        matcher: (url) => url.includes("/history?"),
        status: 200,
        payload: {
          history: [{ id: "1001", messagesAdded: [{ message: { id: "push-1" } }] }],
          historyId: "1001"
        }
      },
      {
        matcher: (url) => url.includes("/messages/push-1") && !url.includes("/attachments"),
        status: 200,
        payload: { ...simpleIncomingMessage("push-1", "Fresh push mail"), historyId: "1001" }
      },
      {
        matcher: (url) => url.includes("/messages?") && url.includes("pageToken=page-2"),
        status: 200,
        payload: { messages: [], nextPageToken: "page-3" }
      }
    );

    const result = await syncGmailInboundForUser("u1", { prioritizeIncremental: true } as any);

    expect(result).toMatchObject({ bootstrap: true, imported: 1, reconciliation: { status: "in_progress", nextPageToken: "page-3" } });
    expect(state.routeCalls.map((call) => call.subject)).toEqual(["Fresh push mail"]);
    expect(state.connector).toMatchObject({
      gmail_history_id: "1001",
      gmail_reconciliation_page_token: "page-3",
      gmail_reconciliation_history_id: "1200"
    });
  });

  it("imports fresh Gmail history without fetching or advancing the historical page", async () => {
    state.connector = {
      ...(state.connector as Record<string, unknown>),
      gmail_history_id: "1000",
      gmail_reconciliation_started_at: "2026-08-05T00:00:00.000Z",
      gmail_reconciliation_cutoff_at: "2026-07-06T00:00:00.000Z",
      gmail_reconciliation_page_token: "page-2",
      gmail_reconciliation_history_id: "1200"
    };
    state.fetchResponses.push(
      {
        matcher: (url) => url.includes("/history?"),
        status: 200,
        payload: { history: [{ id: "1001", messagesAdded: [{ message: { id: "push-1" } }] }], historyId: "1001" }
      },
      {
        matcher: (url) => url.includes("/messages/push-1"),
        status: 200,
        payload: simpleIncomingMessage("push-1", "Fresh push mail")
      }
    );

    state.freshClaim = "claimed";
    await expect(syncGmailInboundForUser("u1", { freshOnly: true })).resolves.toMatchObject({
      imported: 1, errors: 0, historyId: "1001", reconciliation: { status: "in_progress", nextPageToken: "page-2" }
    });
    expect(state.routeCalls.map((call) => call.subject)).toEqual(["Fresh push mail"]);
    expect(state.connector).toMatchObject({
      gmail_history_id: "1001", gmail_reconciliation_page_token: "page-2", gmail_reconciliation_history_id: "1200"
    });
  });

  it.each(["busy", "disabled"] as const)("stops when the fresh claim is %s", async (outcome) => {
    state.freshClaim = outcome;
    await expect(syncGmailInboundForUser("u1", { freshOnly: true })).rejects.toThrow();
    expect(state.rpcCalls).toEqual(["om_claim_gmail_fresh_sync"]);
    expect(state.routeCalls).toEqual([]);
  });

  it("falls back to the deployed lease when the fresh RPC is not in the schema cache", async () => {
    pushBootstrapResponses(() => simpleIncomingMessage("msg-1", "Hello"));
    await expect(syncGmailInboundForUser("u1", { freshOnly: true })).resolves.toMatchObject({ imported: 1 });
    expect(state.rpcCalls.slice(0, 2)).toEqual(["om_claim_gmail_fresh_sync", "om_claim_gmail_sync"]);
  });

  it.each([400, 429, 500])("preserves reconciliation when Gmail history returns HTTP %s", async (status) => {
    state.connector = {
      ...(state.connector as Record<string, unknown>),
      gmail_history_id: "1000",
      gmail_reconciliation_started_at: "2026-08-05T00:00:00.000Z",
      gmail_reconciliation_cutoff_at: "2026-07-06T00:00:00.000Z",
      gmail_reconciliation_page_token: "page-2",
      gmail_reconciliation_history_id: "1200"
    };
    state.fetchResponses.push({
      matcher: (url) => url.includes("/history?"),
      status,
      payload: { error: { code: status } }
    });

    await expect(syncGmailInboundForUser("u1")).rejects.toThrow(`HTTP ${status}`);

    expect(state.connector).toMatchObject({
      gmail_history_id: "1000",
      gmail_reconciliation_page_token: "page-2",
      gmail_reconciliation_history_id: "1200"
    });
    expect(vi.mocked(fetch).mock.calls.every(([url]) => String(url).includes("/history?"))).toBe(true);
    expect(state.routeCalls).toEqual([]);
    expect(state.connectorUpdates).toContainEqual(expect.objectContaining({
      gmail_sync_retry_after: expect.any(String)
    }));
  });

  it("restarts reconciliation from a fresh cursor when the incremental history expired", async () => {
    state.connector = {
      ...(state.connector as Record<string, unknown>),
      gmail_history_id: "1000",
      gmail_reconciliation_started_at: "2026-08-05T00:00:00.000Z",
      gmail_reconciliation_cutoff_at: "2026-07-06T00:00:00.000Z",
      gmail_reconciliation_page_token: "page-2",
      gmail_reconciliation_history_id: "1200"
    };
    state.fetchResponses.push(
      {
        matcher: (url) => url.includes("/history?") && url.includes("startHistoryId=1000"),
        status: 404,
        payload: { error: { code: 404, message: "historyId not found" } }
      },
      { matcher: (url) => url.includes("/profile"), status: 200, payload: { historyId: "1300" } },
      {
        matcher: (url) => url.includes("/messages?") && !url.includes("/history"),
        status: 200,
        payload: { messages: [{ id: "push-after-expiry" }], nextPageToken: "page-fresh" }
      },
      {
        matcher: (url) => url.includes("/messages/push-after-expiry") && !url.includes("/attachments"),
        status: 200,
        payload: { ...simpleIncomingMessage("push-after-expiry", "Fresh after expiry"), historyId: "1300" }
      }
    );

    const result = await syncGmailInboundForUser("u1", { prioritizeIncremental: true } as any);

    expect(result).toMatchObject({ bootstrap: true, imported: 1, historyId: "1300", reconciliation: { status: "in_progress", nextPageToken: "page-fresh" } });
    expect(state.routeCalls.map((call) => call.subject)).toEqual(["Fresh after expiry"]);
    expect(state.connector).toMatchObject({
      gmail_history_id: "1300",
      gmail_reconciliation_page_token: "page-fresh",
      gmail_reconciliation_history_id: "1300"
    });
  });

  it("imports recoverable Trash mail while skipping Gmail drafts", async () => {
    state.fetchResponses.push(
      { matcher: (url) => url.includes("/profile"), status: 200, payload: { historyId: "901" } },
      { matcher: (url) => url.includes("/history?"), status: 200, payload: { history: [], historyId: "901" } },
      {
        matcher: (url) => url.includes("/messages?") && !url.includes("/history"),
        status: 200,
        payload: { messages: [{ id: "trash-1" }, { id: "draft-1" }] }
      },
      {
        matcher: (url) => url.includes("/messages/trash-1") && !url.includes("/attachments"),
        status: 200,
        payload: { ...simpleIncomingMessage("trash-1", "Recoverable receipt"), labelIds: ["TRASH"] }
      },
      {
        matcher: (url) => url.includes("/messages/draft-1") && !url.includes("/attachments"),
        status: 200,
        payload: { ...simpleIncomingMessage("draft-1", "Unsent draft"), labelIds: ["DRAFT"] }
      }
    );

    const result = await syncGmailInboundForUser("u1");

    expect(result).toMatchObject({ imported: 1, skipped: 1 });
    expect(state.routeCalls.map((call) => call.subject)).toEqual(["Recoverable receipt"]);
  });

  it("flags the connector for reauth only when Gmail identifies an authorization failure", async () => {
    state.fetchResponses.push(
      { matcher: (url) => url.includes("/profile"), status: 200, payload: { historyId: "1" } },
      { matcher: (url) => url.includes("/history?"), status: 200, payload: { history: [], historyId: "1" } },
      {
        matcher: (url) => url.includes("/messages?"),
        status: 403,
        payload: { error: { code: 403, errors: [{ reason: "insufficientPermissions" }] } }
      }
    );

    const result = await syncGmailInboundForUser("u1");

    expect(result.reason).toBe("reauth_required");
    const flagUpdate = state.connectorUpdates.find((patch) => patch.status === "verification_failed");
    expect(flagUpdate).toMatchObject({
      status: "verification_failed",
      last_error: "gmail_oauth_read_scope_reauth_required",
      gmail_last_sync_error: "gmail_oauth_read_scope_reauth_required",
      gmail_sync_retry_after: null
    });
  });

  it("keeps a rate-limited mailbox configured and schedules retry instead of reconnect", async () => {
    state.fetchResponses.push(
      { matcher: (url) => url.includes("/profile"), status: 200, payload: { historyId: "1" } },
      { matcher: (url) => url.includes("/history?"), status: 200, payload: { history: [], historyId: "1" } },
      { matcher: (url) => url.includes("/messages?") && !url.includes("/history"), status: 200, payload: { messages: [{ id: "rate-limited" }, { id: "after-rate-limit" }] } },
      {
        matcher: (url) => url.includes("/messages/rate-limited"),
        status: 403,
        payload: { error: { code: 403, errors: [{ reason: "userRateLimitExceeded" }] } }
      }
    );

    const result = await syncGmailInboundForUser("u1");

    expect(result).toMatchObject({ errors: 1 });
    expect(state.connector).toMatchObject({ status: "configured" });
    expect(state.connectorUpdates).toContainEqual(expect.objectContaining({
      gmail_last_sync_error: "gmail_api_rate_limited",
      gmail_sync_retry_after: expect.any(String)
    }));
    expect(state.connectorUpdates.some((patch) => patch.status === "verification_failed")).toBe(false);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/messages/after-rate-limit"))).toBe(false);
  });

  it("refreshes and retries a cached token once after Gmail returns 401", async () => {
    stubGmailFetchSequence([
      { status: 401, payload: { error: { code: 401 } } },
      { status: 200, payload: { historyId: "2" } },
      { status: 200, payload: { history: [], historyId: "2" } },
      { status: 200, payload: { messages: [{ id: "after-refresh" }] } },
      { status: 200, payload: simpleIncomingMessage("after-refresh", "Recovered") }
    ]);

    const result = await syncGmailInboundForUser("u1");

    expect(result).toMatchObject({ imported: 1 });
    expect(state.refreshGmailAccessToken).toHaveBeenCalledTimes(1);
    expect(state.connectorUpdates.some((patch) => patch.status === "verification_failed")).toBe(false);
  });

  it("requires reconnect only when Gmail rejects the refreshed token too", async () => {
    stubGmailFetchSequence([
      { status: 401, payload: { error: { code: 401 } } },
      { status: 401, payload: { error: { code: 401 } } }
    ]);

    const result = await syncGmailInboundForUser("u1");

    expect(result.reason).toBe("reauth_required");
    expect(state.refreshGmailAccessToken).toHaveBeenCalledTimes(1);
    expect(state.connectorUpdates).toContainEqual(expect.objectContaining({
      status: "verification_failed",
      gmail_last_sync_error: "gmail_oauth_read_scope_reauth_required"
    }));
  });

  it("advances past deleted source messages without changing stored mail or treating them as retry failures", async () => {
    state.connector = {...state.connector,gmail_history_id:"1000"};
    stubGmailFetchSequence([
      {status:200,payload:{history:[{id:"1001",messagesAdded:[{message:{id:"deleted"}}]},{id:"1002",messagesAdded:[{message:{id:"available"}}]}],historyId:"1002"}},
      {status:404,payload:{error:{message:"Not found"}}},
      {status:200,payload:simpleIncomingMessage("available","Still available")}
    ]);
    expect(await syncGmailInboundForUser("u1")).toMatchObject({imported:1,skipped:1,errors:0,historyId:"1002"});
    expect(state.connector).toMatchObject({gmail_history_id:"1002",gmail_last_sync_error:null});
    expect(state.routeCalls).toHaveLength(1);
  });

  it("bounds incremental history at complete entries and resumes without jumping to the mailbox-wide cursor", async () => {
    state.connector = {...state.connector,gmail_history_id:"1000"};
    stubGmailFetchSequence([
      {status:200,payload:{history:[{id:"1001",messagesAdded:[{message:{id:"first"}}]},{id:"1002",messagesAdded:[{message:{id:"second"}}]},{id:"1003",messagesAdded:[{message:{id:"third"}}]}],historyId:"9999",nextPageToken:"later"}},
      {status:200,payload:simpleIncomingMessage("first","First")},
      {status:200,payload:simpleIncomingMessage("second","Second")}
    ]);
    expect(await syncGmailInboundForUser("u1",{maxMessages:2})).toMatchObject({inspected:2,imported:2,historyId:"1002"});
    expect(state.connector).toMatchObject({gmail_history_id:"1002",gmail_push_pending_at:expect.any(String)});
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain("maxResults=2");
    stubGmailFetchSequence([
      {status:200,payload:{history:[{id:"1003",messagesAdded:[{message:{id:"third"}}]}],historyId:"1003"}},
      {status:200,payload:simpleIncomingMessage("third","Third")}
    ]);
    expect(await syncGmailInboundForUser("u1",{maxMessages:2})).toMatchObject({imported:1,historyId:"1003"});
    expect(state.routeCalls.map(call=>call.resendEmailId)).toEqual(["gmail:first","gmail:second","gmail:third"]);
  });

  it("keeps all message additions from one history entry together at a batch boundary", async () => {
    state.connector = {...state.connector,gmail_history_id:"1000"};
    stubGmailFetchSequence([
      {status:200,payload:{history:[{id:"1001",messagesAdded:[{message:{id:"first"}},{message:{id:"second"}}]},{id:"1002",messagesAdded:[{message:{id:"third"}}]}],historyId:"9999"}},
      {status:200,payload:simpleIncomingMessage("first","First")},
      {status:200,payload:simpleIncomingMessage("second","Second")}
    ]);
    expect(await syncGmailInboundForUser("u1",{maxMessages:1})).toMatchObject({inspected:2,imported:2,historyId:"1001"});
  });

  it("does not advance past a history entry missing its checkpoint", async () => {
    state.connector = {...state.connector,gmail_history_id:"1000"};
    stubGmailFetchSequence([{status:200,payload:{history:[{messagesAdded:[{message:{id:"uncheckpointed"}}]}],historyId:"9999"}}]);
    await expect(syncGmailInboundForUser("u1",{maxMessages:1})).rejects.toThrow("entry checkpoint");
    expect(state.connector).toMatchObject({gmail_history_id:"1000"});
    expect(state.routeCalls).toHaveLength(0);
  });

  it("keeps the cursor at the last successful sync and schedules a bounded retry after an import failure", async () => {
    state.connector = {
      ...(state.connector as Record<string, unknown>),
      gmail_history_id: "1000",
      gmail_sync_failure_count: 1
    };
    state.fetchResponses.push(
      {
        matcher: (url) => url.includes("/history?"),
        status: 200,
        payload: {
          history: [{ id: "1001", messagesAdded: [{ message: { id: "broken-message" } }] }],
          historyId: "1001"
        }
      },
      {
        matcher: (url) => url.includes("/messages/broken-message"),
        status: 500,
        payload: { error: { message: "temporary outage" } }
      }
    );

    const result = await syncGmailInboundForUser("u1");

    expect(result).toMatchObject({ errors: 1, historyId: "1000" });
    expect(state.connectorUpdates).toContainEqual(expect.objectContaining({
      gmail_last_sync_error: "gmail_api_server_error",
      gmail_sync_failure_count: 2,
      gmail_sync_retry_after: expect.any(String)
    }));
  });

  it("returns no_credential when the connector is not configured", async () => {
    state.connector = { ...state.connector, status: "not_configured" };
    const result = await syncGmailInboundForUser("u1");
    expect(result.reason).toBe("no_credential");
    expect(state.routeCalls).toHaveLength(0);
  });

  it("routes message-id with angle brackets stripped and uses snippet as text fallback", async () => {
    state.connector = { ...(state.connector as Record<string, unknown>), gmail_history_id: "1000" };
    state.fetchResponses.push({
      matcher: (url) => url.includes("/history?"),
      status: 200,
      payload: { history: [{ id: "1002", messagesAdded: [{ message: { id: "msg-no-body" } }] }], historyId: "1002" }
    });
    state.fetchResponses.push({
      matcher: (url) => url.includes("/messages/msg-no-body"),
      status: 200,
      payload: {
        id: "msg-no-body",
        historyId: "1002",
        snippet: "Preview snippet",
        payload: {
          mimeType: "text/plain",
          headers: [
            { name: "From", value: "Bare <bare@example.com>" },
            { name: "To", value: "creator@gmail.com" },
            { name: "Subject", value: "Bare" },
            { name: "X-Forwarded-To", value: "support@example.org" },
            { name: "Message-ID", value: "<wrapped@example.com>" }
          ]
        }
      }
    });

    const result = await syncGmailInboundForUser("u1");

    expect(result.imported).toBe(1);
    expect(state.routeCalls[0]).toMatchObject({
      from: '"Bare" <bare@example.com>',
      text: "Preview snippet",
      messageId: "wrapped@example.com",
      originalRecipientHints: ["support@example.org"]
    });
  });

  it("recovers CJK attachment filenames from MIME headers when Gmail part.filename is garbled or omitted", async () => {
    const expectedFilename = "【林さん】02_契約条件変更届（RA・研究補助者）.xlsx";
    const rfc5987 = `UTF-8''${encodeURIComponent(expectedFilename)}`;
    const rfc2047 = `=?UTF-8?B?${Buffer.from(expectedFilename, "utf8").toString("base64")}?=`;

    state.connector = { ...(state.connector as Record<string, unknown>), gmail_history_id: "1000" };
    state.fetchResponses.push({
      matcher: (url) => url.includes("/history?"),
      status: 200,
      payload: { history: [{ id: "1003", messagesAdded: [{ message: { id: "msg-garbled-att" } }] }], historyId: "1003" }
    });
    state.fetchResponses.push({
      matcher: (url) => url.includes("/messages/msg-garbled-att") && !url.includes("/attachments"),
      status: 200,
      payload: {
        id: "msg-garbled-att",
        historyId: "1003",
        internalDate: "1700000000000",
        payload: {
          mimeType: "multipart/mixed",
          headers: [
            { name: "From", value: "Sender <sender@example.com>" },
            { name: "To", value: "creator@gmail.com" },
            { name: "Subject", value: "Contract update" },
            { name: "Message-ID", value: "<garbled-att@example.com>" }
          ],
          parts: [
            {
              mimeType: "text/plain",
              body: { data: textPart("Please see attached spreadsheet.") }
            },
            {
              partId: "1",
              filename: "?????02_??????? ?RA???????.xlsx",
              mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              headers: [
                {
                  name: "Content-Disposition",
                  value: `attachment; filename="?????02_??????? ?RA???????.xlsx"; filename*=${rfc5987}`
                },
                {
                  name: "Content-Type",
                  value: `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="${rfc2047}"`
                }
              ],
              body: { attachmentId: "att-1", size: 73300 }
            },
            {
              partId: "2",
              filename: "",
              mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              headers: [
                {
                  name: "Content-Disposition",
                  value: `attachment; filename="?????02_??????? ?RA???????.xlsx"`
                },
                {
                  name: "Content-Type",
                  value: `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="${rfc2047}"`
                }
              ],
              body: { attachmentId: "att-2", size: 73300 }
            }
          ]
        }
      }
    });
    state.fetchResponses.push({
      matcher: (url) => url.includes("/attachments/att-"),
      status: 200,
      payload: { data: Buffer.from("XLSXBYTES").toString("base64url"), size: 73300 }
    });

    const result = await syncGmailInboundForUser("u1");

    expect(result.imported).toBe(1);
    expect(state.routeCalls[0]?.attachments).toHaveLength(2);
    expect(state.routeCalls[0]?.attachments?.[0]).toMatchObject({
      filename: expectedFilename
    });
    expect(state.routeCalls[0]?.attachments?.[1]).toMatchObject({
      filename: expectedFilename
    });
  });
});
