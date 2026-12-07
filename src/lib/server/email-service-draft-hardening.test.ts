vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const fromMock = vi.hoisted(() => vi.fn());
const rpcMock = vi.hoisted(() => vi.fn());
const runtimeRunMock = vi.hoisted(() => vi.fn());
const recordDraftFailureEventMock = vi.hoisted(() => vi.fn());
const storeWorkingMemoryWritesMock = vi.hoisted(() => vi.fn());
const sendResendThreadedReplyMock = vi.hoisted(() => vi.fn());
const sendThreadedReplyMock = vi.hoisted(() => vi.fn());
const sendGmailApiMessageMock = vi.hoisted(() => vi.fn());
const storageFromMock = vi.hoisted(() => vi.fn());

const wrappedDraftKeys = new Map<string, string>();

function draftKeyTable() {
  let userId: string;
  const read = async () => {
    const key = wrappedDraftKeys.get(userId);
    return { data: key ? { wrapped_dek: key } : null, error: null };
  };
  const table = {
    select: () => table,
    eq: (_column: string, id: string) => {
      userId = id;
      return table;
    },
    single: read,
    maybeSingle: read,
    upsert: async (row: { user_id: string; wrapped_dek: string }) => {
      if (!wrappedDraftKeys.has(row.user_id)) wrappedDraftKeys.set(row.user_id, row.wrapped_dek);
      return { error: null };
    }
  };
  return table;
}

beforeEach(() => {
  wrappedDraftKeys.clear();
  vi.stubEnv("ALBARQUE_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
});

afterEach(() => vi.unstubAllEnvs());

// The first import of email-drafts transforms its whole module graph: about 1.5 s on an idle machine and
// past the 5 s test timeout under load. Pay that once here, not inside whichever test happens to run first.
beforeAll(async () => {
  await import("./email-drafts");
}, 60_000);

vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({
    from: (table: string) => table === "user_data_keys" ? draftKeyTable() : fromMock(table),
    rpc: rpcMock,
    storage: { from: storageFromMock }
  })
}));

vi.mock("@/lib/agent-runtime", () => ({
  selectAgentRuntime: () => ({ run: runtimeRunMock })
}));

vi.mock("./workspace-store", () => ({
  getWorkspaceForUser: vi.fn().mockResolvedValue({
    onboardingComplete: true,
    settingsOpen: false,
    onboardingTodos: [],
    pendingMutations: [],
    connectors: [],
    emailDrafts: [],
    emailMessages: [],
    noteFolders: [],
    sessions: [],
    notes: [],
    memoryCandidates: [],
    memoryFacts: [],
    contacts: [],
    opportunities: [],
    tasks: [],
    calendarItems: [],
    plans: [],
    chatMessages: []
  })
}));

vi.mock("./openclaw-bindings", () => ({
  ensureOpenClawUserBinding: vi.fn().mockResolvedValue({
    agentId: "albarque-user-1",
    workspaceSlug: "user-1"
  })
}));

vi.mock("./memory-writes", () => ({
  storeWorkingMemoryWrites: storeWorkingMemoryWritesMock
}));

vi.mock("./resend-outbound", () => ({
  sendResendThreadedReply: sendResendThreadedReplyMock
}));

vi.mock("./gmail-outbound", () => ({
  GmailApiSendError: class GmailApiSendError extends Error {},
  sendGmailApiMessage: sendGmailApiMessageMock
}));

vi.mock("./smtp-relay", async () => {
  const actual = await vi.importActual<typeof import("./smtp-relay")>("./smtp-relay");
  return {
    ...actual,
    sendThreadedReply: sendThreadedReplyMock
  };
});

vi.mock("./draft-failure-telemetry", () => ({
  recordDraftFailureEvent: recordDraftFailureEventMock
}));

vi.mock("./secret-crypto", () => ({
  decryptSecret: (encrypted: string) => encrypted.replace("encrypted-", ""),
  encryptSecret: (plain: string) => `encrypted-${plain}`,
  maskSecret: (secret: string) => `masked-${secret}`
}));

type Row = Record<string, unknown>;

async function readStoredDraft(row: Row): Promise<Row> {
  expect(row.suggested_reply).toEqual(expect.stringMatching(/^om_enc:v1:/));
  const { decryptForUser } = await import("./user-data-keys");
  const userId = typeof row.user_id === "string" ? row.user_id : "user-1";
  return { ...row, suggested_reply: await decryptForUser(userId, String(row.suggested_reply)) };
}

const messageRow = {
  id: "00000000-0000-4000-8000-000000000001",
  user_id: "user-1",
  route_key: "rte_abcdefabcdefabcdefabcdef",
  sender: "Sender <sender@example.com>",
  recipients: ["route@example.com"],
  subject: "Can you reply?",
  text_body: "Please reply when you can.",
  html_body: null,
  message_id: "<external-message-id@example.com>",
  references_header: [],
  attachment_summaries: [],
  verification_matched: false,
  triage_queue: "needs_reply",
  triage_disposition: "inbox",
  triage_flags: [],
  triage_reason: "Reply requested",
  triage_version: 2,
  triage_user_locked_fields: [],
  triage_priority: "high",
  triage_source: "fallback",
  triage_summary: "Reply requested",
  triage_suggested_action: "Draft or send a reply.",
  received_at: "2026-06-17T00:00:00.000Z"
};

const connectorRow = {
  id: "connector-1",
  user_id: "user-1",
  provider: "gmail",
  from_email: "creator@gmail.com",
  smtp_host: "smtp.gmail.com",
  smtp_port: 465,
  smtp_secure: true,
  encrypted_smtp_username: "encrypted-creator@gmail.com",
  encrypted_smtp_password: "encrypted-password",
  status: "configured",
  last_error: null,
  updated_at: "2026-06-17T00:00:00.000Z"
};

const resendConnectorRow = {
  ...connectorRow,
  encrypted_smtp_username: "",
  encrypted_smtp_password: ""
};

const gmailOAuthConnectorRow = {
  ...connectorRow,
  auth_method: "oauth" as const,
  encrypted_smtp_username: null,
  encrypted_smtp_password: null,
  encrypted_oauth_refresh_token: "encrypted-refresh-token",
  encrypted_oauth_access_token: "encrypted-access-token",
  oauth_access_token_expires_at: new Date(Date.now() + 600_000).toISOString(),
  oauth_granted_email: "creator@gmail.com"
};

const sendClaimRow = {
  attempt_id: "attempt-1",
  draft_id: "draft-1",
  user_id: "user-1",
  message_id: messageRow.id,
  provider: "gmail",
  to_email: "sender@example.com",
  cc_emails: [],
  bcc_emails: [],
  reply_mode: "reply_all",
  from_email: "creator@gmail.com",
  subject: messageRow.subject,
  suggested_reply: "AI reply text.",
  original_message_id: messageRow.message_id,
  original_references_header: messageRow.references_header,
  after_send: "waiting"
};

function attemptRow(patch: Row = {}) {
  return {
    id: "attempt-1",
    user_id: "user-1",
    draft_id: "draft-1",
    message_id: messageRow.id,
    provider: "gmail",
    send_method: null,
    status: "claimed",
    after_send: "waiting",
    provider_message_id: null,
    ...patch
  };
}

function makeChain(options: {
  maybeSingle?: Row | null;
  single?: Row | null;
  array?: Row[];
  error?: { message: string; code?: string } | null;
  onInsert?: (row: Row) => void;
  onUpdate?: (row: Row) => void;
} = {}) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "neq", "order", "limit", "in", "is", "not", "match", "ilike", "delete"]) {
    chain[method] = vi.fn(() => chain);
  }
  chain.insert = vi.fn((row: Row) => {
    options.onInsert?.(row);
    return chain;
  });
  chain.upsert = vi.fn((row: Row) => {
    options.onInsert?.(row);
    return chain;
  });
  chain.update = vi.fn((row: Row) => {
    options.onUpdate?.(row);
    return chain;
  });
  chain.maybeSingle = vi.fn(() => ({
    data: options.maybeSingle ?? null,
    error: options.error ?? null
  }));
  chain.single = vi.fn(() => ({
    data: options.single ?? null,
    error: options.error ?? null
  }));
  chain.then = (onFulfilled: (value: unknown) => unknown) =>
    Promise.resolve({ data: options.array ?? [], error: options.error ?? null }).then(onFulfilled);
  return chain;
}

function setupConnectorMock(row: Row | null = connectorRow) {
  fromMock.mockImplementation((table: string) => {
    if (table === "email_connectors") return makeChain({ maybeSingle: row });
    if (table === "email_drafts") return makeChain({ maybeSingle: { id: "draft-1", state: "sending" } });
    return makeChain();
  });
}

function setupSuccessfulSendRpc(claim: Row = sendClaimRow) {
  rpcMock.mockImplementation((name: string, args: Row) => {
    if (name === "om_claim_email_draft_send") return Promise.resolve({ data: [claim], error: null });
    if (name === "om_mark_email_send_attempt_sending") {
      return Promise.resolve({ data: [attemptRow({ status: "sending", send_method: args.p_send_method })], error: null });
    }
    if (name === "om_finalize_email_draft_send") {
      return Promise.resolve({
        data: [
          attemptRow({
            status: "succeeded",
            send_method: args.p_send_method,
            provider_message_id: args.p_provider_message_id
          })
        ],
        error: null
      });
    }
    if (name === "om_fail_email_draft_send") {
      return Promise.resolve({ data: [attemptRow({ status: "failed" })], error: null });
    }
    if (name === "om_mark_email_draft_send_unknown") {
      return Promise.resolve({ data: [attemptRow({ status: "unknown", provider_message_id: args.p_provider_message_id })], error: null });
    }
    if (name === "om_apply_email_triage_update") return Promise.resolve({ data: messageRow, error: null });
    return Promise.resolve({ data: null, error: null });
  });
}

describe("email service draft hardening", () => {
  it("does not save a draft when its conversation execution lease is lost",async()=>{
    const drafts=makeChain();
    fromMock.mockImplementation((table:string)=>table==="email_messages"?makeChain({single:messageRow}):table==="email_connectors"?makeChain({maybeSingle:connectorRow}):table==="email_drafts"?drafts:makeChain());
    runtimeRunMock.mockResolvedValue({emailDraft:{summary:"Ask about hours",suggestedReply:"Could you confirm the contracted hours?",actionItems:[]},citations:[],proposedMutations:[],memoryWrites:[]});
    const guard=vi.fn().mockRejectedValue(new Error("CHAT_LEASE_LOST"));
    const {generateDraftForEmailMessage}=await import("./email-drafts");
    await expect(generateDraftForEmailMessage("user-1",messageRow.id,{beforePersist:guard})).rejects.toThrow("CHAT_LEASE_LOST");
    expect(guard).toHaveBeenCalledTimes(1);expect(drafts.insert).not.toHaveBeenCalled();
  });
  it("uses the receiving account for a manual reply instead of a different composer default", async () => {
    const previous=process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;
    process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL="true";
    const accountId="11111111-1111-4111-8111-111111111111";
    const writes:Row[]=[];
    const draftQuery=makeChain({onInsert:row=>writes.push(row),single:{id:"reply",provider:"gmail",from_email:"received@example.com",state:"draft",action_items:[],subject:"Re: hello",suggested_reply:"Thanks",account_id:accountId}});
    fromMock.mockImplementation((table:string)=>table === "email_messages" ? makeChain({maybeSingle:{...messageRow,account_id:accountId}}) : table === "email_accounts" ? makeChain({maybeSingle:{id:accountId,user_id:"user-1",provider:"gmail",email:"received@example.com",status:"connected",enabled:true,encrypted_credentials:'encrypted-{}'}}) : table === "email_drafts" ? draftQuery : makeChain());
    try {
      const {savePendingEmailDraftFromManual}=await import("./email-drafts");
      const draft=await savePendingEmailDraftFromManual({userId:"user-1",messageId:messageRow.id,suggestedReply:"Thanks",connectorFromEmail:"primary@example.com",composeSignature:{closingPhrase:"",signatureName:""}});
      expect(writes[0]).toMatchObject({account_id:accountId,from_email:"received@example.com"});
      expect(draft.accountId).toBe(accountId);
      expect(fromMock).not.toHaveBeenCalledWith("email_connectors");
      await expect(savePendingEmailDraftFromManual({
        userId: "user-1",
        messageId: messageRow.id,
        suggestedReply: "Thanks",
        expectedFromEmail: "private@example.com",
      })).rejects.toThrow("The sending address changed");
      expect(writes).toHaveLength(1);
    } finally { if(previous===undefined)delete process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;else process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL=previous; }
  });
  it("retains the configured legacy sender for replies without an account when multi-account mode is off", async () => {
    const previous = process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;
    process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL = "false";
    const writes: Row[] = [];
    const draftQuery = makeChain({ onInsert: row => writes.push(row), single: { id: "legacy-reply", provider: "outlook", from_email: "legacy@example.com", to_email: "sender@example.com", state: "draft", action_items: [], subject: "Re: hello", suggested_reply: "Thanks" } });
    fromMock.mockImplementation((table: string) => table === "email_messages" ? makeChain({ maybeSingle: messageRow }) : table === "email_connectors" ? makeChain({ maybeSingle: { ...connectorRow, from_email: "legacy@example.com", provider: "outlook" } }) : table === "email_drafts" ? draftQuery : makeChain());
    try {
      const { savePendingEmailDraftFromManual } = await import("./email-drafts");
      await savePendingEmailDraftFromManual({ userId: "user-1", messageId: messageRow.id, suggestedReply: "Thanks", composeSignature: { closingPhrase: "", signatureName: "" } });
      expect(writes[0]).toMatchObject({ from_email: "legacy@example.com", provider: "outlook" });
    } finally {
      if (previous === undefined) delete process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;
      else process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL = previous;
    }
  });
  it("requires an identifiable receiving account before replying", async () => {
    const previous=process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;
    process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL="true";
    const drafts=makeChain();
    fromMock.mockImplementation((table:string)=>table === "email_messages" ? makeChain({maybeSingle:messageRow}) : drafts);
    try {
      const {savePendingEmailDraftFromManual}=await import("./email-drafts");
      await expect(savePendingEmailDraftFromManual({userId:"user-1",messageId:messageRow.id,suggestedReply:"Thanks",connectorFromEmail:"primary@example.com"})).rejects.toThrow("original receiving account");
      expect(drafts.insert).not.toHaveBeenCalled();
    } finally { if(previous===undefined)delete process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;else process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL=previous; }
  });
  it("rejects background acceptance without a user-decision placeholder before persistence", async () => {
    fromMock.mockImplementation((table: string) => table === "email_messages" ? makeChain({single:messageRow}) : table === "email_connectors" ? makeChain({maybeSingle:connectorRow}) : makeChain());
    runtimeRunMock.mockResolvedValueOnce({emailDraft:{summary:"Confirmed",suggestedReply:"I will attend at 9 AM.",actionItems:[]},citations:[],proposedMutations:[],memoryWrites:[]}).mockResolvedValue({reply:JSON.stringify({drafts:[{verified:false,edits:[],uncertainties:["The user has not accepted the invitation."]}]}),citations:[],proposedMutations:[]});
    const {generateDraftForEmailMessage} = await import("./email-drafts");
    await expect(generateDraftForEmailMessage("user-1",messageRow.id,{backgroundJob:{id:"job-1",token:"lease",deadline:Date.now()+120000}})).rejects.toThrow("user decision placeholder");
    expect(runtimeRunMock).toHaveBeenCalledTimes(2);
    expect(runtimeRunMock.mock.calls[1][1]).toMatchObject({disableTools:true,maxInferenceAttempts:1});
    expect(runtimeRunMock.mock.calls[0][0].userMessage).toContain("An incoming request, invitation, or suggested action is NOT the user's agreement");
    expect(runtimeRunMock.mock.calls[0][0].userMessage).toContain("Preserve ambiguous times verbatim");
    expect(rpcMock).not.toHaveBeenCalledWith("om_finish_proactive_draft",expect.anything());
    expect(storeWorkingMemoryWritesMock).not.toHaveBeenCalled();
  }, 30000);

  it("persists the explicit pending decision in a fenced background draft", async () => {
    fromMock.mockImplementation((table: string) => table === "email_messages" ? makeChain({single:messageRow}) : table === "email_connectors" ? makeChain({maybeSingle:connectorRow}) : makeChain());
    runtimeRunMock.mockResolvedValue({emailDraft:{summary:"Attendance pending",suggestedReply:"Thanks. [Your decision]",actionItems:["Choose whether to attend."]},citations:[],proposedMutations:[],memoryWrites:[]});
    rpcMock.mockImplementation((name: string,args: Record<string,unknown>) => Promise.resolve({data:name === "om_finish_proactive_draft" ? [{...(args.p_payload as object),id:"saved",email_messages:messageRow}] : null,error:null}));
    const {generateDraftForEmailMessage} = await import("./email-drafts");
    const draft=await generateDraftForEmailMessage("user-1",messageRow.id,{backgroundJob:{id:"job-1",token:"lease",deadline:Date.now()+120000}});
    expect(draft.suggestedReply).toContain("[Your decision]");
    expect(rpcMock).toHaveBeenCalledWith("om_finish_proactive_draft",expect.objectContaining({p_job_id:"job-1",p_token:"lease",p_payload:expect.objectContaining({state:"draft"})}));
  });

  it.each(["[Your decision]","[ご自身の判断を記入]","[请填写您的决定]"])("blocks sending unresolved decision %s", async placeholder => {
    setupConnectorMock(gmailOAuthConnectorRow);
    setupSuccessfulSendRpc({...sendClaimRow,suggested_reply:`Thanks. ${placeholder}`});
    const {sendEmailDraft}=await import("./email-drafts");
    await expect(sendEmailDraft("user-1","draft-1")).rejects.toThrow("your decision");
    expect(sendGmailApiMessageMock).not.toHaveBeenCalled();
    expect(sendThreadedReplyMock).not.toHaveBeenCalled();
    expect(sendResendThreadedReplyMock).not.toHaveBeenCalled();
  });

  it("derives reply shortcuts without self, route or original Bcc", async () => {
    const { mapDraftRow } = await import("./email-drafts");
    const { getEmailDomain } = await import("./email-config");
    const route = `route@${getEmailDomain()}`;
    const row = { id: "draft-1", provider: "gmail", draft_kind: "reply", from_email: "self@example.com", to_email: "custom@example.com", to_emails: ["custom@example.com"], cc_emails: [], bcc_emails: [], subject: "Reply", suggested_reply: "Body", summary: "", action_items: [], state: "draft", last_error: null, updated_at: "reviewed", email_messages: { ...messageRow, recipients: ["self@example.com", "sender@example.com", route, "office@example.com"], cc: ["office@example.com", "Secret <secret@example.com>"], bcc: ["Secret <secret@example.com>"] } };
    const result = mapDraftRow(row as Parameters<typeof mapDraftRow>[0]);
    expect(result.replyRecipients?.toEmails).toEqual(["sender@example.com"]);
    expect(result.replyRecipients?.ccEmails).toContain("office@example.com");
    expect(result.replyRecipients?.ccEmails).not.toEqual(expect.arrayContaining(["self@example.com", "sender@example.com", "secret@example.com", route]));
  });

  it("rejects invalid recipient updates without writing", async () => {
    const chain = makeChain({ maybeSingle: { id: "draft-1", state: "draft", updated_at: "reviewed" } });
    fromMock.mockReturnValue(chain);
    const { updateEmailDraft } = await import("./email-drafts");
    await expect(updateEmailDraft("user-1", "draft-1", { toEmails: ["not-an-address"], expectedUpdatedAt: "reviewed" })).rejects.toThrow("Invalid To");
    expect(chain.update).not.toHaveBeenCalled();
  });
  it("persists a verified alias on the bound account and passes it to the actual Gmail adapter", async () => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
    const accountId="00000000-0000-4000-8000-000000000010";
    const account={id:accountId,user_id:"user-1",email:"creator@gmail.com",provider:"gmail",transport:"gmail_api",enabled:true,status:"connected",generation:1,encrypted_credentials:'encrypted-'+JSON.stringify({accessToken:"fake-token",expiresAt:Date.now()+600000})};
    const alias="alias@example.org";
    vi.stubGlobal("fetch",vi.fn().mockImplementation(async()=>Response.json({sendAs:[{sendAsEmail:account.email,isPrimary:true},{sendAsEmail:alias,verificationStatus:"accepted"}]})));
    try {
      const row={id:"draft-1",draft_kind:"new",state:"draft",account_id:accountId,from_email:account.email,provider:"gmail",updated_at:"reviewed",to_email:"recipient@example.com",subject:"Hello",suggested_reply:"Body",action_items:[]};
      const chain=makeChain({maybeSingle:row,single:{...row,from_email:alias}});
      fromMock.mockImplementation((table:string)=>table === "email_accounts" ? makeChain({maybeSingle:account}) : chain);
      const {updateEmailDraft,sendEmailDraft}=await import("./email-drafts");
      const saved=await updateEmailDraft("user-1","draft-1",{accountId,fromEmail:alias,expectedUpdatedAt:"reviewed"});
      expect(chain.update).toHaveBeenCalledWith(expect.objectContaining({from_email:alias}));expect(saved.senderEmail).toBe(alias);
      fromMock.mockImplementation((table:string)=>table === "email_accounts" ? makeChain({maybeSingle:account}) : table === "email_drafts" ? makeChain({single:{account_id:accountId},maybeSingle:{id:"draft-1",state:"sending",account_id:accountId}}) : makeChain());
      setupSuccessfulSendRpc({...sendClaimRow,from_email:alias});const standard=rpcMock.getMockImplementation()!;
      rpcMock.mockImplementation((name:string,args:Row)=>name === "om_claim_mail_account" ? Promise.resolve({data:[{...account,lease_id:args.p_lease_id}],error:null}) : standard(name,args));
      sendGmailApiMessageMock.mockResolvedValue("alias-native-id");await sendEmailDraft("user-1","draft-1");
      expect(sendGmailApiMessageMock).toHaveBeenCalledWith(expect.objectContaining({from:alias,accessToken:"fake-token"}));
      expect(rpcMock).toHaveBeenCalledWith("om_finalize_email_draft_send",expect.objectContaining({p_provider_message_id:`account:${accountId}:alias-native-id`}));
    } finally { vi.unstubAllGlobals(); }
  });
  it("defaults a manual reply to its verified alias and delivers the saved From through the Gmail adapter", async () => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
    const accountId="00000000-0000-4000-8000-000000000010";
    const account={id:accountId,user_id:"user-1",email:"creator@gmail.com",provider:"gmail",transport:"gmail_api",enabled:true,status:"connected",generation:1,encrypted_credentials:'encrypted-'+JSON.stringify({accessToken:"fake-token",expiresAt:Date.now()+600000})};
    const alias="alias@example.org";
    vi.stubGlobal("fetch",vi.fn().mockImplementation(async()=>Response.json({sendAs:[{sendAsEmail:account.email,isPrimary:true},{sendAsEmail:alias,verificationStatus:"accepted"}]})));
    try {
      const source = { ...messageRow, account_id: accountId, recipients: [`Support <${alias}>`], cc: [account.email] };
      const row = { id: "draft-1", draft_kind: "reply", state: "draft", account_id: accountId, from_email: alias, provider: "gmail", updated_at: "reviewed", to_email: "recipient@example.com", subject: "Re: Hello", suggested_reply: "Body", action_items: [], email_messages: source };
      const drafts = makeChain({ single: row });
      const receipts = { upsert: vi.fn().mockResolvedValue({ error: null }) };
      fromMock.mockImplementation((table: string) => {
        if (table === "email_accounts") return makeChain({ maybeSingle: account });
        if (table === "email_messages") return makeChain({ maybeSingle: source });
        if (table === "email_account_verified_reply_aliases") return receipts;
        return drafts;
      });
      const { getManualReplySender, savePendingEmailDraftFromManual, sendEmailDraft } = await import("./email-drafts");
      expect(await getManualReplySender("user-1", source.id)).toEqual({ fromEmail: alias, senders: [account.email, alias] });
      await expect(savePendingEmailDraftFromManual({
        userId: "user-1", messageId: source.id, suggestedReply: "Body", fromEmail: "unverified@example.org",
      })).rejects.toThrow("alias is unavailable or not verified");
      expect(receipts.upsert).not.toHaveBeenCalled();
      const saved = await savePendingEmailDraftFromManual({
        userId: "user-1", messageId: source.id, suggestedReply: "Body",
        composeSignature: { closingPhrase: "", signatureName: "" },
      });
      expect(receipts.upsert).toHaveBeenCalledWith(
        { user_id: "user-1", account_id: accountId, email: alias },
        expect.objectContaining({ ignoreDuplicates: true }),
      );
      expect(drafts.insert).toHaveBeenCalledWith(expect.objectContaining({
        account_id: accountId, from_email: alias, cc_emails: [], message_id: source.id,
      }));
      expect(saved.senderEmail).toBe(alias);
      fromMock.mockImplementation((table:string)=>table === "email_accounts" ? makeChain({maybeSingle:account}) : table === "email_drafts" ? makeChain({single:{account_id:accountId},maybeSingle:{id:"draft-1",state:"sending",account_id:accountId}}) : makeChain());
      setupSuccessfulSendRpc({...sendClaimRow,from_email:saved.senderEmail});const standard=rpcMock.getMockImplementation()!;
      rpcMock.mockImplementation((name:string,args:Row)=>name === "om_claim_mail_account" ? Promise.resolve({data:[{...account,lease_id:args.p_lease_id}],error:null}) : standard(name,args));
      sendGmailApiMessageMock.mockResolvedValue("alias-native-id");await sendEmailDraft("user-1","draft-1");
      expect(sendGmailApiMessageMock).toHaveBeenCalledWith(expect.objectContaining({from:alias,accessToken:"fake-token"}));
      expect(rpcMock).toHaveBeenCalledWith("om_finalize_email_draft_send",expect.objectContaining({p_provider_message_id:`account:${accountId}:alias-native-id`}));
    } finally { vi.unstubAllGlobals(); }
  });
  it("creates a new draft with the verified alias and immutable account binding",async()=>{
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL","true");const id="00000000-0000-4000-8000-000000000010";
    const account={id,user_id:"user-1",email:"creator@gmail.com",provider:"gmail",transport:"gmail_api",status:"connected",enabled:true,encrypted_credentials:'encrypted-'+JSON.stringify({accessToken:"fake-token",expiresAt:Date.now()+600000})};
    vi.stubGlobal("fetch",vi.fn().mockImplementation(async()=>Response.json({sendAs:[{sendAsEmail:account.email,isPrimary:true},{sendAsEmail:"alias@example.org",verificationStatus:"accepted"}]})));
    const chain=makeChain({single:{id:"draft-1",draft_kind:"new",account_id:id,from_email:"alias@example.org",provider:"gmail",to_email:"recipient@example.com",subject:"Hello",suggested_reply:"Body",action_items:[]}});
    fromMock.mockImplementation((table:string)=>table === "email_accounts" ? makeChain({maybeSingle:account}) : chain);
    try { const {createStandaloneEmailDraft}=await import("./email-drafts");const saved=await createStandaloneEmailDraft({userId:"user-1",accountId:id,fromEmail:"alias@example.org",toEmail:"recipient@example.com",subject:"Hello",body:"Body",composeSignature:{closingPhrase:"Best",signatureName:"Owner"}});expect(chain.insert).toHaveBeenCalledWith(expect.objectContaining({account_id:id,from_email:"alias@example.org"}));expect(saved.senderEmail).toBe("alias@example.org"); }
    finally { vi.unstubAllGlobals(); }
  });
  it("does not change an existing reply sender when an alias is supplied",async()=>{
    const chain=makeChain({maybeSingle:{id:"draft-1",state:"draft",draft_kind:"reply",account_id:"account",from_email:"owner@gmail.com"}});fromMock.mockReturnValue(chain);
    const {updateEmailDraft}=await import("./email-drafts");await expect(updateEmailDraft("user-1","draft-1",{fromEmail:"alias@example.org"})).rejects.toThrow("original identity");expect(chain.update).not.toHaveBeenCalled();
  });
  it("binds a legacy draft to an owned matching account with a version guard", async () => {
    const id = "11111111-1111-1111-1111-111111111111";
    const row = { id: "draft-1", state: "draft", updated_at: "reviewed", account_id: null, from_email: "self@example.com", provider: "gmail", action_items: [], subject: "Reply", suggested_reply: "Hello" };
    const chain = makeChain({ maybeSingle: row, single: { ...row, account_id: id } });
    const account = makeChain({ maybeSingle: { id, user_id: "user-1", email: "self@example.com", provider: "gmail", status: "connected", enabled: true } });
    fromMock.mockImplementation((table: string) => table === "email_accounts" ? account : chain);
    const { updateEmailDraft } = await import("./email-drafts");
    await updateEmailDraft("user-1", "draft-1", { accountId: id });
    expect(chain.update).toHaveBeenCalledWith(expect.objectContaining({ account_id: id }));
    expect(chain.is).toHaveBeenCalledWith("account_id", null);
    expect(chain.eq).toHaveBeenCalledWith("updated_at", "reviewed");
    expect(account.eq).toHaveBeenCalledWith("user_id", "user-1");
  });
  it.each([
    { account_id: "already-bound", email: "self@example.com", provider: "gmail", status: "connected", enabled: true },
    { account_id: null, email: "other@example.com", provider: "gmail", status: "connected", enabled: true },
    { account_id: null, email: "self@example.com", provider: "outlook", status: "connected", enabled: true },
    { account_id: null, email: "self@example.com", provider: "gmail", status: "disconnected", enabled: true },
    { account_id: null, email: "self@example.com", provider: "gmail", status: "connected", enabled: false },
  ])("rejects unsafe account binding: %j", async fixture => {
    const id = "11111111-1111-1111-1111-111111111111";
    const chain = makeChain({ maybeSingle: { id: "draft-1", state: "draft", account_id: fixture.account_id, from_email: "self@example.com", provider: "gmail" } });
    const account = makeChain({ maybeSingle: { ...fixture, id } });
    fromMock.mockImplementation((table: string) => table === "email_accounts" ? account : chain);
    const { updateEmailDraft } = await import("./email-drafts");
      const { EmailServiceConflictError } = await import("./email-service-types");
    await expect(updateEmailDraft("user-1", "draft-1", { accountId: id })).rejects.toBeInstanceOf(EmailServiceConflictError);
    expect(chain.update).not.toHaveBeenCalled();
  });
  it("saves recipient removal and body together using the reviewed version", async () => {
    const updates: Row[] = [];
    const chain = makeChain({ maybeSingle: { id: "draft-1", state: "draft", revision_count: 1, updated_at: "reviewed" }, onUpdate: row => updates.push(row) });
    chain.single = vi.fn(() => Promise.resolve({ data: { ...updates[0], id: "draft-1", provider: "gmail", subject: "Reply", action_items: [], summary: "", email_messages: messageRow }, error: null }));
    fromMock.mockReturnValue(chain);
    const { updateEmailDraft } = await import("./email-drafts");
    await updateEmailDraft("user-1", "draft-1", { toEmails: ["One <one@example.com>", "ONE@example.com", "two@example.com"], ccEmails: [], bccEmails: [], replyMode: "custom", suggestedReply: "Edited body", expectedUpdatedAt: "reviewed" });
    expect(await readStoredDraft(updates[0])).toMatchObject({ to_email: "one@example.com", to_emails: ["one@example.com", "two@example.com"], cc_emails: [], bcc_emails: [], reply_mode: "custom", suggested_reply: "Edited body", state: "draft" });
    expect(chain.eq).toHaveBeenCalledWith("updated_at", "reviewed");
  });
  it("rejects a stale recipient save without writing", async () => {
    const chain = makeChain({ maybeSingle: { id: "draft-1", state: "draft", updated_at: "newer" } }); fromMock.mockReturnValue(chain);
    const { updateEmailDraft } = await import("./email-drafts");
    await expect(updateEmailDraft("user-1", "draft-1", { ccEmails: [], expectedUpdatedAt: "older" })).rejects.toThrow("Draft changed");
    expect(chain.update).not.toHaveBeenCalled();
  });
  it.each(["gmail", "smtp", "resend"])("sends the approved custom recipients through %s", async provider => {
    setupConnectorMock(provider === "gmail" ? gmailOAuthConnectorRow : provider === "smtp" ? connectorRow : resendConnectorRow);
    setupSuccessfulSendRpc({ ...sendClaimRow, to_emails: ["one@example.com", "two@example.com"], cc_emails: ["cc@example.com"], bcc_emails: ["bcc@example.com"], reply_mode: "custom" });
    sendGmailApiMessageMock.mockResolvedValue("sent"); sendThreadedReplyMock.mockResolvedValue("sent"); sendResendThreadedReplyMock.mockResolvedValue("sent");
    const { sendEmailDraft } = await import("./email-drafts"); await sendEmailDraft("user-1", "draft-1");
    const outbound = provider === "gmail" ? sendGmailApiMessageMock : provider === "smtp" ? sendThreadedReplyMock : sendResendThreadedReplyMock;
    expect(outbound).toHaveBeenCalledWith(expect.objectContaining({ to: ["one@example.com", "two@example.com"], cc: ["cc@example.com"], bcc: ["bcc@example.com"] }));
  });
  it("does not send after recipients are explicitly cleared", async () => {
    setupConnectorMock(resendConnectorRow); setupSuccessfulSendRpc({ ...sendClaimRow, to_emails: [], to_email: "" });
    const { sendEmailDraft } = await import("./email-drafts"); await expect(sendEmailDraft("user-1", "draft-1")).rejects.toThrow("To recipient is required");
    expect(sendResendThreadedReplyMock).not.toHaveBeenCalled();
  });

  it("rejects stale approval revisions before running the model", async () => {
    fromMock.mockImplementation(() =>
      makeChain({
        maybeSingle: {
          id: "draft-1",
          state: "draft",
          updated_at: "2026-09-23T02:00:00Z",
        },
      }),
    );
    const { generateDraftForEmailMessage } = await import("./email-drafts");
    await expect(
      generateDraftForEmailMessage("user-1", "message-1", {
        expectedUpdatedAt: "2026-09-23T01:00:00Z",
        revisionFeedback: "Please shorten",
      }),
    ).rejects.toThrow("Draft changed");
    expect(runtimeRunMock).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
    fromMock.mockReset();
    rpcMock.mockReset();
    runtimeRunMock.mockReset();
    recordDraftFailureEventMock.mockReset();
    storeWorkingMemoryWritesMock.mockReset();
    sendResendThreadedReplyMock.mockReset();
    sendThreadedReplyMock.mockReset();
    sendGmailApiMessageMock.mockReset();
    storageFromMock.mockReset();
    delete process.env.ALBARQUE_DRAFT_FAIL_CLOSED;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each(["busy", "disconnected", "missing", "paused"])("releases a claimed account draft when the mailbox is %s before provider contact", async failure => {
    const previous=process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;
    process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL="true";
    const accountId="00000000-0000-4000-8000-000000000010";
    const account={id:accountId,user_id:"user-1",email:sendClaimRow.from_email,provider:"gmail",transport:"gmail_api",enabled:failure !== "paused",status:failure === "disconnected" ? "disconnected" : "connected",generation:1,encrypted_credentials:'encrypted-'+JSON.stringify({accessToken:"fake-token",expiresAt:Date.now()+600000})};
    fromMock.mockImplementation((table:string)=>table === "email_accounts" ? makeChain({maybeSingle:failure === "missing" ? null : account}) : table === "email_drafts" ? makeChain({single:{account_id:accountId},maybeSingle:{id:"draft-1",state:"sending",account_id:accountId}}) : makeChain());
    setupSuccessfulSendRpc();
    const defaultRpc=rpcMock.getMockImplementation()!;
    rpcMock.mockImplementation((name:string,args:Row)=>name === "om_claim_mail_account" ? Promise.resolve({data:[],error:null}) : defaultRpc(name,args));
    try {
      const {sendEmailDraft}=await import("./email-drafts");
      await expect(sendEmailDraft("user-1","draft-1")).rejects.toThrow();
      expect(rpcMock).toHaveBeenCalledWith("om_fail_email_draft_send",expect.objectContaining({p_attempt_id:"attempt-1"}));
      expect(sendGmailApiMessageMock).not.toHaveBeenCalled();
      expect(sendThreadedReplyMock).not.toHaveBeenCalled();
      expect(sendResendThreadedReplyMock).not.toHaveBeenCalled();
    } finally {if(previous===undefined)delete process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;else process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL=previous;}
  });

  it("finalizes the account-specific send even if mailbox lease cleanup fails", async () => {
    const previous=process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;
    process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL="true";
    const accountId="00000000-0000-4000-8000-000000000010";
    const account={id:accountId,user_id:"user-1",email:sendClaimRow.from_email,provider:"gmail",transport:"gmail_api",status:"connected",generation:1,encrypted_credentials:'encrypted-'+JSON.stringify({accessToken:"fake-token",expiresAt:Date.now()+600000})};
    let reads=0;
    fromMock.mockImplementation((table:string)=>table === "email_accounts" ? (++reads<=4 ? makeChain({maybeSingle:account}) : makeChain({error:{message:"temporary cleanup outage"}})) : table === "email_drafts" ? makeChain({single:{account_id:accountId},maybeSingle:{id:"draft-1",state:"sending",account_id:accountId}}) : makeChain());
    setupSuccessfulSendRpc();const defaultRpc=rpcMock.getMockImplementation()!;
    rpcMock.mockImplementation((name:string,args:Row)=>name === "om_claim_mail_account" ? Promise.resolve({data:[{...account,lease_id:args.p_lease_id}],error:null}) : defaultRpc(name,args));
    sendGmailApiMessageMock.mockResolvedValue("same-native-id");
    try{
      const {sendEmailDraft}=await import("./email-drafts");await sendEmailDraft("user-1","draft-1");
      expect(sendGmailApiMessageMock).toHaveBeenCalledWith(expect.objectContaining({accessToken:"fake-token",from:sendClaimRow.from_email}));
      expect(rpcMock).toHaveBeenCalledWith("om_finalize_email_draft_send",expect.objectContaining({p_provider_message_id:`account:${accountId}:same-native-id`}));
      expect(rpcMock.mock.calls.some(([name])=>name === "om_fail_email_draft_send")).toBe(false);
      expect(sendThreadedReplyMock).not.toHaveBeenCalled();expect(sendResendThreadedReplyMock).not.toHaveBeenCalled();
    } finally {if(previous===undefined)delete process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL;else process.env.ALBARQUE_MULTI_ACCOUNT_EMAIL=previous;}
  });

  it("lists sent Inbox replies in the Sent mailbox", async () => {
    const sentReply = {
      id: "reply-sent",
      provider: "gmail",
      draft_kind: "reply",
      from_email: "creator@gmail.com",
      to_email: "recipient@example.com",
      cc_emails: [],
      bcc_emails: [],
      reply_mode: "reply_all",
      subject: "Reply subject",
      summary: "A sent reply",
      suggested_reply: "Thank you.",
      action_items: [],
      state: "sent",
      sent_message_id: "smtp-message-id",
      send_method: "smtp",
      updated_at: "2026-08-05T06:09:19.000Z",
      email_messages: messageRow
    };

    const sentMailboxQuery = makeChain({ array: [sentReply] });
    fromMock.mockImplementation((table: string) => table === "email_drafts"
      ? sentMailboxQuery
      : makeChain({ array: [] })
    );

    const { listEmailMailboxDrafts } = await import("./email-drafts");
    await expect(listEmailMailboxDrafts("user-1", "sent")).resolves.toMatchObject([
      { id: "reply-sent", draftKind: "reply", state: "sent", sendMethod: "smtp" }
    ]);
    expect(sentMailboxQuery.eq).toHaveBeenCalledWith("user_id", "user-1");
    expect(sentMailboxQuery.eq).not.toHaveBeenCalledWith("draft_kind", "new");
    expect(sentMailboxQuery.in).toHaveBeenCalledWith("state", ["sent", "delivered", "delivery_unknown"]);
  });

  it("merges mail sent from another app into the Sent mailbox without duplicating Albarque sends", async () => {
    const sentReply = { id: "reply-sent", provider: "gmail", draft_kind: "reply", from_email: "creator@gmail.com", to_email: "recipient@example.com", cc_emails: [], bcc_emails: [], subject: "Reply subject", summary: "", suggested_reply: "Thanks.", action_items: [], state: "sent", sent_message_id: "smtp-message-id", send_method: "smtp", updated_at: "2026-08-05T06:09:19.000Z", email_messages: messageRow };
    const outgoing = [
      { id: "external-new", provider: "gmail", sender: "creator@gmail.com", recipients: ["a@example.com"], cc: [], bcc: [], subject: "From Gmail", text_body: "Hi", received_at: "2026-08-06T00:00:00.000Z", message_id: "<external@mail.gmail.com>", triage_disposition: "inbox", triage_queue: "done" },
      { id: "albarque-copy", provider: "gmail", sender: "creator@gmail.com", recipients: ["recipient@example.com"], cc: [], bcc: [], subject: "Reply subject", text_body: "Thanks.", received_at: "2026-08-05T06:09:20.000Z", message_id: "<smtp-message-id>", triage_disposition: "inbox", triage_queue: "done" },
      { id: "external-old", provider: "gmail", sender: "creator@gmail.com", recipients: ["b@example.com"], cc: [], bcc: [], subject: "Older", text_body: "Old", received_at: "2026-08-01T00:00:00.000Z", message_id: "<older@mail.gmail.com>", triage_disposition: "inbox", triage_queue: "done" },
    ];
    const outgoingQuery = makeChain({ array: outgoing });
    fromMock.mockImplementation((table: string) => table === "email_drafts" ? makeChain({ array: [sentReply] }) : table === "email_messages" ? outgoingQuery : makeChain({ array: [] }));

    const { listEmailMailboxDrafts } = await import("./email-drafts");
    const items = await listEmailMailboxDrafts("user-1", "sent");
    expect(items.map(item => [item.id, item.origin])).toEqual([
      ["mailbox-sent:external-new", "mailbox"],
      ["reply-sent", undefined],
      ["mailbox-sent:external-old", "mailbox"],
    ]);
    expect(outgoingQuery.eq).toHaveBeenCalledWith("user_id", "user-1");
    expect(outgoingQuery.eq).toHaveBeenCalledWith("direction", "outgoing");
  });

  it("keeps Albarque sends in the Sent mailbox when synced sent mail cannot be read", async () => {
    const sentReply = { id: "reply-sent", provider: "gmail", draft_kind: "reply", from_email: "creator@gmail.com", to_email: "recipient@example.com", cc_emails: [], bcc_emails: [], subject: "Reply subject", summary: "", suggested_reply: "Thanks.", action_items: [], state: "sent", send_method: "smtp", updated_at: "2026-08-05T06:09:19.000Z", email_messages: messageRow };
    fromMock.mockImplementation((table: string) => table === "email_drafts" ? makeChain({ array: [sentReply] }) : table === "email_messages" ? makeChain({ error: { message: "replica unavailable" } }) : makeChain({ array: [] }));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { listEmailMailboxDrafts } = await import("./email-drafts");
      await expect(listEmailMailboxDrafts("user-1", "sent")).resolves.toMatchObject([{ id: "reply-sent" }]);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("[mailbox-sent]"), "replica unavailable");
    } finally { errorSpy.mockRestore(); }
  });

  it("does not read synced sent mail for the Drafts mailbox", async () => {
    fromMock.mockImplementation(() => makeChain({ array: [] }));
    const { listEmailMailboxDrafts } = await import("./email-drafts");
    await listEmailMailboxDrafts("user-1", "drafts");
    expect(fromMock).not.toHaveBeenCalledWith("email_messages");
  });

  it("lists active reply, forward, and standalone drafts in the Drafts mailbox", async () => {
    const draftMailboxQuery = makeChain({
      array: [
        {
          id: "reply-draft",
          provider: "gmail",
          draft_kind: "reply",
          from_email: "creator@gmail.com",
          to_email: "recipient@example.com",
          cc_emails: [],
          bcc_emails: [],
          subject: "Reply subject",
          summary: "Reply draft",
          suggested_reply: "Thank you.",
          action_items: [],
          state: "draft",
          updated_at: "2026-08-11T00:00:00.000Z",
          email_messages: messageRow,
        },
        {
          id: "forward-draft",
          provider: "gmail",
          draft_kind: "forward",
          from_email: "creator@gmail.com",
          to_email: "recipient@example.com",
          cc_emails: [],
          bcc_emails: [],
          subject: "Forward subject",
          summary: "Forward draft",
          suggested_reply: "Forwarded message",
          action_items: [],
          state: "draft",
          updated_at: "2026-08-11T00:00:00.000Z",
          email_messages: messageRow,
        },
        {
          id: "new-draft",
          provider: "gmail",
          draft_kind: "new",
          from_email: "creator@gmail.com",
          to_email: "recipient@example.com",
          cc_emails: [],
          bcc_emails: [],
          subject: "New subject",
          summary: "New email",
          suggested_reply: "Hello.",
          action_items: [],
          state: "draft",
          updated_at: "2026-08-11T00:00:00.000Z",
          email_messages: null,
        },
      ],
    });
    fromMock.mockImplementation((table: string) =>
      table === "email_drafts" ? draftMailboxQuery : makeChain({ array: [] }),
    );

    const { listEmailMailboxDrafts } = await import("./email-drafts");
    await expect(listEmailMailboxDrafts("user-1", "drafts")).resolves.toMatchObject([
      { id: "reply-draft", draftKind: "reply" },
      { id: "forward-draft", draftKind: "forward" },
      { id: "new-draft", draftKind: "new" },
    ]);
    expect(draftMailboxQuery.eq).not.toHaveBeenCalledWith("draft_kind", "new");
    expect(draftMailboxQuery.in).toHaveBeenCalledWith("state", [
      "draft",
      "failed",
      "bounced",
      "complained",
      "delivery_unknown",
    ]);
  });


  it("lists sent forwards in the Sent mailbox", async () => {
    const sentForward = {
      id: "forward-sent",
      provider: "gmail",
      draft_kind: "forward",
      from_email: "creator@gmail.com",
      to_email: "recipient@example.com",
      cc_emails: [],
      bcc_emails: [],
      reply_mode: "sender_only",
      subject: "Fwd: Application procedure",
      summary: "Forward message",
      suggested_reply: "---------- Forwarded message ---------",
      action_items: [],
      state: "sent",
      sent_message_id: "smtp-forward-id",
      send_method: "smtp",
      updated_at: "2026-08-10T00:00:00.000Z",
      email_messages: messageRow
    };
    fromMock.mockImplementation((table: string) => table === "email_drafts"
      ? makeChain({ array: [sentForward] })
      : makeChain({ array: [] })
    );

    const { listEmailMailboxDrafts } = await import("./email-drafts");
    await expect(listEmailMailboxDrafts("user-1", "sent")).resolves.toMatchObject([
      { id: "forward-sent", draftKind: "forward", state: "sent", sendMethod: "smtp" }
    ]);
  });

  it("maps user triage override commands to explicit correction patches", async () => {
    const { patchForEmailMessageCommand } = await import("./email-commands");

    expect(patchForEmailMessageCommand("mark_fyi")).toEqual({
      disposition: "inbox",
      queue: "fyi",
      priority: "low",
      flags: [],
      dueAt: null,
      reason: "User moved the email to FYI."
    });
    expect(patchForEmailMessageCommand("mark_suggestions")).toEqual({
      disposition: "inbox",
      queue: "to_do",
      priority: "medium",
      reason: "User moved the email to Suggestions."
    });
    expect(patchForEmailMessageCommand("mark_important")).toEqual({
      disposition: "inbox",
      queue: "review",
      priority: "medium",
      reason: "User moved the email to Important."
    });
    expect(patchForEmailMessageCommand("mark_waiting")).toEqual({
      queue: "waiting",
      reason: "User marked the email as waiting on someone else."
    });
    expect(patchForEmailMessageCommand("restore")).toEqual({
      disposition: "inbox",
      queue: "review",
      priority: "medium",
      reason: "User returned the email to Important."
    });
  });

  it("retries the processing handoff for an already-saved inbound email after queue failure",async()=>{
    const route={user_id:"user-1",route_key:"rte_queue_retry",agent_email:"om-queue@example.com"};
    const saved={id:"saved-message",direction:"incoming",classifier_source:"fallback",triage_decision_evidence:{needsLlmConfirmation:true}};
    const messageChain=makeChain({maybeSingle:saved});const unavailable=makeChain({error:{message:"queue temporarily unavailable"}});const available=makeChain();let healthy=false;
    fromMock.mockImplementation((table:string)=>table==="email_routes"?makeChain({maybeSingle:route}):table==="email_messages"?messageChain:table==="email_triage_jobs"?(healthy?available:unavailable):makeChain());
    const {routeInboundEmail}=await import("./email-inbound-routing");
    const event={resendEmailId:"retry-fixture",messageId:"fixture@example.test",routeKey:route.route_key,from:"sender@example.com",to:[route.agent_email],cc:[],bcc:[],subject:"Pending review",text:"Please review",references:[],receivedAt:"2026-11-01T00:00:00Z",attachments:[]};
    await expect(routeInboundEmail(event)).rejects.toMatchObject({retryable:true});healthy=true;
    await expect(routeInboundEmail(event)).resolves.toEqual({routed:true,duplicate:true});
    expect(messageChain.insert).not.toHaveBeenCalled();expect(unavailable.insert).toHaveBeenCalledTimes(1);expect(available.insert).toHaveBeenCalledWith(expect.objectContaining({message_id:"saved-message",status:"pending"}));
  });

  it("queues ordinary inbound review after applying a priority-only organization rule", async () => {
    const route = { user_id: "user-1", route_key: "rte_priority_fixture", agent_email: "priority@example.com" };
    const message = { ...messageRow, classifier_source: "fallback", triage_queue: "review", triage_priority: "medium", triage_disposition: "inbox" };
    const matching = { ...message, subject: "Please review my proposal" };
    const messages = makeChain({ single: matching, maybeSingle: null });
    const jobs = makeChain();
    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") return makeChain({ maybeSingle: route });
      if (table === "email_messages") return messages;
      if (table === "email_triage_jobs") return jobs;
      if (table === "email_organization_triage_rules") return makeChain({ array: [{
        id: "org-priority", status: "active", organization_scope: "default",
        target_workflow_view: null, target_priority: "high", source: "manual", intent: "Raise priority"
      }] });
      if (table === "email_organization_triage_rule_conditions") return makeChain({ array: [{
        rule_id: "org-priority", group_index: 0, condition_index: 0, match_type: "subject_contains", match_value: "proposal"
      }] });
      return makeChain({ array: [] });
    });
    rpcMock.mockImplementation(async (name: string) => name === "om_apply_email_organization_triage_rules"
      ? { data: { ...matching, triage_priority: "high" }, error: null }
      : { data: null, error: null });
    const { routeInboundEmail } = await import("./email-inbound-routing");

    await expect(routeInboundEmail({
      routeKey: route.route_key, resendEmailId: "priority-fixture", from: "sender@example.com",
      to: [route.agent_email], cc: [], bcc: [], subject: matching.subject,
      text: "Can you review my proposal and reply?", references: [], messageId: "<priority@example.com>",
      receivedAt: "2026-11-14T00:00:00Z", attachments: []
    })).resolves.toMatchObject({ routed: true, duplicate: false });

    expect(rpcMock).toHaveBeenCalledWith("om_apply_email_organization_triage_rules", expect.objectContaining({ p_queue: null, p_priority: "high" }));
    expect(jobs.insert).toHaveBeenCalledWith(expect.objectContaining({ message_id: message.id, status: "pending" }));
  });

  it("recovers a duplicate inbound insert race through the canonical message", async () => {
    const routeRow = {
      user_id: "user-1",
      route_key: "rte_duplicate_race",
      agent_email: "om-rte_duplicate_race@albarque.com",
      forwarding_verified: true,
      verification_token: null
    };
    const existingMessageId = "00000000-0000-4000-8000-000000000099";
    let emailMessageCalls = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") return makeChain({ maybeSingle: routeRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      if (table === "email_messages") {
        emailMessageCalls += 1;
        if (emailMessageCalls === 1) return makeChain({ maybeSingle: null });
        if (emailMessageCalls === 2) return makeChain({
          single: null,
          error: {
            code: "23505",
            message: "duplicate key value violates unique constraint email_messages_user_id_resend_email_id_key"
          }
        });
        return makeChain({ maybeSingle: { id: existingMessageId } });
      }
      return makeChain();
    });

    const { routeInboundEmail } = await import("./email-inbound-routing");
    await expect(routeInboundEmail({
      resendEmailId: "gmail:race-1",
      routeKey: routeRow.route_key,
      from: "Sender <sender@example.com>",
      to: [routeRow.agent_email],
      cc: [],
      bcc: [],
      subject: "Overlapping Gmail delivery",
      text: "A competing push is importing this message.",
      messageId: "race-1@example.com",
      references: [],
      receivedAt: "2026-08-05T00:00:00.000Z",
      attachments: []
    })).resolves.toEqual({ routed: true, duplicate: true });
    expect(emailMessageCalls).toBe(3);
  });

  it("uses the byte fingerprint when a replayed inbound message stores its attachment", async () => {
    const routeRow = {
      user_id: "user-1",
      route_key: "rte_duplicate_attachment",
      agent_email: "om-rte_duplicate_attachment@albarque.com",
      forwarding_verified: true,
      verification_token: null
    };
    const attachmentChain = makeChain();
    storageFromMock.mockReturnValue({ upload: vi.fn().mockResolvedValue({ error: null }) });
    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") return makeChain({ maybeSingle: routeRow });
      if (table === "email_messages") return makeChain({ maybeSingle: { id: "00000000-0000-4000-8000-000000000098" } });
      if (table === "email_attachments") return attachmentChain;
      return makeChain();
    });

    const { routeInboundEmail } = await import("./email-inbound-routing");
    await expect(routeInboundEmail({
      resendEmailId: "gmail:duplicate-attachment",
      routeKey: routeRow.route_key,
      from: "Sender <sender@example.com>",
      to: [routeRow.agent_email],
      cc: [],
      bcc: [],
      subject: "Replayed Gmail attachment",
      text: "One photo.",
      messageId: "duplicate-attachment@example.com",
      references: [],
      receivedAt: "2026-08-05T00:00:00.000Z",
      attachments: [{ id: "gmail-attachment-1", filename: "photo.jpg", contentType: "image/jpeg", size: 375_000 }]
    }, { attachmentBytesById: new Map([["gmail-attachment-1", Buffer.from("image")]]) })).resolves.toEqual({ routed: true, duplicate: true });

    expect(attachmentChain.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({
        provider_attachment_id: "gmail-attachment-1",
        content_sha256: "6105d6cc76af400325e94d588ce511be5bfdbb73b437dc51eca43917d7a43e3d"
      })],
      { onConflict: "user_id,message_id,content_sha256", ignoreDuplicates: true }
    );
  });

	  it("enqueues LLM confirmation for deterministic broadcast mail after explicit rules", async () => {
    const messageInserts: Row[] = [];
    const messageUpdates: Row[] = [];
    const triageJobInserts: Row[] = [];
    const onTriageJobEnqueued = vi.fn();
    const routeRow = {
      user_id: "user-1",
      route_key: "rte_test_broadcast",
      agent_email: "om-rte_test_broadcast@albarque.com",
      forwarding_verified: true,
      verification_token: "route-token"
    };
    const settingsRow = {
      user_id: "user-1",
      onboarding_complete: true,
      bootstrap_step: null,
      bootstrap_answers: null,
      identity_note_id: null,
      soul_note_id: null,
      agents_note_id: null,
      locale_preference: null,
      chat_messages: []
    };
    const broadcastMessageRow = {
      ...messageRow,
      id: "message-broadcast",
      user_id: "user-1",
      route_key: routeRow.route_key,
      sender: "news@mail.dazn.com",
      normalized_from_email: "news@mail.dazn.com",
      subject: "⚽森保JAPAN史上最大の決戦の結末は...！？",
      text_body: "DAZN Half price offer. Japan highlight and subscription offer. Manage your preferences.",
      triage_queue: "fyi",
      triage_priority: "low",
      triage_disposition: "inbox",
      triage_flags: [],
      triage_reason: "Broadcast email with no personal action request. Routed to FYI by deterministic fallback triage.",
      triage_summary: "⚽森保JAPAN史上最大の決戦の結末は...！？",
      triage_suggested_action: "Review when convenient.",
      triage_due_at: null,
      triage_confidence: null,
      list_id: null,
      list_unsubscribe: null,
      bulk_indicators: [],
      forwarding_source: "automatic_forward",
      classifier_source: "fallback",
      llm_called: false,
      matched_rule_id: null,
      triage_decision_evidence: {}
    };
    let messageCalls = 0;

    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") return makeChain({ maybeSingle: routeRow });
      if (table === "workspace_settings") return makeChain({ maybeSingle: settingsRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      if (table === "email_messages") {
        messageCalls += 1;
        if (messageCalls === 1) return makeChain({ maybeSingle: null });
        if (messageCalls === 2) return makeChain({ single: broadcastMessageRow, onInsert: (row) => messageInserts.push(row) });
        if (messageCalls === 3) return makeChain({ single: broadcastMessageRow });
        return makeChain({ single: broadcastMessageRow, onUpdate: (row) => messageUpdates.push(row) });
      }
      if (table === "email_triage_rules") return makeChain({ array: [] });
      if (table === "email_triage_jobs") return makeChain({ onInsert: (row) => triageJobInserts.push(row) });
      return makeChain();
	  });

    const { routeInboundEmail } = await import("./email-inbound-routing");
    await expect(routeInboundEmail({
      resendEmailId: "resend-broadcast",
      routeKey: routeRow.route_key,
      from: "news@mail.dazn.com",
      to: [routeRow.agent_email],
      cc: [],
      bcc: [],
      subject: "⚽森保JAPAN史上最大の決戦の結末は...！？",
      text: "DAZN Half price offer. Japan highlight and subscription offer. Manage your preferences.",
      messageId: "<dazn-broadcast@example.com>",
      references: [],
      receivedAt: "2026-06-30T04:46:00.000Z",
      attachments: [],
      forwardingSource: "automatic_forward"
    }, { onTriageJobEnqueued })).resolves.toEqual({ routed: true, duplicate: false });

    expect(messageInserts[0]).toMatchObject({
      triage_queue: "fyi",
      triage_priority: "low",
      triage_disposition: "inbox",
      triage_flags: [],
      llm_called: false,
      triage_decision_evidence: expect.objectContaining({
        fallbackSignals: expect.arrayContaining([
          expect.stringContaining("promotion_or_campaign")
        ]),
        needsLlmConfirmation: true
      })
    });
    expect(messageUpdates).toEqual([]);
    expect(triageJobInserts).toHaveLength(1);
    expect(onTriageJobEnqueued).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1"
    }));
	  });

	  it.each([false, true])("keeps ambiguous direct human mail visible and preserves baseline writes (shadow=%s)", async shadow => {
      vi.stubEnv("ALBARQUE_FREE_TRIAGE_SHADOW", shadow ? "true" : "false");
      const { getAiCapabilities } = await import("./ai-capabilities");
      const planSpy = vi.mocked(getAiCapabilities);
      planSpy.mockClear();
      if (shadow) planSpy.mockResolvedValueOnce({
        permitted: false, available: false, runtimeAvailable: true, reason: "upgrade_required",
        plan: { tier: "free", source: "free", status: "expired", trialEndsAt: null },
      });
      const observation = vi.spyOn(console, "info").mockImplementation(() => undefined);
	    const messageInserts: Row[] = [];
	    const triageJobInserts: Row[] = [];
	    const onTriageJobEnqueued = vi.fn();
	    const routeRow = {
	      user_id: "user-1",
	      route_key: "rte_test_low_confidence",
	      agent_email: "om-rte_test_low_confidence@albarque.com",
	      forwarding_verified: true,
	      verification_token: "route-token"
	    };
	    const settingsRow = {
	      user_id: "user-1",
	      onboarding_complete: true,
	      bootstrap_step: null,
	      bootstrap_answers: null,
	      identity_note_id: null,
	      soul_note_id: null,
	      agents_note_id: null,
	      locale_preference: null,
	      chat_messages: []
	    };
	    const lowConfidenceMessageRow = {
	      ...messageRow,
	      id: "message-low-confidence",
	      user_id: "user-1",
	      route_key: routeRow.route_key,
	      sender: "Wen <linwen@gmail.com>",
	      normalized_from_email: "linwen@gmail.com",
	      subject: "hi",
	      text_body: "hi",
	      triage_queue: "review",
	      triage_priority: "medium",
	      triage_disposition: "inbox",
	      triage_flags: [],
	      triage_reason: "Deterministic fallback triage.",
	      triage_summary: "hi",
	      triage_suggested_action: "Review when convenient.",
	      triage_due_at: null,
	      triage_confidence: null,
	      list_id: null,
	      list_unsubscribe: null,
	      bulk_indicators: [],
	      forwarding_source: "automatic_forward",
	      classifier_source: "fallback",
	      llm_called: false,
	      matched_rule_id: null,
	      triage_decision_evidence: {}
	    };
	    let messageCalls = 0;

	    fromMock.mockImplementation((table: string) => {
	      if (table === "email_routes") return makeChain({ maybeSingle: routeRow });
	      if (table === "workspace_settings") return makeChain({ maybeSingle: settingsRow });
	      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
	      if (table === "email_messages") {
	        messageCalls += 1;
	        if (messageCalls === 1) return makeChain({ maybeSingle: null });
	        if (messageCalls === 2) return makeChain({ single: lowConfidenceMessageRow, onInsert: (row) => messageInserts.push(row) });
	        if (messageCalls === 3) return makeChain({ single: lowConfidenceMessageRow });
	        return makeChain({ single: lowConfidenceMessageRow });
	      }
	      if (table === "email_triage_rules") return makeChain({ array: [] });
	      if (table === "email_triage_jobs") return makeChain({ onInsert: (row) => triageJobInserts.push(row) });
	      return makeChain();
	    });

	    const { routeInboundEmail } = await import("./email-inbound-routing");
	    await expect(routeInboundEmail({
	      resendEmailId: "resend-low-confidence",
	      routeKey: routeRow.route_key,
	      from: "Wen <linwen@gmail.com>",
	      to: [routeRow.agent_email],
	      cc: [],
	      bcc: [],
	      subject: "hi",
	      text: "hi",
	      messageId: "<low-confidence@example.com>",
	      references: [],
	      receivedAt: "2026-07-01T20:33:00.000Z",
	      attachments: [],
	      forwardingSource: "automatic_forward"
	    }, { onTriageJobEnqueued })).resolves.toEqual({ routed: true, duplicate: false });

	    expect(messageInserts[0]).toMatchObject({
	      triage_queue: "review",
	      triage_priority: "medium",
	      triage_disposition: "inbox",
	      llm_called: false,
	      triage_decision_evidence: expect.objectContaining({
	        reason: "Deterministic fallback triage."
	      })
	    });
	    expect(triageJobInserts).toHaveLength(1);
	    expect(triageJobInserts[0]).toMatchObject({
	      user_id: "user-1",
	      message_id: "message-low-confidence",
	      reason: "inbound"
	    });
	    expect(onTriageJobEnqueued).toHaveBeenCalledWith({
	      userId: "user-1",
	      messageId: "message-low-confidence"
	    });
      expect(observation.mock.calls.filter(([tag]) => tag === "[free-newsletter-shadow]")).toEqual(
        shadow ? [["[free-newsletter-shadow]", { version: 7, baselineQueue: "review",
          recommendation: "keep_in_inbox", reason: "provider_or_user_placement" }]] : [],
      );
      expect(runtimeRunMock).not.toHaveBeenCalled();
      observation.mockRestore();
	  });

  it("recommends FYI for an authenticated Free newsletter while saving the same review placement", async () => {
    vi.stubEnv("ALBARQUE_FREE_TRIAGE_SHADOW", "true");
    vi.stubEnv("ALBARQUE_INBOX_TRIAGE_MODE", "evidence");
    const { getAiCapabilities } = await import("./ai-capabilities");
    vi.mocked(getAiCapabilities).mockResolvedValueOnce({
      permitted: false, available: false, runtimeAvailable: true, reason: "upgrade_required",
      plan: { tier: "free", source: "free", status: "expired", trialEndsAt: null },
    });
    const { mailingListHeaders } = await import("./mailing-list-headers");
    const proof = mailingListHeaders([
      { name: "From", value: "News desk <news@example.com>" },
      { name: "Subject", value: "Weekly newsletter" },
      { name: "List-ID", value: "<weekly.example.com>" },
      { name: "List-Unsubscribe", value: "<https://example.com/leave>" },
      { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" },
      { name: "Authentication-Results", value: "mx.google.com; dkim=pass header.d=example.com header.s=mail header.b=abcd1234" },
      { name: "DKIM-Signature", value: "v=1; d=example.com; s=mail; h=from:subject:list-id:list-unsubscribe:list-unsubscribe-post; b=abcd1234TEST" },
    ], "gmail_api", true);
    const row = { ...messageRow, triage_queue: "review", triage_disposition: "inbox" };
    const inserts: Row[] = [], updates: Row[] = [];
    let reads = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") return makeChain({ maybeSingle: {
        user_id: row.user_id, route_key: row.route_key, agent_email: row.recipients[0],
        forwarding_verified: true,
      } });
      if (table === "email_messages") return ++reads === 1 ? makeChain() : makeChain({
        single: row, maybeSingle: row, onInsert: value => inserts.push(value), onUpdate: value => updates.push(value),
      });
      return makeChain();
    });
    rpcMock.mockImplementation((name: string) => name === "om_email_conversation_snapshot" ? {
      data: { complete: true, messages: [{ ...row, direction: "incoming" }] }, error: null,
    } : { data: null, error: null });
    const observation = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const { routeInboundEmail } = await import("./email-inbound-routing");
      await expect(routeInboundEmail({
        resendEmailId: "gmail:news", routeKey: row.route_key, from: "News desk <news@example.com>",
        to: row.recipients, cc: [], bcc: [], direction: "incoming",
        subject: "Weekly newsletter", text: "A collection of essays about spring gardens.",
        messageId: "<news@example.com>", references: [], attachments: [], receivedAt: row.received_at,
        gmailLabels: ["INBOX", "CATEGORY_PROMOTIONS"], gmailMessageId: "news", gmailThreadId: "thread",
        listId: proof.listId!, listUnsubscribe: proof.unsubscribe!, hasOriginalPlainText: true,
        hasSignedNewsletterHeaders: proof.signedNewsletterSender,
      })).resolves.toEqual({ routed: true, duplicate: false });
      expect(observation).toHaveBeenCalledWith("[free-newsletter-shadow]", {
        version: 7, baselineQueue: "review", recommendation: "fyi", reason: "verified_editorial_newsletter",
      });
      expect(inserts).toEqual([expect.objectContaining({ triage_queue: "review", triage_disposition: "inbox", llm_called: false })]);
      expect(updates).toEqual([]);
      expect(runtimeRunMock).not.toHaveBeenCalled();
    } finally {
      observation.mockRestore();
    }
  });

  it("repairs stored ISO-2022-JP email bodies and refreshes card previews", async () => {
    const updates: Row[] = [];
    const garbledMessage = {
      id: "message-garbled",
      subject: "Card notice",
      text_body: "\x1b$B$\"\x1b(B https://tracking.example.com/click",
      html_body: null
    };

    fromMock.mockImplementation((table: string) => {
      if (table === "email_messages") {
        return makeChain({
          array: [garbledMessage],
          onUpdate: (row) => updates.push(row)
        });
      }
      return makeChain();
    });

    const { repairEncodedEmailMessageBodies } = await import("./email-inbox-projection");
    const result = await repairEncodedEmailMessageBodies("user-1");

    expect(result).toEqual({
      scanned: 1,
      repaired: 1,
      messageIds: ["message-garbled"]
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      text_body: "あ https://tracking.example.com/click",
      html_body: null,
      card_preview: "あ [link hidden]",
      card_content_flags: ["tracking_links_hidden"],
      card_updated_at: expect.any(String)
    });
  });

  it("records draft-generation failures against the internal email message id once", async () => {
    runtimeRunMock.mockResolvedValue({
      reply: "No draft",
      citations: [],
      proposedMutations: []
    });
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") return makeChain({ maybeSingle: null });
      if (table === "email_messages") return makeChain({ single: messageRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { DraftingUnavailableError } = await import("./email-config");
      const { generateDraftForEmailMessage } = await import("./email-drafts");
    await expect(
      generateDraftForEmailMessage("user-1", messageRow.id, "keep it short")
    ).rejects.toBeInstanceOf(DraftingUnavailableError);

    expect(recordDraftFailureEventMock).toHaveBeenCalledTimes(1);
    expect(recordDraftFailureEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        messageId: messageRow.id,
        stage: "draft_generation"
      })
    );
    expect(recordDraftFailureEventMock.mock.calls[0]?.[0]).not.toMatchObject({
      messageId: messageRow.message_id
    });
  });

  it("updates an existing manual draft instead of inserting a duplicate", async () => {
    const updates: Row[] = [];
    const inserts: Row[] = [];
    let draftCall = 0;
    let replyLookup: Record<string, unknown> | undefined;

    fromMock.mockImplementation((table: string) => {
      if (table === "email_messages") return makeChain({ maybeSingle: messageRow });
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) {
          replyLookup = makeChain({ maybeSingle: { id: "draft-existing", state: "draft" } });
          return replyLookup;
        }
        const chain = makeChain({
          onUpdate: (row) => updates.push(row),
          onInsert: (row) => inserts.push(row)
        });
        chain.single = vi.fn(() => ({
          data: {
            id: "draft-existing",
            ...updates[0],
            user_id: "user-1",
            message_id: messageRow.id,
            email_messages: messageRow
          },
          error: null
        }));
        return chain;
      }
      return makeChain();
    });

    const { savePendingEmailDraftFromManual } = await import("./email-drafts");
    const draft = await savePendingEmailDraftFromManual({
      userId: "user-1",
      messageId: messageRow.id,
      suggestedReply: "Manual reply text.",
      connectorFromEmail: "creator@gmail.com",
      provider: "gmail"
    });

    expect(draft.id).toBe("draft-existing");
    expect(draft.suggestedReply).toBe("Manual reply text.");
    expect(updates).toHaveLength(1);
    expect(await readStoredDraft(updates[0])).toMatchObject({
      suggested_reply: "Manual reply text.",
      state: "draft",
      last_error: null,
      sent_message_id: null,
      send_method: null
    });
    expect(inserts).toEqual([]);
    expect(replyLookup?.eq).toHaveBeenCalledWith("draft_kind", "reply");
  });

  it("updates the newest active generated draft by id and clears stale send metadata", async () => {
    const updates: Row[] = [];
    let draftCall = 0;
    runtimeRunMock.mockResolvedValue({
      emailDraft: {
        summary: "AI summary",
        suggestedReply: "AI reply text.\n\nBest,\nSora",
        actionItems: ["Send the reply."]
      },
      citations: [],
      proposedMutations: [],
      memoryWrites: []
    });

    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) {
          return makeChain({
            maybeSingle: {
              id: "draft-active",
              state: "failed",
              email_messages: messageRow
            }
          });
        }
        const chain = makeChain({
          onUpdate: (row) => updates.push(row)
        });
        chain.single = vi.fn(() => ({
          data: {
            id: "draft-active",
            ...updates[0],
            user_id: "user-1",
            message_id: messageRow.id,
            email_messages: messageRow
          },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: messageRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    const draft = await generateDraftForEmailMessage("user-1", messageRow.id);

    expect(draft.id).toBe("draft-active");
    expect(updates).toHaveLength(1);
    expect(updates[0].summary).toMatch(/^Email draft needs review:/);
    expect(String(updates[0].summary).endsWith("\nAI summary")).toBe(true);
    expect(await readStoredDraft(updates[0])).toMatchObject({
      summary: expect.stringContaining("AI summary"),
      suggested_reply: "Hi Sender,\n\nAI reply text.",
      compose_signature: {closingPhrase:"Best,",signatureName:"creator"},
      state: "draft",
      last_error: null,
      sent_message_id: null,
      send_method: null
    });
  });

  it.each(["new", "revision", "proactive", "ambiguous"] as const)("pins the generated reply sender for %s drafting", async mode => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL","true");
    vi.stubEnv("ALBARQUE_INDEPENDENT_SMTP","true");
    vi.stubEnv("ALBARQUE_ADDITIONAL_EMAIL_PROVIDERS","true");
    const {encryptSecret} = await import("./secret-crypto");
    const mailbox = {id:"00000000-0000-4000-8000-000000000321", user_id:"user-1",email:"owner@example.invalid",
      provider:"imap", transport:"imap_smtp", status:"connected", enabled:true, encrypted_credentials:encryptSecret("{}")};
    const profile = {id:"relay",revision:"version",verified_at:"verified",enabled:true};
    const identity = {id:"brand",email:"support@example.invalid",display_name:"Support",profile_id:profile.id,account_id:mailbox.id,
      enabled:true,ownership_verified_at:"verified",accepted_revision:profile.revision,signature:"Support Team",preferred:true};
    const identities = [identity, {...identity,id:"privacy",email:"privacy@example.invalid"}];
    const message = {...messageRow,account_id:mailbox.id,provider:mailbox.provider,recipients:[mailbox.email],original_recipient_hints:
      mode === "ambiguous" ? identities.map(i=>i.email) : [mode === "revision" ? mailbox.email : identity.email]};
    const existing = mode === "revision" ? {id:"draft-active",from_email:identity.email,state:"draft",smtp_identity_id:identity.id,
      smtp_profile_revision:profile.revision,compose_signature:{closingPhrase:"",signatureName:"Saved Signature"}} : null;
    const writes: Row[] = [];
    runtimeRunMock.mockResolvedValue({emailDraft:{summary:"Draft",suggestedReply:mode === "proactive" ? "I will review [Your decision] tomorrow." : "Thank you.",actionItems:[]},citations:[],proposedMutations:[],memoryWrites:[]});
    rpcMock.mockImplementation((name: string,args: Row) => {
      if (name === "om_finish_proactive_draft") { writes.push(args.p_payload as Row); return Promise.resolve({data:[{id:"draft-active",...writes[0]}],error:null}); }
      return Promise.resolve({data:[],error:null});
    });
    fromMock.mockImplementation((table: string) => {
      if (table === "email_messages") return makeChain({single:message});
      if (table === "email_accounts") return makeChain({maybeSingle:mailbox,array:[mailbox]});
      if (table === "email_sending_identities") return makeChain({single:identity,array:identities});
      if (table === "email_smtp_profiles") return makeChain({single:profile,array:[profile]});
      if (table === "email_drafts") {
        const chain = makeChain({maybeSingle:existing,onInsert:row=>writes.push(row),onUpdate:row=>writes.push(row)});
        chain.single=vi.fn(()=>({data:{id:"draft-active",...writes[0]},error:null}));
        return chain;
      }
      return makeChain();
    });
    const {generateDraftForEmailMessage} = await import("./email-drafts");
    const request = generateDraftForEmailMessage("user-1",message.id,mode === "proactive" ? {backgroundJob:{id:"job",token:"lease",deadline:Date.now()+60000}} : "");
    if (mode === "ambiguous") {
      await expect(request).rejects.toThrow("Choose a verified sender");
      expect(runtimeRunMock).not.toHaveBeenCalled();
      expect(writes).toHaveLength(0);
    } else {
      await request;
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({from_email:identity.email,smtp_identity_id:identity.id,smtp_profile_revision:profile.revision,
        compose_signature:{closingPhrase:"",signatureName:mode === "revision" ? "Saved Signature" : identity.signature}});
    }
  });

  it("adds a named greeting to generated drafts and derives the name from the email when the sender has no display name", async () => {
    const inserts: Row[] = [];
    let draftCall = 0;
    runtimeRunMock.mockResolvedValue({
      emailDraft: {
        summary: "AI summary",
        suggestedReply: "Thank you for the details.",
        actionItems: []
      },
      citations: [],
      proposedMutations: [],
      memoryWrites: []
    });
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) return makeChain({ maybeSingle: null });
        const chain = makeChain({ onInsert: (row) => inserts.push(row) });
        chain.single = vi.fn(() => ({
          data: { id: "draft-greeting", ...inserts[0], email_messages: messageRow },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: messageRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    const namedDraft = await generateDraftForEmailMessage("user-1", messageRow.id);
    expect(namedDraft.suggestedReply).toBe("Hi Sender,\n\nThank you for the details.");

    draftCall = 0;
    inserts.length = 0;
    const senderOnlyMessage = { ...messageRow, sender: "sender@example.com" };
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) return makeChain({ maybeSingle: null });
        const chain = makeChain({ onInsert: (row) => inserts.push(row) });
        chain.single = vi.fn(() => ({
          data: { id: "draft-placeholder", ...inserts[0], email_messages: senderOnlyMessage },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: senderOnlyMessage });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const placeholderDraft = await generateDraftForEmailMessage("user-1", messageRow.id);
    expect(placeholderDraft.suggestedReply).toBe("Hi Sender,\n\nThank you for the details.");
  });

  it("uses the current draft and feedback when regenerating an existing reply", async () => {
    const updates: Row[] = [];
    let draftCall = 0;
    runtimeRunMock.mockResolvedValue({
      emailDraft: {
        summary: "Revised summary",
        suggestedReply: "Hi Sender,\n\nThanks — I can meet next week.",
        actionItems: []
      },
      citations: [],
      proposedMutations: [],
      memoryWrites: []
    });
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) {
          return makeChain({
            maybeSingle: { id: "draft-active", state: "draft", to_email: "custom@example.com", to_emails: ["custom@example.com", "second@example.com"], cc_emails: ["cc@example.com"], bcc_emails: ["bcc@example.com"], reply_mode: "custom", suggested_reply: "Hi Sender,\n\nOriginal reply." }
          });
        }
        const chain = makeChain({ onUpdate: (row) => updates.push(row) });
        chain.single = vi.fn(() => ({
          data: { id: "draft-active", ...updates[0], email_messages: messageRow },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: messageRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    const draft = await generateDraftForEmailMessage("user-1", messageRow.id, {
      currentDraft: "Hi Sender,\n\nPlease make this warmer.",
      revisionFeedback: "Make the availability less definite."
    });

    expect(draft.id).toBe("draft-active");
    expect(updates).toHaveLength(1);
    expect(runtimeRunMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userMessage: expect.stringContaining("Revise the supplied current reply draft"),
        inboundEmailEvent: expect.objectContaining({
          text: expect.stringContaining("Current reply draft to revise:\nHi Sender,\n\nPlease make this warmer.")
        })
      }),
      expect.any(Object)
    );
    expect(updates[0]).toMatchObject({ to_email: "custom@example.com", to_emails: ["custom@example.com", "second@example.com"], cc_emails: ["cc@example.com"], bcc_emails: ["bcc@example.com"], reply_mode: "custom" });
  });

  it("adds a greeting derived from the sender email to fallback drafts", async () => {
    process.env.ALBARQUE_DRAFT_FAIL_CLOSED = "false";
    runtimeRunMock.mockRejectedValue(new Error("Runtime unavailable"));
    const inserts: Row[] = [];
    let draftCall = 0;
    const senderOnlyMessage = { ...messageRow, sender: "sender@example.com" };
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) return makeChain({ maybeSingle: null });
        const chain = makeChain({ onInsert: (row) => inserts.push(row) });
        chain.single = vi.fn(() => ({
          data: { id: "fallback-greeting", ...inserts[0], email_messages: senderOnlyMessage },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: senderOnlyMessage });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    const draft = await generateDraftForEmailMessage("user-1", messageRow.id);
    expect(draft.suggestedReply).toBe(
      "Hi Sender,\n\nThanks for reaching out. I am reviewing the details and will get back to you shortly."
    );
  });

  it("addresses a post-send follow-up to original recipients and uses the real parent header", async () => {
    const inserts: Row[]=[];let draftCall=0;
    runtimeRunMock.mockResolvedValue({emailDraft:{summary:"Possible date mismatch",suggestedReply:"Dear Office,\n\nCould you confirm whether the application date needs updating?",actionItems:[]}});
    const sent={...messageRow,direction:"outgoing",sender:"me@outlook.com",recipients:["student@university.edu","me@outlook.com","office@example.com","colleague@example.com"],cc:["creator@gmail.com"],message_id:"<albarque-review-draft>",in_reply_to:"<office-request@example.com>",text_body:"I sent the revised October–February form."};
    fromMock.mockImplementation((table:string)=>{
      if(table==="email_messages")return makeChain({single:sent});
      if(table==="email_connectors")return makeChain({maybeSingle:connectorRow});
      if(table==="email_drafts"){draftCall++;if(draftCall===1)return makeChain({maybeSingle:null});const q=makeChain({onInsert:row=>inserts.push(row)});q.single=vi.fn(()=>({data:{id:"follow-up",...inserts[0],email_messages:sent},error:null}));return q;}
      return makeChain();
    });
    const workspaceStore = await import("./workspace-store");
    const baseWorkspace = await workspaceStore.getWorkspaceForUser("user-1");
    vi.mocked(workspaceStore.getWorkspaceForUser).mockResolvedValue({...baseWorkspace,canonicalMemoryEntries:[{section:"user_profile",status:"active",bodyMd:"Student email: student@university.edu"}]} as typeof baseWorkspace);
    const followUp = await (await import("./email-drafts")).generateDraftForEmailMessage("user-1",sent.id,{instructions:"Ask the office whether the April application date needs updating. This is uncertain."});
    expect(inserts[0]).toMatchObject({to_email:"office@example.com",cc_emails:["colleague@example.com"],state:"draft"});
    expect(runtimeRunMock.mock.calls[0][0].inboundEmailEvent.from).toBe("office@example.com");
    expect(followUp.replyRecipients).toEqual({toEmails:["office@example.com"],ccEmails:["colleague@example.com"]});
    expect(runtimeRunMock.mock.calls[0][0].inboundEmailEvent.text).toContain("follow-up to the original recipients");
    expect(runtimeRunMock.mock.calls[0][0].inboundEmailEvent.messageId).toBe("<office-request@example.com>");
    expect(runtimeRunMock.mock.calls[0][0].inboundEmailEvent.text).toContain("April application date");
    expect(sendGmailApiMessageMock).not.toHaveBeenCalled();expect(sendThreadedReplyMock).not.toHaveBeenCalled();
  });
  it("stores body-only generated replies and filters connector setup action items", async () => {
    const inserts: Row[] = [];
    let draftCall = 0;
    runtimeRunMock.mockResolvedValue({
      emailDraft: {
        summary: "AI summary",
        suggestedReply: [
          "Subject: Re: About absence",
          "To: Professor Prescott <prescott@hollin.jp>",
          "",
          "Dear Professor Prescott,",
          "Thank you for letting me know.",
          "",
          "Best,",
          "Wen"
        ].join("\n"),
        actionItems: [
          "Review and send the drafted reply.",
          "Connect Gmail (or Outlook) so the approved reply can actually be sent."
        ]
      },
      citations: [],
      proposedMutations: [],
      memoryWrites: []
    });

    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) return makeChain({ maybeSingle: null });
        const chain = makeChain({
          onInsert: (row) => inserts.push(row)
        });
        chain.single = vi.fn(() => ({
          data: {
            id: "draft-clean",
            ...inserts[0],
            email_messages: messageRow
          },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: messageRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      if (table === "profiles") return makeChain({ maybeSingle: { display_name: "Wen" } });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    const draft = await generateDraftForEmailMessage("user-1", messageRow.id);

    expect(draft.suggestedReply).toBe([
      "Dear Professor Prescott,",
      "",
      "Thank you for letting me know."
    ].join("\n"));
    expect(await readStoredDraft(inserts[0])).toMatchObject({
      suggested_reply: draft.suggestedReply,
      compose_signature: {closingPhrase:"Best,",signatureName:"Wen"},
      action_items: ["Review and send the drafted reply."]
    });
  });

  it("reply suggestions do not persist email drafts", async () => {
    const tableCalls: string[] = [];
    runtimeRunMock.mockResolvedValue({
      emailDraft: {
        summary: "Continuation",
        suggestedReply: "Hi Wen, thanks for the context.",
        actionItems: []
      },
      citations: [],
      proposedMutations: [],
      memoryWrites: []
    });

    fromMock.mockImplementation((table: string) => {
      tableCalls.push(table);
      if (table === "email_messages") return makeChain({ single: messageRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { suggestReplyCompletionForEmailMessage } = await import("./email-drafts");
    await expect(
      suggestReplyCompletionForEmailMessage("user-1", messageRow.id, "Hi Wen,")
    ).resolves.toEqual({ suggestion: "thanks for the context." });

    expect(tableCalls).not.toContain("email_drafts");
  });

  it("stores email-derived memory with server-controlled provider provenance", async () => {
    const inserts: Row[] = [];
    let draftCall = 0;
    const memoryWrites = [
      {
        bodyMd: "User prefers short replies for this partner.",
        sourceType: "manual",
        sourceLabel: "runtime supplied label",
        capturedAt: "2000-01-01T00:00:00.000Z"
      }
    ];
    runtimeRunMock.mockResolvedValue({
      emailDraft: {
        summary: "AI summary",
        suggestedReply: "AI reply text.",
        actionItems: ["Send the reply."]
      },
      citations: [],
      proposedMutations: [],
      memoryWrites
    });

    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) return makeChain({ maybeSingle: null });
        const chain = makeChain({
          onInsert: (row) => inserts.push(row)
        });
        chain.single = vi.fn(() => ({
          data: {
            id: "draft-new",
            ...inserts[0],
            email_messages: { ...messageRow, provider: "outlook" }
          },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: { ...messageRow, provider: "outlook" } });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    await generateDraftForEmailMessage("user-1", messageRow.id);

    expect(storeWorkingMemoryWritesMock).toHaveBeenCalledWith(
      "user-1",
      memoryWrites,
      new Date(messageRow.received_at),
      undefined,
      {
        sourceType: "outlook",
        sourceLabel: "Outlook email agent"
      },
      { emailMessageId: messageRow.id }
    );
  });

  it("inserts a manual draft when no active draft exists for the message", async () => {
    const updates: Row[] = [];
    const inserts: Row[] = [];
    let draftCall = 0;

    fromMock.mockImplementation((table: string) => {
      if (table === "email_messages") return makeChain({ maybeSingle: messageRow });
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) {
          return makeChain({ maybeSingle: null });
        }
        const chain = makeChain({
          onUpdate: (row) => updates.push(row),
          onInsert: (row) => inserts.push(row)
        });
        chain.single = vi.fn(() => ({
          data: {
            id: "draft-new",
            ...inserts[0],
            email_messages: messageRow
          },
          error: null
        }));
        return chain;
      }
      return makeChain();
    });

    const { savePendingEmailDraftFromManual } = await import("./email-drafts");
    const draft = await savePendingEmailDraftFromManual({
      userId: "user-1",
      messageId: messageRow.id,
      suggestedReply: "New manual reply.",
      subject: "Re: Revised subject",
      toEmails: ["sender@example.com", "second@example.com"],
      ccEmails: ["second@example.com", "manual.cc@example.com"],
      bccEmails: ["sender@example.com", "manual.cc@example.com", "manual.bcc@example.com"],
      replyMode: "custom",
      composeSignature: { closingPhrase: "Warmly", signatureName: "Wen" },
      connectorFromEmail: "creator@gmail.com",
      provider: "gmail"
    });

    expect(draft.id).toBe("draft-new");
    expect(updates).toEqual([]);
    expect(inserts).toHaveLength(1);
    expect(await readStoredDraft(inserts[0])).toMatchObject({
      user_id: "user-1",
      message_id: messageRow.id,
      suggested_reply: "New manual reply.",
      subject: "Re: Revised subject",
      to_email: "sender@example.com",
      to_emails: ["sender@example.com", "second@example.com"],
      cc_emails: ["manual.cc@example.com"],
      bcc_emails: ["manual.bcc@example.com"],
      reply_mode: "custom",
      compose_signature: { closingPhrase: "Warmly", signatureName: "Wen" },
      sent_message_id: null,
      send_method: null
    });
  });

  it("keeps one active reply and one active forward draft when listing a routed message", async () => {
    let draftChain: Record<string, unknown> | null = null;
    const newerDraft = {
      id: "draft-newer",
      user_id: "user-1",
      message_id: messageRow.id,
      provider: "gmail",
      to_email: "sender@example.com",
      from_email: "creator@gmail.com",
      subject: messageRow.subject,
      summary: "Newer summary",
      suggested_reply: "Newer reply",
      action_items: ["newer"],
      state: "draft",
      last_error: null,
      updated_at: "2026-06-17T00:02:00.000Z",
      email_messages: messageRow
    };
    const olderDraft = {
      ...newerDraft,
      id: "draft-older",
      summary: "Older summary",
      suggested_reply: "Older reply",
      updated_at: "2026-06-17T00:01:00.000Z"
    };
    const forwardDraft = {
      ...newerDraft,
      id: "draft-forward",
      draft_kind: "forward",
      subject: "Fwd: Can you reply?",
      summary: "Forward summary",
      suggested_reply: "Updatesr review.",
      updated_at: "2026-06-17T00:03:00.000Z"
    };

    fromMock.mockImplementation((table: string) => {
      if (table === "email_messages") return makeChain({ array: [messageRow] });
      if (table === "email_drafts") {
        draftChain = makeChain({ array: [forwardDraft, newerDraft, olderDraft] });
        return draftChain;
      }
      return makeChain();
    });
    rpcMock.mockImplementation((name: string) => {
      if (name === "om_inbox_scoped_messages") return makeChain({ array: [messageRow] });
      return Promise.resolve({ data: null, error: null });
    });

    const { listRoutedEmailMessages } = await import("./email-inbox-projection");
    const messages = await listRoutedEmailMessages("user-1");

    expect(messages[0].draft).toBeUndefined();
    expect(messages[0].drafts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "draft-newer", draftKind: "reply", suggestedReply: "Newer reply" }),
      expect.objectContaining({ id: "draft-forward", draftKind: "forward", suggestedReply: "Updatesr review." })
    ]));
    expect(messages[0].drafts).toHaveLength(2);
    const inFilter = draftChain?.["in"];
    expect(inFilter).toHaveBeenCalledWith("state", ["draft", "failed", "bounced", "complained", "sending", "delivery_unknown"]);
  });

  it("rejects editing terminal draft states", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        return makeChain({ maybeSingle: { id: "draft-sent", state: "sent" } });
      }
      return makeChain();
    });

    const { EmailServiceConflictError } = await import("./email-service-types");
      const { updateEmailDraft } = await import("./email-drafts");
    await expect(updateEmailDraft("user-1", "draft-sent", "Updated")).rejects.toBeInstanceOf(
      EmailServiceConflictError
    );
  });

  it("returns a not-found error when sending a missing draft", async () => {
    rpcMock.mockResolvedValue({ data: [], error: null });
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") return makeChain({ maybeSingle: null });
      return makeChain();
    });

    const { EmailServiceNotFoundError } = await import("./email-service-types");
      const { sendEmailDraft } = await import("./email-drafts");
    await expect(sendEmailDraft("user-1", "draft-missing")).rejects.toBeInstanceOf(
      EmailServiceNotFoundError
    );
  });

  it("rejects sending terminal draft states", async () => {
    rpcMock.mockResolvedValue({ data: [], error: null });
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        return makeChain({
          maybeSingle: {
            id: "draft-sent",
            state: "sent",
            provider: "gmail",
            email_messages: messageRow
          }
        });
      }
      return makeChain();
    });

    const { EmailServiceConflictError } = await import("./email-service-types");
      const { sendEmailDraft } = await import("./email-drafts");
    await expect(sendEmailDraft("user-1", "draft-sent")).rejects.toBeInstanceOf(
      EmailServiceConflictError
    );
  });

  it("rejects sending a draft that still contains an unresolved [Name] placeholder", async () => {
    setupConnectorMock(resendConnectorRow);
    setupSuccessfulSendRpc({ ...sendClaimRow, suggested_reply: "Hi [Name],\n\nThank you for the details." });

    const { EmailServiceConflictError } = await import("./email-service-types");
      const { sendEmailDraft } = await import("./email-drafts");
    await expect(sendEmailDraft("user-1", "draft-1")).rejects.toBeInstanceOf(EmailServiceConflictError);
    expect(sendResendThreadedReplyMock).not.toHaveBeenCalled();
    expect(rpcMock).toHaveBeenCalledWith("om_fail_email_draft_send", expect.objectContaining({
      p_attempt_id: "attempt-1"
    }));
  });

  it("rejects sending a saved reply whose {name} was never filled in", async () => {
    setupConnectorMock(resendConnectorRow);
    setupSuccessfulSendRpc({ ...sendClaimRow, suggested_reply: "Thanks {name}, I'll reply by Friday." });

    const { EmailServiceConflictError } = await import("./email-service-types");
    const { sendEmailDraft } = await import("./email-drafts");
    await expect(sendEmailDraft("user-1", "draft-1")).rejects.toBeInstanceOf(EmailServiceConflictError);
    expect(sendResendThreadedReplyMock).not.toHaveBeenCalled();
    expect(rpcMock).toHaveBeenCalledWith("om_fail_email_draft_send", expect.objectContaining({ p_attempt_id: "attempt-1" }));
  });

  it("detects the inbound language, prompts for it, and greets with the language template", async () => {
    runtimeRunMock.mockResolvedValue({
      emailDraft: {
        summary: "AI summary",
        suggestedReply: "Thank you for the details.",
        actionItems: []
      },
      citations: [],
      proposedMutations: [],
      memoryWrites: []
    });
    const jaMessage = { ...messageRow, subject: "ご連絡", text_body: "お世話になっております。来週の件について確認させてください。" };
    const inserts: Row[] = [];
    let draftCall = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) return makeChain({ maybeSingle: null });
        const chain = makeChain({ onInsert: (row) => inserts.push(row) });
        chain.single = vi.fn(() => ({
          data: { id: "draft-ja", ...inserts.at(-1), email_messages: jaMessage },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: jaMessage });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    const draft = await generateDraftForEmailMessage("user-1", jaMessage.id);

    expect(inserts[0]?.reply_language).toBe("ja");
    expect(runtimeRunMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userMessage: expect.stringContaining("Write the reply in Japanese")
      }),
      expect.any(Object)
    );
    expect(draft.suggestedReply).toBe("Sender様\n\nThank you for the details.");
    const englishDraft = await generateDraftForEmailMessage("user-1", messageRow.id, {instructions:"Reply in English."});
    expect(englishDraft.replyLanguage).toBe("en");
    expect(runtimeRunMock.mock.calls.filter(([payload])=>payload.mode==="process_email_event").at(-1)).toEqual([expect.objectContaining({emailReplyStyle:expect.objectContaining({language:"en"})}),expect.anything()]);
    expect(runtimeRunMock.mock.calls.at(-1)?.[1]).toMatchObject({disableTools:true,maxInferenceAttempts:1});
  });

  it("uses the contact's localized label for the detected reply language", async () => {
    runtimeRunMock.mockResolvedValue({
      emailDraft: {
        summary: "AI summary",
        suggestedReply: "Thank you for the details.",
        actionItems: []
      },
      citations: [],
      proposedMutations: [],
      memoryWrites: []
    });
    const jaMessage = { ...messageRow, subject: "ご連絡", text_body: "お世話になっております。" };
    const inserts: Row[] = [];
    let draftCall = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "workspace_contacts") {
        return makeChain({ maybeSingle: { label: "Prof. Hale", localized_labels: { ja: "何先生" } } });
      }
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) return makeChain({ maybeSingle: null });
        const chain = makeChain({ onInsert: (row) => inserts.push(row) });
        chain.single = vi.fn(() => ({
          data: { id: "draft-ja-localized", ...inserts[0], email_messages: jaMessage },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: jaMessage });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    const draft = await generateDraftForEmailMessage("user-1", jaMessage.id);
    expect(draft.suggestedReply).toBe("何先生\n\nThank you for the details.");
  });

  it("rejects sending a draft with a localized unresolved name placeholder", async () => {
    setupConnectorMock(resendConnectorRow);
    setupSuccessfulSendRpc({ ...sendClaimRow, suggested_reply: "[名前]様\n\n本文です。" });

    const { EmailServiceConflictError } = await import("./email-service-types");
      const { sendEmailDraft } = await import("./email-drafts");
    await expect(sendEmailDraft("user-1", "draft-1")).rejects.toBeInstanceOf(EmailServiceConflictError);
    expect(sendResendThreadedReplyMock).not.toHaveBeenCalled();
  });

  it("greets with the remembered contact name when one is saved for the sender", async () => {
    runtimeRunMock.mockResolvedValue({
      emailDraft: {
        summary: "AI summary",
        suggestedReply: "Thank you for the details.",
        actionItems: []
      },
      citations: [],
      proposedMutations: [],
      memoryWrites: []
    });
    const inserts: Row[] = [];
    let draftCall = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "workspace_contacts") return makeChain({ maybeSingle: { label: "Prof. Hale" } });
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) return makeChain({ maybeSingle: null });
        const chain = makeChain({ onInsert: (row) => inserts.push(row) });
        chain.single = vi.fn(() => ({
          data: { id: "draft-remembered", ...inserts[0], email_messages: messageRow },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: messageRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    const draft = await generateDraftForEmailMessage("user-1", messageRow.id);
    expect(draft.suggestedReply).toBe("Hi Prof. Hale,\n\nThank you for the details.");
  });

  it("greets with the remembered contact name when the sender matches a secondary identity", async () => {
    runtimeRunMock.mockResolvedValue({
      emailDraft: {
        summary: "AI summary",
        suggestedReply: "Thank you for the details.",
        actionItems: []
      },
      citations: [],
      proposedMutations: [],
      memoryWrites: []
    });
    const inserts: Row[] = [];
    let draftCall = 0;
    let contactCall = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "workspace_contact_identities") return makeChain({ maybeSingle: { contact_id: "contact-9" } });
      if (table === "workspace_contacts") {
        contactCall += 1;
        return makeChain({ maybeSingle: contactCall === 1 ? null : { label: "Prof. Hale" } });
      }
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) return makeChain({ maybeSingle: null });
        const chain = makeChain({ onInsert: (row) => inserts.push(row) });
        chain.single = vi.fn(() => ({
          data: { id: "draft-identity", ...inserts[0], email_messages: messageRow },
          error: null
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: messageRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    const draft = await generateDraftForEmailMessage("user-1", messageRow.id);
    expect(draft.suggestedReply).toBe("Hi Prof. Hale,\n\nThank you for the details.");
  });

  it("updates the identity-matched contact instead of creating a duplicate when recipientName is set", async () => {
    const updates: Row[] = [];
    const contactInserts: Row[] = [];
    const contactUpdates: Row[] = [];
    fromMock.mockImplementation((table: string) => {
      if (table === "workspace_contact_identities") return makeChain({ maybeSingle: { contact_id: "contact-9" } });
      if (table === "workspace_contacts") {
        return makeChain({ maybeSingle: null, onInsert: (row) => contactInserts.push(row), onUpdate: (row) => contactUpdates.push(row) });
      }
      if (table === "email_drafts") {
        const chain = makeChain({
          maybeSingle: {
            id: "draft-1",
            state: "draft",
            draft_kind: "reply",
            revision_count: 1,
            suggested_reply: "Hi [Name],\n\nThank you.",
            to_email: "alias@example.com",
            to_emails: ["alias@example.com"]
          },
          onUpdate: (row) => updates.push(row)
        });
        chain.single = vi.fn(() => ({
          data: {
            id: "draft-1",
            subject: "Can you reply?",
            suggested_reply: updates[0]?.suggested_reply ?? "",
            summary: "",
            action_items: [],
            revision_count: 2
          },
          error: null
        }));
        return chain;
      }
      return makeChain();
    });

    const { updateEmailDraft } = await import("./email-drafts");
    await updateEmailDraft("user-1", "draft-1", { recipientName: "Prof. Hale" });

    expect((await readStoredDraft(updates[0])).suggested_reply).toBe("Hi Prof. Hale,\n\nThank you.");
    expect(contactUpdates[0]).toMatchObject({ localized_labels: { en: "Prof. Hale" } });
    expect(contactInserts).toHaveLength(0);
  });

  it("updates the greeting and remembers the contact name when recipientName is set", async () => {
    const updates: Row[] = [];
    const contactInserts: Row[] = [];
    fromMock.mockImplementation((table: string) => {
      if (table === "workspace_contacts") {
        return makeChain({ maybeSingle: null, onInsert: (row) => contactInserts.push(row) });
      }
      if (table === "email_drafts") {
        const chain = makeChain({
          maybeSingle: {
            id: "draft-1",
            state: "draft",
            draft_kind: "reply",
            revision_count: 1,
            suggested_reply: "Hi [Name],\n\nThank you.",
            to_email: "sender@example.com",
            to_emails: ["sender@example.com"]
          },
          onUpdate: (row) => updates.push(row)
        });
        chain.single = vi.fn(() => ({
          data: {
            id: "draft-1",
            subject: "Can you reply?",
            suggested_reply: updates[0]?.suggested_reply ?? "",
            summary: "",
            action_items: [],
            revision_count: 2
          },
          error: null
        }));
        return chain;
      }
      return makeChain();
    });

    const { updateEmailDraft } = await import("./email-drafts");
    await updateEmailDraft("user-1", "draft-1", { recipientName: "Prof. Hale" });

    expect((await readStoredDraft(updates[0])).suggested_reply).toBe("Hi Prof. Hale,\n\nThank you.");
    expect(contactInserts[0]).toMatchObject({ email: "sender@example.com", label: "Prof. Hale" });
  });

  it("sends only after claiming a draft send attempt", async () => {
    setupConnectorMock(resendConnectorRow);
    setupSuccessfulSendRpc({ ...sendClaimRow, after_send: "done" });
    sendResendThreadedReplyMock.mockResolvedValue("resend-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1", { afterSend: "done" });

    expect(rpcMock).toHaveBeenCalledWith("om_claim_email_draft_send", {
      p_user_id: "user-1",
      p_draft_id: "draft-1",
      p_after_send: "done"
    });
    expect(sendResendThreadedReplyMock).toHaveBeenCalledTimes(1);
    expect(sendResendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({
      fromEmail: "creator@gmail.com",
      to: "sender@example.com",
      subject: messageRow.subject,
      text: "AI reply text.",
      html: expect.stringContaining("AI reply text."),
      inReplyTo: messageRow.message_id
    }));
    expect(rpcMock).toHaveBeenCalledWith("om_finalize_email_draft_send", {
      p_attempt_id: "attempt-1",
      p_provider_message_id: "resend-1",
      p_send_method: "resend"
    });
    expect(rpcMock).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_user_id: "user-1",
      p_message_id: messageRow.id,
      p_actor: "user"
    }));
  });

  it("sends the frozen Japanese signature rather than today's defaults", async () => {
    const signature={closingPhrase:"よろしくお願いいたします。",signatureName:"林文"};
    fromMock.mockImplementation(table => table === "email_drafts" ? makeChain({maybeSingle:{draft_kind:"reply",compose_signature:signature,reply_language:"ja"}}) : table === "email_connectors" ? makeChain({maybeSingle:resendConnectorRow}) : makeChain());
    setupSuccessfulSendRpc({...sendClaimRow,suggested_reply:"何先生\n\nご連絡ありがとうございます。"});
    sendResendThreadedReplyMock.mockResolvedValue("frozen-signature-send");
    const {sendEmailDraft}=await import("./email-drafts");
    await sendEmailDraft("user-1","draft-1");
    expect(sendResendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({text:"何先生\n\nご連絡ありがとうございます。\n\nよろしくお願いいたします。\n林文"}));
    expect(runtimeRunMock).not.toHaveBeenCalled();
  });

  it("sends every primary recipient from a manual reply", async () => {
    setupConnectorMock(resendConnectorRow);
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      to_email: "sender@example.com",
      to_emails: ["sender@example.com", "second@example.com"]
    });
    sendResendThreadedReplyMock.mockResolvedValue("resend-manual-multi-to-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");

    expect(sendResendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({
      to: ["sender@example.com", "second@example.com"]
    }));
  });

  it("sends reply attachments while keeping the original thread headers", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") return makeChain({ maybeSingle: { draft_kind: "reply" } });
      if (table === "email_connectors") return makeChain({ maybeSingle: resendConnectorRow });
      if (table === "email_draft_attachments") {
        return makeChain({ array: [{ filename: "evidence.png", content_type: "image/png", storage_bucket: "email-attachments", storage_path: "user-1/drafts/draft-1/image" }] });
      }
      return makeChain();
    });
    const bytes = Buffer.from("image bytes");
    storageFromMock.mockReturnValue({ download: vi.fn().mockResolvedValue({
      data: { arrayBuffer: async () => bytes }, error: null
    }) });
    setupSuccessfulSendRpc({ ...sendClaimRow, draft_kind: "reply" });
    sendResendThreadedReplyMock.mockResolvedValue("resend-reply-with-file");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");
    expect(sendResendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({
      inReplyTo: sendClaimRow.original_message_id,
      attachments: [{ filename: "evidence.png", contentType: "image/png", content: bytes, contentId: undefined }]
    }));
  });

  it("allows the owner to upload to a reply draft and protects a forward's original file", async () => {
    const uploaded = makeChain({ single: { id: "attachment-1", filename: "見積.pdf", content_type: "application/pdf", size_bytes: 3 } });
    const original = makeChain({ maybeSingle: { id: "source", storage_path: "user-1/messages/original", storage_bucket: "email-attachments", email_drafts: { draft_kind: "forward", state: "draft" } } });
    const draft = makeChain({ maybeSingle: { id: "draft-1", draft_kind: "reply", state: "draft" } });
    fromMock.mockReturnValueOnce(draft).mockReturnValueOnce(makeChain()).mockReturnValueOnce(uploaded).mockReturnValueOnce(original);
    const storage = { upload: vi.fn().mockResolvedValue({ error: null }), remove: vi.fn() };
    storageFromMock.mockReturnValue(storage);

    const { removeEmailDraftAttachment, uploadEmailDraftAttachment } = await import("./email-drafts");
    await expect(uploadEmailDraftAttachment({
      userId: "user-1", draftId: "draft-1", filename: "見積.pdf", contentType: "application/pdf", bytes: Buffer.from("pdf")
    })).resolves.toMatchObject({ id: "attachment-1", filename: "見積.pdf" });
    expect(draft.eq).toHaveBeenCalledWith("user_id", "user-1");
    expect(storage.upload).toHaveBeenCalledWith(expect.stringMatching(/^user-1\/drafts\/draft-1\/[\da-f-]+$/), Buffer.from("pdf"), expect.anything());
    await expect(removeEmailDraftAttachment("user-1", "draft-1", "source")).rejects.toThrow("Original attachments");
    expect(original.delete).not.toHaveBeenCalled();
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it("sends standalone draft attachments through the Resend fallback", async () => {
    let draftReads = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftReads += 1;
        return makeChain({
          maybeSingle: draftReads === 1
            ? { to_email: "recipient@example.com", subject: "Standalone mail", draft_kind: "new" }
            : { draft_kind: "new" }
        });
      }
      if (table === "email_connectors") return makeChain({ maybeSingle: resendConnectorRow });
      if (table === "email_draft_attachments") {
        return makeChain({
          array: [{ filename: "brief.pdf", content_type: "application/pdf", storage_bucket: "email-attachments", storage_path: "draft-1/brief.pdf" }]
        });
      }
      return makeChain();
    });
    storageFromMock.mockReturnValue({
      download: vi.fn().mockResolvedValue({ data: { arrayBuffer: async () => Buffer.from("attachment body") }, error: null })
    });
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      message_id: null,
      to_email: "recipient@example.com",
      cc_emails: ["cc@example.com"],
      bcc_emails: ["bcc@example.com"],
      subject: "Standalone mail",
      reply_mode: "sender_only",
      original_message_id: null,
      original_references_header: []
    });
    sendResendThreadedReplyMock.mockResolvedValue("resend-standalone-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");

    expect(sendResendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({
      to: "recipient@example.com",
      cc: ["cc@example.com"],
      bcc: ["bcc@example.com"],
      inReplyTo: "",
      references: [],
      attachments: [expect.objectContaining({ filename: "brief.pdf", contentType: "application/pdf", content: expect.any(Buffer) })]
    }));
  });

  it("sends every primary recipient from a standalone draft", async () => {
    let draftReads = 0;
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftReads += 1;
        return makeChain({
          maybeSingle: draftReads === 1
            ? { to_email: "first@example.com", to_emails: ["first@example.com", "second@example.com"], subject: "Standalone mail", draft_kind: "new" }
            : { draft_kind: "new" }
        });
      }
      if (table === "email_connectors") return makeChain({ maybeSingle: resendConnectorRow });
      return makeChain();
    });
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      message_id: null,
      draft_kind: "new",
      to_email: "first@example.com",
      to_emails: ["first@example.com", "second@example.com"],
      reply_mode: "sender_only",
      original_message_id: null,
      original_references_header: []
    });
    sendResendThreadedReplyMock.mockResolvedValue("resend-multi-to-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");

    expect(sendResendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({
      to: ["first@example.com", "second@example.com"]
    }));
  });


  it("sends forward attachments through the Resend fallback", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") return makeChain({ maybeSingle: { draft_kind: "forward", compose_signature: { closingPhrase: "Warmly", signatureName: "Wen" } } });
      if (table === "email_connectors") return makeChain({ maybeSingle: resendConnectorRow });
      if (table === "email_draft_attachments") {
        return makeChain({
          array: [{ filename: "application.pdf", content_type: "application/pdf", storage_bucket: "email-attachments", storage_path: "message-1/application.pdf" }]
        });
      }
      return makeChain();
    });
    storageFromMock.mockReturnValue({
      download: vi.fn().mockResolvedValue({ data: { arrayBuffer: async () => Buffer.from("attachment body") }, error: null })
    });
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      draft_kind: "forward",
      to_email: "recipient@example.com",
      to_emails: ["recipient@example.com", "second@example.com"],
      cc_emails: ["copy@example.com"],
      bcc_emails: ["private@example.com"],
      reply_mode: "sender_only",
      original_message_id: null,
      original_references_header: []
    });
    sendResendThreadedReplyMock.mockResolvedValue("resend-forward-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");

    expect(sendResendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({
      to: ["recipient@example.com", "second@example.com"],
      cc: ["copy@example.com"],
      bcc: ["private@example.com"],
      inReplyTo: "",
      references: [],
      text: expect.stringContaining("Warmly\nWen"),
      attachments: [expect.objectContaining({ filename: "application.pdf", contentType: "application/pdf", content: expect.any(Buffer) })]
    }));
  });


  it("sends forward attachments through SMTP", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      if (table === "email_drafts") return makeChain({ maybeSingle: { id: "draft-1", state: "sending", draft_kind: "forward" } });
      if (table === "email_draft_attachments") {
        return makeChain({
          array: [{ filename: "application.pdf", content_type: "application/pdf", storage_bucket: "email-attachments", storage_path: "message-1/application.pdf" }]
        });
      }
      return makeChain();
    });
    storageFromMock.mockReturnValue({
      download: vi.fn().mockResolvedValue({ data: { arrayBuffer: async () => Buffer.from("attachment body") }, error: null })
    });
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      draft_kind: "forward",
      to_email: "recipient@example.com",
      reply_mode: "sender_only",
      original_message_id: null,
      original_references_header: []
    });
    sendThreadedReplyMock.mockResolvedValue("smtp-forward-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");

    expect(sendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({
      to: "recipient@example.com",
      inReplyTo: "",
      references: [],
      attachments: [expect.objectContaining({ filename: "application.pdf", contentType: "application/pdf", content: expect.any(Buffer) })]
    }));
  });

  it("sends forward attachments through the Gmail API", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_connectors") return makeChain({ maybeSingle: gmailOAuthConnectorRow });
      if (table === "email_drafts") return makeChain({ maybeSingle: { id: "draft-1", state: "sending", draft_kind: "forward" } });
      if (table === "email_draft_attachments") {
        return makeChain({
          array: [{ filename: "application.pdf", content_type: "application/pdf", storage_bucket: "email-attachments", storage_path: "message-1/application.pdf" }]
        });
      }
      return makeChain();
    });
    storageFromMock.mockReturnValue({
      download: vi.fn().mockResolvedValue({ data: { arrayBuffer: async () => Buffer.from("attachment body") }, error: null })
    });
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      draft_kind: "forward",
      to_email: "recipient@example.com",
      reply_mode: "sender_only",
      original_message_id: null,
      original_references_header: []
    });
    sendGmailApiMessageMock.mockResolvedValue("gmail-forward-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");

    expect(sendGmailApiMessageMock).toHaveBeenCalledWith(expect.objectContaining({
      to: "recipient@example.com",
      inReplyTo: undefined,
      references: [],
      attachments: [expect.objectContaining({ filename: "application.pdf", contentType: "application/pdf" })]
    }));
  });

  it("blocks a forward when an original attachment is unavailable", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_messages") return makeChain({ maybeSingle: messageRow });
      if (table === "email_attachments") {
        return makeChain({
          array: [{ filename: "application.pdf", content_type: "application/pdf", size_bytes: 1024, storage_bucket: "email-attachments", storage_path: null }]
        });
      }
      return makeChain();
    });

    const { EmailServiceConflictError } = await import("./email-service-types");
      const { savePendingEmailDraftFromForward } = await import("./email-drafts");
    await expect(savePendingEmailDraftFromForward({
      userId: "user-1",
      messageId: messageRow.id,
      toEmail: "recipient@example.com"
    })).rejects.toMatchObject({
      name: "EmailServiceConflictError",
      message: "Cannot forward because attachment content is unavailable: application.pdf."
    });
    expect(fromMock).not.toHaveBeenCalledWith("email_drafts");
    expect(EmailServiceConflictError).toBeDefined();
  });


  it("blocks a forward when attachment metadata has no stored content", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_messages") {
        return makeChain({ maybeSingle: {
          ...messageRow,
          attachment_summaries: [{ id: "application.pdf", filename: "application.pdf" }]
        } });
      }
      if (table === "email_attachments") return makeChain({ array: [] });
      return makeChain();
    });

    const { savePendingEmailDraftFromForward } = await import("./email-drafts");
    await expect(savePendingEmailDraftFromForward({
      userId: "user-1",
      messageId: messageRow.id,
      toEmail: "recipient@example.com"
    })).rejects.toThrow("Cannot forward because Albarque cannot retrieve every original attachment.");
    expect(fromMock).not.toHaveBeenCalledWith("email_drafts");
  });

  it("blocks a forward whose original attachments exceed 25 MB", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_messages") return makeChain({ maybeSingle: messageRow });
      if (table === "email_attachments") {
        return makeChain({
          array: [{ filename: "large.zip", content_type: "application/zip", size_bytes: 25 * 1024 * 1024 + 1, storage_bucket: "email-attachments", storage_path: "message-1/large.zip" }]
        });
      }
      return makeChain();
    });

    const { savePendingEmailDraftFromForward } = await import("./email-drafts");
    await expect(savePendingEmailDraftFromForward({
      userId: "user-1",
      messageId: messageRow.id,
      toEmail: "recipient@example.com"
    })).rejects.toThrow("Forward attachments cannot exceed 25 MB.");
    expect(fromMock).not.toHaveBeenCalledWith("email_drafts");
  });

  it("passes standalone Compose CC and BCC recipients through SMTP", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      if (table === "email_drafts") return makeChain({
        maybeSingle: {
          id: "draft-1",
          state: "sending",
          draft_kind: "new",
          to_email: "recipient@example.com",
          subject: "Standalone mail"
        }
      });
      return makeChain();
    });
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      message_id: null,
      to_email: "recipient@example.com",
      cc_emails: ["cc@example.com"],
      bcc_emails: ["bcc@example.com"],
      reply_mode: "sender_only",
      original_message_id: null,
      original_references_header: []
    });
    sendThreadedReplyMock.mockResolvedValue("smtp-standalone-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");

    expect(sendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({
      to: "recipient@example.com",
      cc: ["cc@example.com"],
      bcc: ["bcc@example.com"],
      inReplyTo: "",
      references: []
    }));
  });

  it("carries saved high importance through the claimed send and rejects invalid preferences", async () => {
    fromMock.mockImplementation((table:string)=> table === "email_connectors" ? makeChain({maybeSingle:gmailOAuthConnectorRow}) : table === "email_drafts" ? makeChain({maybeSingle:{id:"draft-1",state:"sending",high_priority:true}}) : makeChain());
    setupSuccessfulSendRpc();sendGmailApiMessageMock.mockResolvedValue("priority-sent");
    const {sendEmailDraft,createStandaloneEmailDraft}=await import("./email-drafts");
    await sendEmailDraft("user-1","draft-1");
    expect(sendGmailApiMessageMock).toHaveBeenCalledWith(expect.objectContaining({highPriority:true}));
    await expect(createStandaloneEmailDraft({userId:"user-1",highPriority:"yes" as unknown as boolean})).rejects.toThrow("true or false");
  });

  it("sends both formatted HTML and a readable plain-text alternative", async () => {
    setupConnectorMock(gmailOAuthConnectorRow);
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      suggested_reply: "**Review** _today_\n\n1. [Open the plan](https://example.com/plan)\n2. Send comments",
    });
    sendGmailApiMessageMock.mockResolvedValue("formatted-message");
    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");
    expect(sendGmailApiMessageMock).toHaveBeenCalledOnce();
    const payload = sendGmailApiMessageMock.mock.calls[0][0];
    expect(payload.text).toBe("Review today\n\n1. Open the plan (https://example.com/plan)\n2. Send comments");
    expect(payload.html).toContain("<strong>Review</strong> <em>today</em>");
    expect(payload.html).toContain("<ol ");
    expect(payload.html).toContain('href="https://example.com/plan"');
  });

  it("formats a reply with a bulleted list and link, keeping the plain-text alternative readable", async () => {
    setupConnectorMock(gmailOAuthConnectorRow);
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      suggested_reply: "Hi Dana,\n\n- **Agenda** attached\n- Details: [the plan](https://example.com/plan)",
    });
    sendGmailApiMessageMock.mockResolvedValue("formatted-bullets");
    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");
    const payload = sendGmailApiMessageMock.mock.calls[0][0];
    expect(payload.html).toContain("<ul ");
    expect(payload.html).toContain("<strong>Agenda</strong>");
    expect(payload.html).toContain('href="https://example.com/plan"');
    expect(payload.html).not.toContain("**");
    expect(payload.text).toContain("Details: the plan (https://example.com/plan)");
    expect(payload.text).not.toContain("**");
  });

  it("formats only the note of a forward and keeps the forwarded message verbatim in the text alternative", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_connectors") return makeChain({ maybeSingle: gmailOAuthConnectorRow });
      if (table === "email_drafts") return makeChain({ maybeSingle: { id: "draft-1", state: "sending", draft_kind: "forward" } });
      return makeChain();
    });
    const original = "---------- Forwarded message ---------\nFrom: Sender <sender@example.com>\n\nA *literal* star and **two** here.";
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      draft_kind: "forward",
      suggested_reply: `**FYI** see [notes](https://example.com/n)\n\n${original}`,
      to_email: "recipient@example.com",
      reply_mode: "sender_only",
      original_message_id: null,
      original_references_header: [],
    });
    sendGmailApiMessageMock.mockResolvedValue("formatted-forward");
    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");
    const payload = sendGmailApiMessageMock.mock.calls[0][0];
    expect(payload.text).toContain("FYI see notes (https://example.com/n)");
    expect(payload.text).toContain("A *literal* star and **two** here.");
    expect(payload.html).toContain("<strong>FYI</strong>");
    expect(payload.html).toContain('href="https://example.com/n"');
  });

  it("sends Gmail OAuth mail through the Gmail API instead of SMTP", async () => {
    setupConnectorMock(gmailOAuthConnectorRow);
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      cc_emails: ["cc@example.com"],
      bcc_emails: ["bcc@example.com"],
      reply_mode: "reply_all"
    });
    sendGmailApiMessageMock.mockResolvedValue("gmail-api-message-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");

    expect(sendGmailApiMessageMock).toHaveBeenCalledWith(expect.objectContaining({
      accessToken: "access-token",
      to: "sender@example.com",
      cc: ["cc@example.com"],
      bcc: ["bcc@example.com"]
    }));
    expect(sendThreadedReplyMock).not.toHaveBeenCalled();
  });

  it("never asks an OAuth-connected Gmail user for an app password", async () => {
    setupConnectorMock(gmailOAuthConnectorRow);
    setupSuccessfulSendRpc();
    sendGmailApiMessageMock.mockRejectedValue(new Error("Invalid login"));

    const { EmailServiceConfigError } = await import("./email-config");
      const { sendEmailDraft } = await import("./email-drafts");
    await expect(sendEmailDraft("user-1", "draft-1")).rejects.toMatchObject({
      name: EmailServiceConfigError.name,
      message: "Gmail rejected the Google authorization. Reconnect Gmail with Google; no app password is required."
    });
  });

  it("passes claimed CC recipients to the outbound reply in reply-all mode", async () => {
    setupConnectorMock(resendConnectorRow);
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      cc_emails: ["research-office@hollin.jp"],
      bcc_emails: [],
      reply_mode: "reply_all"
    });
    sendResendThreadedReplyMock.mockResolvedValue("resend-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");

    expect(sendResendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({
      to: "sender@example.com",
      cc: ["research-office@hollin.jp"],
      bcc: []
    }));
  });

  it("keeps CC and BCC suppressed for sender-only replies", async () => {
    setupConnectorMock(resendConnectorRow);
    setupSuccessfulSendRpc({
      ...sendClaimRow,
      cc_emails: ["cc@example.com"],
      bcc_emails: ["bcc@example.com"],
      reply_mode: "sender_only"
    });
    sendResendThreadedReplyMock.mockResolvedValue("resend-1");

    const { sendEmailDraft } = await import("./email-drafts");
    await sendEmailDraft("user-1", "draft-1");

    expect(sendResendThreadedReplyMock).toHaveBeenCalledWith(expect.objectContaining({
      cc: [],
      bcc: []
    }));
  });

  it("allows only one concurrent sender to call the provider", async () => {
    setupConnectorMock(resendConnectorRow);
    let claimCalls = 0;
    rpcMock.mockImplementation((name: string, args: Row) => {
      if (name === "om_claim_email_draft_send") {
        claimCalls += 1;
        return Promise.resolve({ data: claimCalls === 1 ? [sendClaimRow] : [], error: null });
      }
      if (name === "om_mark_email_send_attempt_sending") {
        return Promise.resolve({ data: [attemptRow({ status: "sending", send_method: args.p_send_method })], error: null });
      }
      if (name === "om_finalize_email_draft_send") {
        return Promise.resolve({ data: [attemptRow({ status: "succeeded", provider_message_id: "resend-1" })], error: null });
      }
      if (name === "om_apply_email_triage_update") return Promise.resolve({ data: messageRow, error: null });
      return Promise.resolve({ data: null, error: null });
    });
    sendResendThreadedReplyMock.mockResolvedValue("resend-1");

    const { EmailServiceConflictError } = await import("./email-service-types");
      const { sendEmailDraft } = await import("./email-drafts");
    const results = await Promise.allSettled([
      sendEmailDraft("user-1", "draft-1"),
      sendEmailDraft("user-1", "draft-1")
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({ reason: expect.any(EmailServiceConflictError) });
    expect(sendResendThreadedReplyMock).toHaveBeenCalledTimes(1);
  });

  it("fails the send attempt when the provider returns no message id", async () => {
    setupConnectorMock(resendConnectorRow);
    setupSuccessfulSendRpc();
    sendResendThreadedReplyMock.mockRejectedValue(new Error("Resend failed"));

    const { EmailServiceDeliveryError } = await import("./email-service-types");
      const { sendEmailDraft } = await import("./email-drafts");
    await expect(sendEmailDraft("user-1", "draft-1")).rejects.toMatchObject({
      name: EmailServiceDeliveryError.name,
      message: "Email could not be sent. Please try again, or reconnect your email in Settings if the problem continues."
    });

    expect(rpcMock).toHaveBeenCalledWith("om_fail_email_draft_send", {
      p_attempt_id: "attempt-1",
      p_error_class: "Error",
      p_error_message: "Resend failed"
    });
    expect(recordDraftFailureEventMock).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      messageId: messageRow.id,
      draftId: "draft-1",
      stage: "draft_send"
    }));
  });

  it("marks provider-accepted sends as delivery_unknown when finalization fails", async () => {
    setupConnectorMock(resendConnectorRow);
    let claimAvailable = true;
    rpcMock.mockImplementation((name: string, args: Row) => {
      if (name === "om_claim_email_draft_send") {
        if (!claimAvailable) return Promise.resolve({ data: [], error: null });
        claimAvailable = false;
        return Promise.resolve({ data: [sendClaimRow], error: null });
      }
      if (name === "om_mark_email_send_attempt_sending") {
        return Promise.resolve({ data: [attemptRow({ status: "sending", send_method: args.p_send_method })], error: null });
      }
      if (name === "om_finalize_email_draft_send") {
        return Promise.resolve({ data: null, error: { message: "database unavailable" } });
      }
      if (name === "om_mark_email_draft_send_unknown") {
        return Promise.resolve({ data: [attemptRow({ status: "unknown", provider_message_id: args.p_provider_message_id })], error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });
    sendResendThreadedReplyMock.mockResolvedValue("resend-1");

    const { EmailServiceConflictError, EmailServiceDeliveryError } = await import("./email-service-types");
      const { sendEmailDraft } = await import("./email-drafts");
    await expect(sendEmailDraft("user-1", "draft-1")).rejects.toMatchObject({
      name: EmailServiceDeliveryError.name,
      message: "The email provider accepted the message, but Albarque could not confirm its status. Do not resend; check your Sent folder."
    });

    expect(rpcMock).toHaveBeenCalledWith("om_mark_email_draft_send_unknown", {
      p_attempt_id: "attempt-1",
      p_provider_message_id: "resend-1",
      p_send_method: "resend",
      p_error_class: "Error",
      p_error_message: "database unavailable"
    });
    expect(recordDraftFailureEventMock).toHaveBeenCalledWith(expect.objectContaining({
      stage: "draft_send",
      draftId: "draft-1"
    }));

    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") return makeChain({ maybeSingle: { id: "draft-1", state: "delivery_unknown" } });
      return makeChain();
    });
    await expect(sendEmailDraft("user-1", "draft-1")).rejects.toBeInstanceOf(EmailServiceConflictError);
    expect(sendResendThreadedReplyMock).toHaveBeenCalledTimes(1);
  });

  it("rejects editing and sending delivery_unknown drafts", async () => {
    rpcMock.mockResolvedValue({ data: [], error: null });
    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        return makeChain({ maybeSingle: { id: "draft-unknown", state: "delivery_unknown" } });
      }
      return makeChain();
    });

    const { EmailServiceConflictError } = await import("./email-service-types");
      const { sendEmailDraft, updateEmailDraft } = await import("./email-drafts");
    await expect(updateEmailDraft("user-1", "draft-unknown", "Updated")).rejects.toBeInstanceOf(
      EmailServiceConflictError
    );
    await expect(sendEmailDraft("user-1", "draft-unknown")).rejects.toBeInstanceOf(
      EmailServiceConflictError
    );
    expect(sendResendThreadedReplyMock).not.toHaveBeenCalled();
  });

  it("resolves send attempts when webhook delivery states arrive", async () => {
    const attemptUpdates: Row[] = [];
    const draftUpdates: Row[] = [];
    fromMock.mockImplementation((table: string) => {
      if (table === "email_send_attempts") {
        return makeChain({
          onUpdate: (row) => attemptUpdates.push(row)
        });
      }
      if (table === "email_drafts") {
        return makeChain({
          maybeSingle: { user_id: "user-1", message_id: messageRow.id },
          onUpdate: (row) => draftUpdates.push(row)
        });
      }
      return makeChain();
    });
    rpcMock.mockResolvedValue({ data: messageRow, error: null });

    const { markDraftBounced, markDraftComplained, markDraftDelivered } = await import("./email-delivery-markers");
    await markDraftDelivered("resend-1");
    await markDraftBounced("resend-1", "mailbox missing");
    await markDraftComplained("resend-1", "spam complaint");

    expect(attemptUpdates).toHaveLength(3);
    expect(attemptUpdates.every((row) => row.status === "succeeded")).toBe(true);
    expect(draftUpdates.map((row) => row.state)).toEqual(["delivered", "bounced", "complained"]);
    expect(rpcMock).toHaveBeenCalledWith("om_apply_email_triage_update", expect.objectContaining({
      p_user_id: "user-1",
      p_message_id: messageRow.id,
      p_actor: "user"
    }));
  });

  it("detects SMTP provider ids from send attempts so Resend webhooks can ignore them", async () => {
    fromMock.mockImplementation((table: string) => {
      if (table === "email_send_attempts") {
        return makeChain({
          maybeSingle: attemptRow({
            send_method: "smtp",
            provider_message_id: "smtp-1"
          })
        });
      }
      return makeChain();
    });

    const { isSmtpSentMessageId } = await import("./email-delivery-markers");
    await expect(isSmtpSentMessageId("smtp-1")).resolves.toBe(true);
  });
  it.each([false, true])("keeps the rich forward and its original files when editing an existing draft: %s", async (existing) => {
    let insertedDraft: Row | undefined;
    let insertedAttachments: Row[] | undefined;
    const richMessage = {
      ...messageRow,
      text_body: "START A LESSON\nhttps://example.com/lesson",
      html_body: '<table width="600"><tr><td><h1>Stay on track</h1><img src="cid:logo@example.com" alt="Logo"><img src="cid:missing@example.com" alt="Missing"><img src="https://tracker.example.com/pixel.gif" width="1" height="1"><script>alert(1)</script></td></tr></table>',
      attachment_summaries: [{ id: "logo" }, { id: "report" }]
    };
    let draftReads = 0;
    const localUpload = { id: "local", draft_id: "draft-rich", filename: "added.txt", content_type: "text/plain", size_bytes: 5, storage_path: "user-1/drafts/draft-rich/local" };
    const attachmentQuery = makeChain({
      array: existing ? [localUpload] : [],
      onInsert: row => { insertedAttachments = row as unknown as Row[]; }
    });

    fromMock.mockImplementation((table: string) => {
      if (table === "email_messages") return makeChain({ maybeSingle: richMessage });
      if (table === "email_attachments") {
        return makeChain({
          array: [
            { filename: "logo.png", content_type: "image/png", size_bytes: 512, content_id: "logo@example.com", storage_bucket: "email-attachments", storage_path: "message-1/logo.png" },
            { filename: "report.pdf", content_type: "application/pdf", size_bytes: 1024, content_id: null, storage_bucket: "email-attachments", storage_path: "message-1/report.pdf" }
          ]
        });
      }
      if (table === "email_drafts") {
        draftReads += 1;
        if (draftReads === 1) return makeChain({ maybeSingle: existing ? { id: "draft-rich", state: "draft", updated_at: "reviewed" } : null });
        return makeChain({
          single: {
            id: "draft-rich",
            provider: "gmail",
            draft_kind: "forward",
            to_email: "recipient@example.com",
            cc_emails: [],
            bcc_emails: [],
            reply_mode: "sender_only",
            from_email: "creator@gmail.com",
            subject: "Fwd: Can you reply?",
            summary: "Forward message",
            suggested_reply: "Forwarded message",
            action_items: [],
            state: "pending",
            last_error: null,
            updated_at: "2026-08-11T00:00:00.000Z",
            email_messages: richMessage
          },
          onUpdate: row => { insertedDraft = row; },
          onInsert: (row) => {
            insertedDraft = row;
          }
        });
      }
      if (table === "email_draft_attachments") return attachmentQuery;
      return makeChain();
    });

    const { savePendingEmailDraftFromForward } = await import("./email-drafts");
    const saved = await savePendingEmailDraftFromForward({
      userId: "user-1",
      messageId: messageRow.id,
      toEmails: [
        "primary@example.com",
        "second@example.com",
        "PRIMARY@example.com",
      ],
      ccEmails: ["second@example.com", "copy@example.com"],
      bccEmails: [
        "primary@example.com",
        "copy@example.com",
        "private@example.com",
      ],
      note: "Updatesr review.",
      connectorFromEmail: "creator@gmail.com",
      provider: "gmail"
    });

    expect(saved.attachments).toEqual(existing ? [{ id: "local", filename: "added.txt", contentType: "text/plain", size: 5 }] : []);
    expect(attachmentQuery.delete).not.toHaveBeenCalled();
    expect(attachmentQuery.upsert).toHaveBeenCalledWith(expect.any(Array), { onConflict: "user_id,draft_id,storage_path" });
    expect(insertedDraft).toEqual(expect.objectContaining({
      to_email: "primary@example.com",
      to_emails: ["primary@example.com", "second@example.com"],
      cc_emails: ["copy@example.com"],
      bcc_emails: ["private@example.com"],
    }));
    const richHtml = String(insertedDraft?.forward_html_body ?? "");
    const contentId = richHtml.match(/cid:(forward-[a-f0-9-]+@albarque\.local)/i)?.[1];
    expect(richHtml).toContain("Stay on track");
    expect(richHtml).toContain("Updatesr review.");
    expect(richHtml).toContain("[inline image unavailable]");
    expect(richHtml).not.toContain("<script");
    expect(richHtml).not.toContain("pixel.gif");
    expect(contentId).toBeTruthy();
    expect(insertedAttachments).toEqual(expect.arrayContaining([
      expect.objectContaining({ filename: "logo.png", content_id: contentId }),
      expect.objectContaining({ filename: "report.pdf", content_id: null })
    ]));
  });

  it("returns immutable creation and successful send timestamps with a narrow tenant-scoped query", async () => {
    const draftQuery = makeChain({ array: [{ ...sendClaimRow, id: "draft-1", action_items: [], state: "delivered", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-10-20T00:00:00Z", email_messages: null }] });
    const attemptQuery = makeChain({ array: [{ draft_id: "draft-1", completed_at: "2026-10-01T00:00:00Z" }] });
    fromMock.mockImplementation((table: string) => table === "email_drafts" ? draftQuery : table === "email_send_attempts" ? attemptQuery : makeChain({ array: [] }));
    const { listEmailMailboxDrafts } = await import("./email-drafts");
    await expect(listEmailMailboxDrafts("user-1", "sent")).resolves.toMatchObject([{ createdAt: "2026-01-01T00:00:00Z", sentAt: "2026-10-01T00:00:00Z" }]);
    expect(draftQuery.eq).toHaveBeenCalledWith("user_id", "user-1");
    expect(attemptQuery.eq).toHaveBeenCalledWith("user_id", "user-1");
    expect(attemptQuery.eq).toHaveBeenCalledWith("status", "succeeded");
    expect(draftQuery.select).not.toHaveBeenCalledWith("*, email_messages(*)");
  });

  it("upgrades existing degraded email_attachments rows on clean ingest and recovers degraded incoming names from same-owner hash matches", async () => {
    const { createHash } = await import("node:crypto");
    const bytes = Buffer.from("SHARED_XLSX_CONTENT");
    const sha = createHash("sha256").update(bytes).digest("hex");
    const cleanFilename = "【林さん】02_契約条件変更届（RA・研究補助者）.xlsx";
    const garbledFilename = "?????02_??????? ?RA???????.xlsx";
    const routeRow = {
      user_id: "user-1",
      route_key: "rte_att_recovery",
      agent_email: "om-rte_att_recovery@albarque.com",
      forwarding_verified: true,
      verification_token: null
    };

    const existingDegradedRow = {
      id: "att-existing-degraded",
      message_id: "msg-clean-in",
      filename: garbledFilename,
      provider_attachment_id: "prov-shared",
      storage_path: "user-1/msg-clean-in/att-existing-degraded.xlsx",
      content_sha256: sha
    };
    const upgradeChain = makeChain({ array: [existingDegradedRow] });
    storageFromMock.mockReturnValue({ upload: vi.fn().mockResolvedValue({ error: null }) });
    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") return makeChain({ maybeSingle: routeRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      if (table === "email_messages") {
        return makeChain({ maybeSingle: null, single: { id: "msg-clean-in", status: "received", triage_summary: "clean" } });
      }
      if (table === "email_attachments") return upgradeChain;
      return makeChain({ array: [] });
    });

    const { routeInboundEmail } = await import("./email-inbound-routing");
    await routeInboundEmail({
      resendEmailId: "gmail:clean-upgrade-test",
      routeKey: routeRow.route_key,
      from: "Sender <sender@example.com>",
      to: [routeRow.agent_email],
      cc: [],
      bcc: [],
      subject: "Clean attachment arrival",
      text: "Please review.",
      messageId: "clean-upgrade@example.com",
      references: [],
      receivedAt: "2026-11-16T00:00:00Z",
      attachments: [
        {
          id: "prov-shared",
          filename: cleanFilename,
          contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          disposition: `attachment; filename*=UTF-8''${encodeURIComponent(cleanFilename)}`
        }
      ]
    }, { attachmentBytesById: new Map([["prov-shared", bytes]]) });

    expect(upgradeChain.update).toHaveBeenCalledWith({ filename: cleanFilename });
    expect(upgradeChain.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ filename: cleanFilename, content_sha256: sha })],
      { onConflict: "user_id,message_id,content_sha256", ignoreDuplicates: true }
    );

    const recoverChain = makeChain({
      array: [
        {
          id: "att-existing-clean",
          message_id: "msg-clean-in",
          filename: cleanFilename,
          provider_attachment_id: "prov-other",
          storage_path: "user-1/msg-clean-in/att-existing-clean.xlsx",
          content_sha256: sha
        }
      ]
    });
    fromMock.mockImplementation((table: string) => {
      if (table === "email_routes") return makeChain({ maybeSingle: routeRow });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      if (table === "email_messages") {
        return makeChain({ maybeSingle: null, single: { id: "msg-garbled-in", status: "received", triage_summary: "garbled" } });
      }
      if (table === "email_attachments") return recoverChain;
      return makeChain({ array: [] });
    });

    await routeInboundEmail({
      resendEmailId: "gmail:degraded-recover-test",
      routeKey: routeRow.route_key,
      from: "Sender <sender@example.com>",
      to: [routeRow.agent_email],
      cc: [],
      bcc: [],
      subject: "Degraded attachment arrival",
      text: "Please review.",
      messageId: "degraded-recover@example.com",
      references: [],
      receivedAt: "2026-11-16T01:00:00Z",
      attachments: [
        {
          id: "prov-garbled-new",
          filename: garbledFilename,
          contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          disposition: `attachment; filename="${garbledFilename}"`
        }
      ]
    }, { attachmentBytesById: new Map([["prov-garbled-new", bytes]]) });

    expect(recoverChain.upsert).toHaveBeenCalledWith(
      [expect.objectContaining({ filename: cleanFilename, content_sha256: sha })],
      { onConflict: "user_id,message_id,content_sha256", ignoreDuplicates: true }
    );
  });

  it("retrieves related email threads and parsed attachment contents when drafting, and keeps review summaries concise", async () => {
    const targetMsg = {
      ...messageRow,
      id: "00000000-0000-4000-8000-000000000099",
      subject: "RAの雇用申請に際し、週所定時間のご確認",
      text_body: "どの契約を変更されたか確認させてください。",
      attachment_summaries: [],
    };
    const otherThreadMsg = {
      id: "00000000-0000-4000-8000-000000000100",
      sender: "Morita <morita@example.com>",
      subject: "Re: RA勤務時間の変更",
      text_body: "変更届を添付しました。",
      received_at: "2026-11-20T09:00:00Z",
      direction: "outgoing",
      source_version: "v-100",
      gmail_thread_id: "thread-morita",
      account_key: "acc-1",
      thread_key: "thread-morita",
    };
    const attachmentBytes = Buffer.from("Contract: Morita RA\nChanged hours: 9h -> 4h10m/week\nEffective: 2026-12-01", "utf8");
    const { createHash } = await import("node:crypto");
    const sha256 = createHash("sha256").update(attachmentBytes).digest("hex");
    const attRow = {
      id: "att-morita-1",
      message_id: otherThreadMsg.id,
      filename: "契約条件変更届.txt",
      content_type: "text/plain",
      size_bytes: attachmentBytes.length,
      storage_bucket: "email-attachments",
      storage_path: `user-1/${otherThreadMsg.id}/att-morita-1.txt`,
      content_sha256: sha256,
      disposition: "attachment",
      content_id: null,
    };

    storageFromMock.mockReturnValue({
      download: vi.fn().mockResolvedValue({
        data: {
          size: attachmentBytes.length,
          arrayBuffer: async () => attachmentBytes.buffer.slice(attachmentBytes.byteOffset, attachmentBytes.byteOffset + attachmentBytes.byteLength),
        },
        error: null,
      }),
    });

    rpcMock.mockImplementation(async (name: string) => {
      if (name === "om_updates_search_email_evidence") {
        return {
          data: [
            { ...targetMsg, source_version: "v-99", gmail_thread_id: "thread-target", account_key: "acc-1", thread_key: "thread-target" },
            otherThreadMsg,
          ],
          error: null,
        };
      }
      if (name === "om_updates_email_thread_state") {
        return {
          data: {
            states: [
              { accountKey: "acc-1", threadKey: "thread-target", incoming: { id: targetMsg.id, version: "v-99", accountRevision: null }, outgoing: null },
              { accountKey: "acc-1", threadKey: "thread-morita", incoming: null, outgoing: { id: otherThreadMsg.id, version: "v-100", accountRevision: null } },
            ],
            sources: [
              { ...targetMsg, source_version: "v-99", gmail_thread_id: "thread-target", account_key: "acc-1", thread_key: "thread-target" },
              otherThreadMsg,
            ],
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const inserts: Row[] = [];
    let draftCall = 0;
    runtimeRunMock
      .mockResolvedValueOnce({
        emailDraft: {
          summary: "Explains the Morita RA reduction to 4h10m.",
          suggestedReply: "森田先生のRA契約を週9時間から週4時間10分に短縮する手続きを行いました。",
          actionItems: [],
        },
        citations: [],
        proposedMutations: [],
        memoryWrites: [],
      })
      .mockResolvedValueOnce({
        reply: JSON.stringify({
          drafts: [{ verified: false, edits: [], uncertainties: ["Confirm effective date with office."] }],
        }),
        citations: [],
        proposedMutations: [],
      });

    fromMock.mockImplementation((table: string) => {
      if (table === "email_drafts") {
        draftCall += 1;
        if (draftCall === 1) return makeChain({ maybeSingle: null });
        const chain = makeChain({ onInsert: (row) => inserts.push(row) });
        chain.single = vi.fn(() => ({
          data: { id: "draft-with-context", ...inserts[0], user_id: "user-1", message_id: targetMsg.id, email_messages: targetMsg },
          error: null,
        }));
        return chain;
      }
      if (table === "email_messages") return makeChain({ single: targetMsg });
      if (table === "email_connectors") return makeChain({ maybeSingle: connectorRow });
      if (table === "email_attachments") return makeChain({ array: [attRow] });
      return makeChain();
    });

    const { generateDraftForEmailMessage } = await import("./email-drafts");
    const savedDraft = await generateDraftForEmailMessage("user-1", targetMsg.id);

    const draftCallArgs = runtimeRunMock.mock.calls[0][0];
    expect(draftCallArgs.emailChatContext?.messages).toEqual([
      expect.objectContaining({
        messageId: otherThreadMsg.id,
        bodyExcerpt: expect.stringContaining("Changed hours: 9h -> 4h10m/week"),
      }),
    ]);
    const reviewerPrompt = runtimeRunMock.mock.calls[1][1].backgroundPrompt;
    expect(reviewerPrompt).toContain("Changed hours: 9h -> 4h10m/week");
    expect(savedDraft.summary).toBe(
      "Email draft needs review: Confirm effective date with office.\nExplains the Morita RA reduction to 4h10m.",
    );
  });
});
