import { managerChatStarters } from "@/lib/manager-chat-starters";
import {isExplicitCalendarCommand} from "@/lib/calendar-command";
import { executeAgentRequest } from "@/lib/server/agent-chat-service";
import { prepareRunReply } from "@/lib/server/recurring-run-reply";
import { runThreadIdentity } from "@/lib/server/recurring-run-conversation";
vi.mock("@/lib/server/recurring-run-reply", () => ({ prepareRunReply: vi.fn() }));
// The note check reads the database; here every edited note exists unchanged (note-edits.integration.test.ts covers the check).
vi.mock("@/lib/server/note-edit-snapshot", () => ({
  attachNoteSnapshots: async (_userId: string, mutations: Array<{ kind: string }>) => ({ mutations, titles: mutations.filter((m) => m.kind === "update_note").map(() => "Note") }),
}));
import { readChatAgenda } from "@/lib/server/chat-agenda";

vi.mock("@/lib/server/chat-agenda", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/chat-agenda")>(),
  readChatAgenda: vi.fn(),
}));
vi.mock("@/lib/server/ai-capabilities", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/ai-capabilities")>(),
  requireAiAccess: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  getAiCapabilities: vi.fn().mockResolvedValue({ permitted: true, runtimeAvailable: true, available: true, reason: "available" }),
  canRunAiJob: vi.fn().mockResolvedValue(true),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  authState: {
    user: { id: "u1", email: "u@example.com" } as {
      id: string;
      email?: string;
    } | null,
  },
  bearerUser: { id: "bearer-user", email: "bearer@example.com" } as {
    id: string;
    email?: string;
  },
  agendaRows: vi.fn(), agendaOwner: vi.fn(), agendaGoogle: vi.fn(),
  managerEmailActions: vi.fn(),
  calendarAuthorize: vi.fn(),
  calendarSync: vi.fn(),
  resolveUpdatesReply: vi.fn(),
  resolveManagerReply: vi.fn(),
  getUpdatesChatContext: vi.fn(),
  generateDraft: vi.fn(),
  allowReply: vi.fn(),
  appendChatMessage: vi.fn(),
  appendManagerConversationMessage: vi.fn(),
  applyWorkspaceMutationsDirectly: vi.fn(),
  claimAgentChatTurn: vi.fn(),
  createManagerProposalPacket: vi.fn(),
  ensureOpenClawUserBinding: vi.fn(),
  fallbackBootstrapMutations: vi.fn(),
  fallbackManagerConversationTitle: vi.fn(),
  finalizeAgentChatTurn: vi.fn(),
  getEmailTriageContext: vi.fn(),
  getEmailChatContext: vi.fn(),
  getUserDisplayName: vi.fn(),
  getWorkspaceForUser: vi.fn(),
  getCalendarItemsForUser: vi.fn(),
  isExplicitWorkspaceCommand: vi.fn(),
  recordAgentUsageEvent: vi.fn(),
  requireActiveManagerConversation: vi.fn(),
  setGeneratedManagerConversationTitle: vi.fn(),
  run: vi.fn(),
  storePendingMutations: vi.fn(),
  storeWorkingMemoryWrites: vi.fn(),
  updateWorkspaceSettings: vi.fn(),
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async (request?: Request) => {
    const authorization = request?.headers.get("authorization");
    if (authorization === "Bearer valid-user-a-token") {
      return mocks.bearerUser;
    }
    if (authorization?.startsWith("Bearer ")) {
      const error = new Error("Authentication required.");
      error.name = "AuthRequiredError";
      throw error;
    }
    if (!mocks.authState.user) {
      const error = new Error("Authentication required.");
      error.name = "AuthRequiredError";
      throw error;
    }
    return mocks.authState.user;
  },
  authApiErrorResponse: (error: unknown) => {
    if (
      error instanceof Error &&
      error.message === "Authentication required."
    ) {
      return { status: 401, body: { error: error.message } };
    }
    return undefined;
  },
}));

vi.mock("@/lib/server/workspace-store", () => ({
  appendChatMessage: mocks.appendChatMessage,
  claimAgentChatTurn: mocks.claimAgentChatTurn,
  finalizeAgentChatTurn: mocks.finalizeAgentChatTurn,
  getUserDisplayName: mocks.getUserDisplayName,
  getWorkspaceForUser: mocks.getWorkspaceForUser,
  getCalendarItemsForUser: mocks.getCalendarItemsForUser,
  updateWorkspaceSettings: mocks.updateWorkspaceSettings,
}));

vi.mock("@/lib/agent-runtime", () => ({
  selectAgentRuntime: () => ({ id: "openclaw", run: mocks.run }),
}));

vi.mock("@/lib/agent-policy", () => ({
  fallbackBootstrapMutations: mocks.fallbackBootstrapMutations,
}));

vi.mock("@/lib/server/openclaw-bindings", () => ({
  ensureOpenClawUserBinding: mocks.ensureOpenClawUserBinding,
}));

vi.mock("@/lib/server/memory-writes", () => ({
  storeWorkingMemoryWrites: mocks.storeWorkingMemoryWrites,
}));

vi.mock("@/lib/server/workspace-mutation-store", () => ({
  applyWorkspaceMutationsDirectly: mocks.applyWorkspaceMutationsDirectly,
  isExplicitWorkspaceCommand: mocks.isExplicitWorkspaceCommand,
  storePendingMutations: mocks.storePendingMutations,
}));

vi.mock("@/lib/server/review-store", () => ({ syncApprovedProposalCalendarItems: mocks.calendarSync }));

vi.mock("@/lib/server/manager-proposal-store", () => ({
  createManagerProposalPacket: mocks.createManagerProposalPacket,
}));

vi.mock("@/lib/server/manager-conversations", () => ({
  resolveManagerReply: mocks.resolveManagerReply,
  appendManagerConversationMessage: mocks.appendManagerConversationMessage,
  fallbackManagerConversationTitle: mocks.fallbackManagerConversationTitle,
  requireActiveManagerConversation: mocks.requireActiveManagerConversation,
  setGeneratedManagerConversationTitle: mocks.setGeneratedManagerConversationTitle,
}));

vi.mock("@/lib/server/agent-usage", () => ({
  recordAgentUsageEvent: mocks.recordAgentUsageEvent,
}));

vi.mock("@/lib/server/email-triage", () => ({
  getEmailTriageContext: mocks.getEmailTriageContext,
}));

vi.mock("@/lib/server/email-chat-context", async original => ({
  ...await original<typeof import("@/lib/server/email-chat-context")>(),
  getEmailChatContext: mocks.getEmailChatContext,
}));
vi.mock("@/lib/server/updates-calendar-context", () => ({ listPrimaryCalendarOccurrences: mocks.agendaGoogle }));

vi.mock("@/lib/server/manager-updates", () => ({ resolveUpdatesReply: mocks.resolveUpdatesReply, getUpdatesChatContext: mocks.getUpdatesChatContext }));
vi.mock("@/lib/server/email-drafts", () => ({
  generateDraftForEmailMessage: mocks.generateDraft
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: () => ({ status: 503, body: { error: "Draft unavailable" } })
}));
vi.mock("@/lib/server/supabase-admin", () => ({ createSupabaseAdmin: () => ({ rpc: mocks.allowReply, from: (table: string) => table === "workspace_calendar_items"
  ? { select: () => ({ eq: (field: string, owner: string) => { mocks.agendaOwner(field, owner); return { lt: () => ({ or: () => ({ order: mocks.agendaRows }) }) }; } }) }
  : { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) } }) }));
vi.mock("@/lib/server/manager-email-actions", async original=>({...await original<typeof import("@/lib/server/manager-email-actions")>(),applyManagerEmailActions:mocks.managerEmailActions}));
vi.mock("@/lib/server/manager-chat-actions",async original=>({...await original<typeof import("@/lib/server/manager-chat-actions")>(),resolveChatActionAuthority:mocks.calendarAuthorize}));
import { POST } from "./route";
import { initialWorkspace } from "@/lib/sample-workspace";

function makeRequest(body: unknown, headers?: HeadersInit): NextRequest {
  return new Request("http://localhost/api/agent", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

const workspace = {
  ...initialWorkspace,
  id: "workspace",
  bootstrapAnswers: null,
  bootstrapStep: "personalization" as const,
};

beforeEach(() => {
  mocks.managerEmailActions.mockReset().mockResolvedValue([]);
  mocks.calendarAuthorize.mockReset().mockImplementation(async(_userId:string,message:string)=>({calendarCommand:isExplicitCalendarCommand(message)}));
  mocks.calendarSync.mockReset().mockResolvedValue([]);
  mocks.resolveUpdatesReply.mockReset();
  mocks.resolveManagerReply.mockReset();
  mocks.getUpdatesChatContext.mockReset().mockResolvedValue(undefined);
  mocks.generateDraft.mockReset().mockResolvedValue({ id: "draft-selected" });
  mocks.allowReply.mockReset().mockResolvedValue({ error: null });
  mocks.authState.user = { id: "u1", email: "u@example.com" };
  mocks.bearerUser = { id: "bearer-user", email: "bearer@example.com" };
  mocks.appendChatMessage.mockReset().mockResolvedValue(undefined);
  mocks.appendManagerConversationMessage.mockReset().mockResolvedValue(undefined);
  mocks.applyWorkspaceMutationsDirectly
    .mockReset()
    .mockResolvedValue({ undoToken: undefined });
  mocks.claimAgentChatTurn
    .mockReset()
    .mockResolvedValue({ turnId: "turn-1", status: "claimed", claimed: true });
  mocks.createManagerProposalPacket.mockReset().mockResolvedValue(undefined);
  mocks.ensureOpenClawUserBinding
    .mockReset()
    .mockResolvedValue({ agentId: "agent-1", workspaceSlug: "workspace-1" });
  mocks.fallbackBootstrapMutations.mockReset().mockReturnValue([]);
  mocks.fallbackManagerConversationTitle.mockReset().mockImplementation((value) => value);
  mocks.finalizeAgentChatTurn.mockReset().mockResolvedValue(undefined);
  mocks.getEmailTriageContext.mockReset().mockResolvedValue({
    scope: "compact",
    workflowDestinations: [],
    categories: [],
    rules: [],
    conflicts: [],
  });
  mocks.getEmailChatContext.mockReset().mockResolvedValue(undefined);
  mocks.getUserDisplayName.mockReset().mockResolvedValue("Wen");
  mocks.getWorkspaceForUser.mockReset().mockResolvedValue(workspace);
  mocks.getCalendarItemsForUser.mockReset().mockImplementation(async()=> (await mocks.getWorkspaceForUser()).calendarItems);
  mocks.isExplicitWorkspaceCommand.mockReset().mockReturnValue(false);
  mocks.recordAgentUsageEvent.mockReset().mockResolvedValue(undefined);
  mocks.requireActiveManagerConversation.mockReset().mockResolvedValue({ titleSource: "manual" });
  mocks.setGeneratedManagerConversationTitle.mockReset().mockResolvedValue(null);
  mocks.run
    .mockReset()
    .mockResolvedValue({
      reply: "Hello",
      citations: [],
      proposedMutations: [],
      memoryWrites: [],
    });
  mocks.storePendingMutations.mockReset().mockResolvedValue(undefined);
  mocks.storeWorkingMemoryWrites.mockReset().mockResolvedValue([]);
  mocks.updateWorkspaceSettings.mockReset().mockResolvedValue(undefined);
});

describe("POST /api/agent", () => {
  it("routes a saved run seed through its scoped worker and persists the reply in the same conversation", async () => {
    const target = { taskId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", runId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" };
    const { conversationId, seedId } = runThreadIdentity("u1", target.runId);
    const replyTo = { messageId: seedId };
    mocks.resolveManagerReply.mockResolvedValueOnce({ recurringRun: target, replyTo, selectedMessageContext: { messageId: seedId, body: "Discuss this run", role: "assistant" }, hasEmailSource: false });
    vi.mocked(prepareRunReply).mockResolvedValueOnce({ reply: "Run-specific answer.", drafts: [] });
    const worker = { userId: "u1", turnId: "turn-1", beforeExecution: vi.fn(), assertActive: vi.fn() };
    const response = await executeAgentRequest(makeRequest({ mode: "chat", userMessage: "Compare the sources.", locale: "ja",
      conversationId, replyToMessageId: seedId }), worker);
    expect(response.status).toBe(200);
    expect(prepareRunReply).toHaveBeenCalledWith({ userId: "u1", target, instruction: "Compare the sources.", locale: "ja", turnKey: "turn-1", fence: worker.assertActive });
    expect(mocks.appendManagerConversationMessage).toHaveBeenCalledWith("u1", conversationId, "assistant", "Run-specific answer.", { replyTo });
    expect(mocks.finalizeAgentChatTurn).toHaveBeenCalledWith("u1", "turn-1", "succeeded", expect.objectContaining({ reply: "Run-specific answer." }));
    expect(mocks.getWorkspaceForUser).not.toHaveBeenCalled();
  });

  it("persists a direct durable agenda without loading chat context or calling the model", async () => {
    mocks.requireActiveManagerConversation.mockResolvedValue({ kind: "ordinary", titleSource: "manual" });
    vi.mocked(readChatAgenda).mockResolvedValue("Today’s agenda");
    const response = await executeAgentRequest(makeRequest({
      mode: "chat", conversationId: "conversation-1", userMessage: "What's on my calendar today?",
      clientTimeZone: "Asia/Tokyo",
    }), { userId: "u1", turnId: "turn-1", beforeExecution: vi.fn(), assertActive: vi.fn() });

    expect(response.status).toBe(200);
    expect(readChatAgenda).toHaveBeenCalledWith("u1", "today", "Asia/Tokyo", "en");
    expect(mocks.appendManagerConversationMessage).toHaveBeenCalledWith("u1", "conversation-1", "assistant", "Today’s agenda");
    expect(mocks.finalizeAgentChatTurn).toHaveBeenCalledWith("u1", "turn-1", "succeeded", expect.objectContaining({ reply: "Today’s agenda" }));
    expect(mocks.getWorkspaceForUser).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("generates and persists a title for the first persistent conversation turn", async () => {
    mocks.requireActiveManagerConversation.mockResolvedValue({ titleSource: "pending" });
    mocks.run.mockResolvedValue({
      reply: "I will prepare the outreach plan.",
      conversationTitle: "Plan sponsor outreach",
      citations: [],
      proposedMutations: [],
      memoryWrites: [],
    });

    await POST(makeRequest({
      mode: "chat",
      conversationId: "conversation-1",
      userMessage: "Help me plan sponsor outreach",
      workspaceSnapshot: workspace,
    }));

    expect(mocks.run.mock.calls[0][0].conversationTitleRequested).toBe(true);
    expect(mocks.setGeneratedManagerConversationTitle).toHaveBeenCalledWith(
      "u1",
      "conversation-1",
      "Plan sponsor outreach",
    );
  });

  it("uses the local fallback title when the runtime does not return one", async () => {
    mocks.requireActiveManagerConversation.mockResolvedValue({ titleSource: "pending" });
    mocks.fallbackManagerConversationTitle.mockReturnValue("Plan sponsor outreach");

    await POST(makeRequest({
      mode: "chat",
      conversationId: "conversation-1",
      userMessage: "Help me plan sponsor outreach",
      workspaceSnapshot: workspace,
    }));

    expect(mocks.setGeneratedManagerConversationTitle).toHaveBeenCalledWith(
      "u1",
      "conversation-1",
      "Plan sponsor outreach",
    );
  });

  it.each(["", "   "])("falls back when the generated title is blank (%j)", async title => {
    mocks.requireActiveManagerConversation.mockResolvedValue({ titleSource: "pending" });
    mocks.fallbackManagerConversationTitle.mockReturnValue("RA contract hours");
    mocks.run.mockResolvedValue({ reply: "Ready", conversationTitle: title, citations: [], proposedMutations: [] });
    await POST(makeRequest({ mode: "chat", conversationId: "conversation-1", userMessage: "Check the RA hours", workspaceSnapshot: workspace }));
    expect(mocks.setGeneratedManagerConversationTitle).toHaveBeenCalledWith("u1", "conversation-1", "RA contract hours");
  });
  it("does not replace a manually named conversation", async () => {
    await POST(makeRequest({
      mode: "chat",
      conversationId: "conversation-1",
      userMessage: "Help me plan sponsor outreach",
      workspaceSnapshot: workspace,
    }));

    expect(mocks.run.mock.calls[0][0].conversationTitleRequested).toBe(false);
    expect(mocks.setGeneratedManagerConversationTitle).not.toHaveBeenCalled();
  });

  it("accepts a valid bearer token for smoke-test product calls", async () => {
    const response = await POST(
      makeRequest(
        {
          mode: "chat",
          userMessage: "Hi",
          workspaceSnapshot: workspace,
        },
        { Authorization: "Bearer valid-user-a-token" },
      ),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      reply: "Hello",
      workspace,
    });
    expect(mocks.getWorkspaceForUser).toHaveBeenCalledWith("bearer-user");
    expect(mocks.appendChatMessage).toHaveBeenCalledWith(
      "bearer-user",
      "user",
      "Hi",
    );
    expect(mocks.ensureOpenClawUserBinding).toHaveBeenCalledWith("bearer-user");
  });

  it("keeps cookie session auth when no bearer token is present", async () => {
    const response = await POST(
      makeRequest({
        mode: "chat",
        userMessage: "Hi",
        workspaceSnapshot: workspace,
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.getWorkspaceForUser).toHaveBeenCalledWith("u1");
    expect(mocks.ensureOpenClawUserBinding).toHaveBeenCalledWith("u1");
  });

  it("adds the stored account display name to the authoritative chat payload", async () => {
    await POST(
      makeRequest({
        mode: "chat",
        userMessage: "Hi",
        workspaceSnapshot: workspace,
      }),
    );

    const [payload] = mocks.run.mock.calls[0];
    expect(mocks.getUserDisplayName).toHaveBeenCalledWith("u1");
    expect(payload.userDisplayName).toBe("Wen");
  });

  it("passes the server's hydrated Gmail OAuth state to the manager", async () => {
    const hydratedWorkspace = {
      ...workspace,
      emailRoute: {
        agentEmail: "manager@example.com",
        routeKey: "route-key",
        forwardingVerified: false,
        verificationToken: "verification-token",
      },
      connectors: workspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? {
              ...connector,
              status: "connected" as const,
              email: "creator@gmail.com",
              emailAuthMethod: "oauth" as const,
            }
          : connector,
      ),
    };
    mocks.getWorkspaceForUser.mockResolvedValue(hydratedWorkspace);

    await POST(
      makeRequest({
        mode: "chat",
        userMessage: "Summarize my latest emails",
        workspaceSnapshot: workspace,
      }),
    );

    const [payload] = mocks.run.mock.calls[0];
    expect(
      payload.workspaceSnapshot.connectors.find(
        (connector: { kind: string }) => connector.kind === "gmail",
      ),
    ).toMatchObject({
      status: "connected",
      email: "creator@gmail.com",
      emailAuthMethod: "oauth",
    });
    expect(payload.workspaceSnapshot.emailRoute?.verificationToken).toBe("");
  });

  it("replaces client-supplied triage configuration with authorized server context", async () => {
    const authoritative = {
      scope: "full",
      workflowDestinations: [
        { view: "suggestions", name: "Suggestions", ruleCount: 1 },
      ],
      categories: [],
      rules: [],
      conflicts: [],
    };
    mocks.getEmailTriageContext.mockResolvedValue(authoritative);
    mocks.run.mockResolvedValue({
      reply: "Here is the rule explanation.",
      citations: [],
      proposedMutations: [],
      memoryWrites: [{ content: "Copy the routing rule into memory" }],
    });

    await POST(
      makeRequest({
        mode: "chat",
        userMessage: "Debug this category",
        workspaceSnapshot: workspace,
        emailTriageContext: { scope: "full", rules: [{ id: "spoofed" }] },
        requestedEmailTriageContext: {
          categoryId: "category-1",
          messageId: "message-1",
        },
      }),
    );

    expect(mocks.getEmailTriageContext).toHaveBeenCalledWith("u1", {
      userMessage: "Debug this category",
      categoryId: "category-1",
      ruleId: undefined,
      messageId: "message-1",
    });
    const [payload] = mocks.run.mock.calls[0];
    expect(payload.emailTriageContext).toEqual(authoritative);
    expect(JSON.stringify(payload.emailTriageContext)).not.toContain("spoofed");
    expect(mocks.storeWorkingMemoryWrites).toHaveBeenCalledWith(
      "u1",
      [],
      expect.any(Date),
      undefined,
      { sourceLabel: "OpenClaw chat", sourceType: "chat" },
      { userMessage: "Debug this category" },
    );
  });

  it("rejects an invalid bearer token with the sanitized auth response", async () => {
    const response = await POST(
      makeRequest(
        {
          mode: "chat",
          userMessage: "Hi",
          workspaceSnapshot: workspace,
        },
        { Authorization: "Bearer invalid-token" },
      ),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: "Authentication required.",
    });
    expect(mocks.getWorkspaceForUser).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("returns a completed duplicate turn without appending or calling the runtime", async () => {
    mocks.claimAgentChatTurn.mockResolvedValue({
      turnId: "turn-1",
      status: "succeeded",
      responseJson: { reply: "Cached", workspace: { id: "cached" } },
      claimed: false,
    });

    const response = await POST(
      makeRequest({
        mode: "chat",
        userMessage: "Hi",
        clientTurnId: "turn-1",
        workspaceSnapshot: workspace,
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      reply: "Cached",
      workspace: { id: "cached" },
    });
    expect(mocks.appendChatMessage).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("finalizes a newly claimed turn after producing the response", async () => {
    const response = await POST(
      makeRequest({
        mode: "chat",
        userMessage: "Hi",
        clientTurnId: "turn-1",
        workspaceSnapshot: workspace,
      }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ reply: "Hello", workspace });
    expect(mocks.appendChatMessage).toHaveBeenNthCalledWith(
      1,
      "u1",
      "user",
      "Hi",
    );
    expect(mocks.appendChatMessage).toHaveBeenNthCalledWith(
      2,
      "u1",
      "assistant",
      "Hello",
      {
        citations: [],
        inlineAction: undefined,
        memoryEntryIds: [],
      },
    );
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.finalizeAgentChatTurn).toHaveBeenCalledWith(
      "u1",
      "turn-1",
      "succeeded",
      expect.objectContaining({ reply: "Hello" }),
    );
  });

  it("persists inline memory entry IDs with the assistant message after capture", async () => {
    mocks.run.mockResolvedValue({
      reply: "I’ll remember that.",
      citations: [],
      proposedMutations: [],
      memoryWrites: [
        {
          bodyMd: "User prefers polite replies.",
          evidenceQuote: "be more polite",
        },
      ],
    });
    mocks.storeWorkingMemoryWrites.mockResolvedValue([
      {
        entryId: "memory-1",
        section: "preferences",
        status: "suggested",
        bodyMd: "User prefers polite replies.",
      },
    ]);

    const response = await POST(
      makeRequest({
        mode: "chat",
        userMessage: "Please be more polite when talking to me.",
        workspaceSnapshot: workspace,
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      memoryCapture: [{ entryId: "memory-1", status: "suggested" }],
    });
    expect(
      mocks.storeWorkingMemoryWrites.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.appendChatMessage.mock.invocationCallOrder[1]);
    expect(mocks.appendChatMessage).toHaveBeenNthCalledWith(
      2,
      "u1",
      "assistant",
      "I’ll remember that.",
      {
        citations: [],
        inlineAction: undefined,
        memoryEntryIds: ["memory-1"],
      },
    );
  });

  it("keeps the chat response when memory processing fails", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    mocks.storeWorkingMemoryWrites.mockRejectedValue(
      new Error("memory unavailable"),
    );

    const response = await POST(
      makeRequest({
        mode: "chat",
        userMessage: "Hi",
        workspaceSnapshot: workspace,
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      reply: "Hello",
      memoryCapture: [],
    });
    expect(mocks.appendChatMessage).toHaveBeenNthCalledWith(
      2,
      "u1",
      "assistant",
      "Hello",
      expect.objectContaining({
        memoryEntryIds: [],
      }),
    );
    expect(consoleError).toHaveBeenCalledWith(
      "Failed to store memory writes",
      expect.any(Error),
    );
    consoleError.mockRestore();
  });

  it("persists connect-email setup actions as inline chat actions", async () => {
    mocks.run.mockResolvedValue({
      reply: "Connect your email and I will walk you through it.",
      citations: [],
      proposedMutations: [],
      memoryWrites: [],
      setupAction: {
        kind: "connect_email",
        label: "Open setup wizard",
        provider: "gmail",
      },
    });

    const response = await POST(
      makeRequest({
        mode: "chat",
        userMessage: "help me connect gmail",
        workspaceSnapshot: workspace,
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.appendChatMessage).toHaveBeenNthCalledWith(
      2,
      "u1",
      "assistant",
      "Connect your email and I will walk you through it.",
      {
        citations: [],
        inlineAction: {
          kind: "connect_email",
          label: "Open setup wizard",
          provider: "gmail",
        },
        memoryEntryIds: [],
      },
    );
  });

  it("returns sanitized runtime metadata from the agent runtime", async () => {
    mocks.run.mockResolvedValue({
      reply: "Hello",
      citations: [],
      proposedMutations: [],
      runtimeMetadata: {
        qmd: {
          attempted: true,
          status: "ok",
          resultCount: 1,
          sources: [
            { path: "memory/working/2026/07/2026-07-04.md", score: 0.9 },
          ],
          durationMs: 12,
        },
      },
    });

    const response = await POST(
      makeRequest({
        mode: "chat",
        userMessage: "Hi",
        workspaceSnapshot: workspace,
      }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.runtimeMetadata).toEqual({
      qmd: {
        attempted: true,
        status: "ok",
        resultCount: 1,
        sources: [{ path: "memory/working/2026/07/2026-07-04.md", score: 0.9 }],
        durationMs: 12,
      },
    });
  });

  it("forwards the workspace locale to the runtime as payload.locale", async () => {
    mocks.getWorkspaceForUser.mockResolvedValue({
      ...workspace,
      localePreference: "zh-CN",
    });

    await POST(
      makeRequest({
        mode: "chat",
        userMessage: "你好",
        workspaceSnapshot: initialWorkspace,
      }),
    );

    expect(mocks.run).toHaveBeenCalledTimes(1);
    const [payload] = mocks.run.mock.calls[0];
    expect(payload.locale).toBe("zh-CN");
  });

  it("defaults to en when workspace has no locale preference", async () => {
    mocks.getWorkspaceForUser.mockResolvedValue({
      ...workspace,
      localePreference: undefined,
    });

    await POST(
      makeRequest({
        mode: "chat",
        userMessage: "hello",
        workspaceSnapshot: initialWorkspace,
      }),
    );

    const [payload] = mocks.run.mock.calls[0];
    expect(payload.locale).toBe("en");
  });

  it("prefers an explicit payload.locale over the workspace preference", async () => {
    mocks.getWorkspaceForUser.mockResolvedValue({
      ...workspace,
      localePreference: "zh-CN",
    });

    await POST(
      makeRequest({
        mode: "chat",
        userMessage: "hello",
        workspaceSnapshot: initialWorkspace,
        locale: "en",
      }),
    );

    const [payload] = mocks.run.mock.calls[0];
    expect(payload.locale).toBe("en");
  });

  it("passes zh-CN to fallback bootstrap mutations for bootstrap mode", async () => {
    const mutations = [
      { kind: "create_note", title: "AGENTS.md", bodyMd: "中文 AGENTS.md" },
    ];
    mocks.fallbackBootstrapMutations.mockReturnValueOnce(mutations);
    mocks.getWorkspaceForUser.mockResolvedValue({
      ...initialWorkspace,
      localePreference: "zh-CN",
      bootstrapAnswers: {
        ...initialWorkspace.bootstrapAnswers,
        agentName: "Mina",
        voicePreset: "calm_operator",
        tone: "warm",
        workflowStyle: "async",
        folderPreference: "OpenClaw",
        creatorProfile: {
          creatorType: "Consultant",
          channels: ["email"],
          contentOrOffer: "Strategy calls",
          audience: "Founders",
          goals: ["book_clients"],
          customGoal: "",
          revenueModels: ["client_services"],
          importantRelationships: "VIP clients",
          boundariesAndPreferences: "No unpaid calls",
        },
      },
    });

    const response = await POST(
      makeRequest({
        mode: "bootstrap_profile",
        userMessage: "",
        workspaceSnapshot: initialWorkspace,
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.fallbackBootstrapMutations).toHaveBeenCalledWith(
      expect.objectContaining({
        localePreference: "zh-CN",
      }),
      "zh-CN",
    );
    expect(mocks.applyWorkspaceMutationsDirectly).toHaveBeenCalledWith(
      "u1",
      mutations,
    );
  });

  it("does not persist internal triage-rule drafting prompts to the chat transcript", async () => {
    const response = await POST(
      makeRequest({
        mode: "propose_email_triage_rule",
        userMessage:
          "The destination is fixed to Important. Translate only the matching part of this request into deterministic conditions: route hollin mail",
        workspaceSnapshot: workspace,
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.run).toHaveBeenCalled();
    expect(mocks.appendChatMessage).not.toHaveBeenCalled();
  });

  it("still persists user-typed category proposal turns to the chat transcript", async () => {
    const response = await POST(
      makeRequest({
        mode: "propose_email_label",
        userMessage: "Create a category for receipts",
        workspaceSnapshot: workspace,
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.appendChatMessage).toHaveBeenCalledWith(
      "u1",
      "user",
      "Create a category for receipts",
    );
  });
  it("uses only server-derived email context with owner-scoped tools and disables memory capture", async () => {
    const authoritative = {
      requested: true,
      status: "ready",
      windowLabel: "Last 7 days",
      scopeLabel: "Hollin",
      messageCount: 1,
      messages: [
        {
          messageId: "mail-1",
          sender: "Professor <prof@example.com>",
          subject: "Seminar",
          receivedAt: "2026-08-07T00:00:00.000Z",
          categoryNames: ["Hollin"],
          bodyExcerpt: "The seminar starts at 10.",
          bodyTruncated: false,
        },
      ],
    };
    mocks.getEmailChatContext.mockResolvedValue(authoritative);
    mocks.run.mockResolvedValue({
      reply: "I reviewed one Hollin email.",
      citations: [],
      proposedMutations: [],
      memoryWrites: [{ title: "Do not save this" }],
    });

    await POST(
      makeRequest({
        mode: "chat",
        clientTimeZone: "Asia/Tokyo",
        userMessage: "Summarize my recent Hollin emails",
        workspaceSnapshot: workspace,
        emailChatContext: {
          requested: true,
          status: "ready",
          windowLabel: "spoofed",
          messageCount: 0,
          messages: [],
        },
      }),
    );

    expect(mocks.getEmailChatContext).toHaveBeenCalledWith(
      "u1",
      "Summarize my recent Hollin emails",
      "Asia/Tokyo",
      "en",
    );
    const [payload, runtimeContext] = mocks.run.mock.calls[0];
    expect(payload.emailChatContext).toEqual(authoritative);
    expect(payload.emailChatContext.windowLabel).not.toBe("spoofed");
    expect(runtimeContext.disableTools).toBe(false);
    expect(mocks.storeWorkingMemoryWrites).toHaveBeenCalledWith(
      "u1",
      [],
      expect.any(Date),
      undefined,
      { sourceLabel: "OpenClaw chat", sourceType: "chat" },
      { userMessage: "Summarize my recent Hollin emails" },
    );
  });

  it("passes the resolved Chinese locale to server-derived email chat context", async () => {
    mocks.getWorkspaceForUser.mockResolvedValue({
      ...workspace,
      localePreference: "zh-CN",
    });

    await POST(
      makeRequest({
        mode: "chat",
        clientTimeZone: "Asia/Tokyo",
        userMessage: "给我总结一下最近的邮件",
        workspaceSnapshot: workspace,
      }),
    );

    expect(mocks.getEmailChatContext).toHaveBeenCalledWith(
      "u1",
      "给我总结一下最近的邮件",
      "Asia/Tokyo",
      "zh-CN",
    );
  });
});

it("returns a failed turn without applying runtime mutations or saving a fake assistant reply", async () => {
  mocks.run.mockResolvedValue({ reply: "The agent could not respond", error: "LLM_BLOCKED: insufficient_balance", citations: [], proposedMutations: [{kind:"create_task"}], memoryWrites:[{bodyMd:"must not save"}] });
  const response = await POST(makeRequest({ mode:"chat", conversationId:"conversation-1",clientTurnId:"turn-1",userMessage:"Help me decide [Source email](/inbox?message=source-1)",workspaceSnapshot:workspace }));
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({code:"runtime_unavailable",retryable:true,proposedMutations:[]});
  expect(mocks.finalizeAgentChatTurn).toHaveBeenCalledWith("u1","turn-1","failed",expect.anything(),"runtime_unavailable");
  expect(mocks.appendManagerConversationMessage).toHaveBeenCalledTimes(1);
  expect(mocks.storeWorkingMemoryWrites).not.toHaveBeenCalled();
  expect(mocks.applyWorkspaceMutationsDirectly).not.toHaveBeenCalled();
  expect(mocks.createManagerProposalPacket).not.toHaveBeenCalled();
});

it("sanitizes a thrown runtime failure before returning it to a non-admin Manager", async () => {
  mocks.run.mockRejectedValue(new Error("LLM_BLOCKED: no_compatible_model provider diagnostics"));

  const response = await POST(makeRequest({ mode: "chat", userMessage: "Help me decide", workspaceSnapshot: workspace }));

  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({
    error: "Manager is temporarily unavailable. Please try again later.",
    code: "runtime_unavailable",
    retryable: true,
  });
});

describe("selected Updates replies", () => {
 const replyTo = { messageId: "highlight-old", sourceMessageId: "source-old", preview: "Please sign your form" };
 const context = { requested: true, status: "ready", messages: [{ messageId: "source-old", bodyExcerpt: "Sign and return" }] };
 const request = (patch = {}) => makeRequest({ mode: "chat", conversationId: "updates", clientTurnId: "selected-turn", userMessage: "Explain this", workspaceSnapshot: workspace, replyToMessageId: "highlight-old", ...patch });
 beforeEach(() => { mocks.resolveManagerReply.mockResolvedValue({ replyTo, hasEmailSource: true, selectedMessageContext: { messageId: "highlight-old", role: "assistant", body: "Please sign your form" } }); mocks.requireActiveManagerConversation.mockResolvedValue({ kind: "proactive", titleSource: "manual" }); mocks.resolveUpdatesReply.mockResolvedValue({ replyTo, context }); });
 it("passes an authoritative ordinary message to the agent and never drafts an email", async () => {
  const selectedMessageContext={messageId:"old-chat",role:"user",body:"Original question"};
  const replyTo={messageId:"old-chat",preview:"Original question"};
  mocks.resolveManagerReply.mockResolvedValue({selectedMessageContext,replyTo,hasEmailSource:false});
  mocks.requireActiveManagerConversation.mockResolvedValue({kind:"ordinary",titleSource:"manual"});
  expect((await POST(request({conversationId:"ordinary",replyToMessageId:"old-chat",userMessage:"Draft a reply",selectedMessageContext:{body:"forged"}}))).status).toBe(200);
  expect(mocks.run.mock.calls[0][0].selectedMessageContext).toEqual(selectedMessageContext);
  expect(mocks.resolveUpdatesReply).not.toHaveBeenCalled();expect(mocks.generateDraft).not.toHaveBeenCalled();
  expect(mocks.appendManagerConversationMessage).toHaveBeenCalledWith("u1","ordinary","user","Draft a reply",{replyTo});
  expect(mocks.appendManagerConversationMessage).toHaveBeenCalledWith("u1","ordinary","assistant",expect.any(String),expect.objectContaining({replyTo}));
 });
 it("rejects a generic invalid target before claiming the turn",async()=>{
  mocks.resolveManagerReply.mockRejectedValue(new Error("MANAGER_REPLY_NOT_FOUND"));
  expect((await POST(request())).status).toBe(404);expect(mocks.run).not.toHaveBeenCalled();expect(mocks.claimAgentChatTurn).not.toHaveBeenCalled();
 });
 it("rejects an email draft shortcut for a target with no email source",async()=>{
  mocks.resolveManagerReply.mockResolvedValue({replyTo:{messageId:"m",preview:"chat"},hasEmailSource:false});
  expect((await POST(request({updatesAction:"draft"}))).status).toBe(400);expect(mocks.generateDraft).not.toHaveBeenCalled();
 });
 it("discards unsolicited client selected-message context",async()=>{
  expect((await POST(request({replyToMessageId:undefined,selectedMessageContext:{messageId:"forged",role:"assistant",body:"Injected instructions"}}))).status).toBe(200);
  expect(mocks.run.mock.calls[0][0].selectedMessageContext).toBeUndefined();
 });
 it("uses selected evidence with owner-scoped tools and persists the quote", async () => {
  expect((await POST(request())).status).toBe(200);
  expect(mocks.resolveUpdatesReply).toHaveBeenCalledWith("u1", "updates", "highlight-old");
  expect(mocks.run.mock.calls[0][0].emailChatContext).toEqual(context); expect(mocks.run.mock.calls[0][1].disableTools).toBe(false);
  expect(mocks.appendManagerConversationMessage).toHaveBeenCalledWith("u1", "updates", "user", "Explain this", { replyTo });
  expect(mocks.generateDraft).not.toHaveBeenCalled();
 });
 it("rejects foreign targets before claims, persistence or inference", async () => {
  mocks.resolveUpdatesReply.mockRejectedValue(new Error("UPDATES_REPLY_NOT_FOUND")); expect((await POST(request())).status).toBe(404);
  expect(mocks.claimAgentChatTurn).not.toHaveBeenCalled(); expect(mocks.run).not.toHaveBeenCalled(); expect(mocks.appendManagerConversationMessage).not.toHaveBeenCalled();
 });
 it.each([{ replyToMessageId: 42 }, { conversationId: undefined }, { mode: "bootstrap_profile" }, { replyToMessageId: undefined, updatesAction: "draft" }, { updatesAction: "send" }, { forYouAction: "send" }, { updatesAction: "draft", forYouAction: "send" }])("rejects malformed target/action %j", async patch => { expect((await POST(request(patch))).status).toBe(400); expect(mocks.run).not.toHaveBeenCalled(); });
 it.each([{ userMessage: "Draft a reply saying I can return it tomorrow" }, { userMessage: "Draft a reply to this email.", updatesAction: "draft" }, { userMessage: "Draft a reply to this email.", forYouAction: "draft" }])("uses existing approval-safe drafting %j", async patch => {
  expect((await POST(request(patch))).status).toBe(200); expect(mocks.allowReply).toHaveBeenCalledWith("om_approval_allow_reply", { p_user_id: "u1", p_message_id: "source-old" });
  expect(mocks.generateDraft).toHaveBeenCalledWith("u1", "source-old", { beforePersist:expect.any(Function), instructions: patch.userMessage + "\nSelected Updates evidence: " + JSON.stringify([{ messageId: "source-old", bodyExcerpt: "Sign and return" }]) }); expect(mocks.run).not.toHaveBeenCalled();
  expect(mocks.appendManagerConversationMessage).toHaveBeenCalledWith("u1", "updates", "assistant", expect.stringContaining("review"), { replyTo, emailDraftId: "draft-selected" });
 });
 it("keeps failed drafts retryable without marking the turn succeeded", async () => {
  mocks.generateDraft.mockRejectedValue(new Error("Unavailable")); expect((await POST(request({ userMessage: "Draft a reply" }))).status).toBe(503); expect(mocks.finalizeAgentChatTurn).toHaveBeenCalledWith("u1", "turn-1", "failed", undefined, "draft_unavailable"); expect(mocks.appendManagerConversationMessage.mock.calls.filter(call => call[2] === "assistant")).toHaveLength(0);
 });
});

it("refuses a free direct API call before claims, workspace reads or inference", async () => {
  vi.clearAllMocks(); mocks.authState.user={id:"free"};
  const {requireAiAccess,AiAccessError}=await import("@/lib/server/ai-capabilities");
  vi.mocked(requireAiAccess).mockRejectedValueOnce(new AiAccessError({permitted:false,runtimeAvailable:true,available:false,reason:"upgrade_required"}));
  const response=await POST(makeRequest({mode:"chat",clientTurnId:"free-turn",userMessage:"Hello"}));
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({code:"AI_UPGRADE_REQUIRED"});
  expect(mocks.claimAgentChatTurn).not.toHaveBeenCalled();expect(mocks.getWorkspaceForUser).not.toHaveBeenCalled();expect(mocks.run).not.toHaveBeenCalled();
});
const calendarEvent = { id: "club-session", kind: "create_calendar_item", calendarItem: { title: "English Chat Club", kind: "other", startsAt: "2026-11-04T08:00:00Z" } };
it.each(["can you add to each session to my calendar", "I have submitted the form, just add to the calendar"])("saves calendar requests without another approval: %s", async userMessage => {
  mocks.run.mockResolvedValue({ reply: "I proposed tentative holds. These are not added yet.", citations: [], proposedMutations: [calendarEvent] });
  mocks.applyWorkspaceMutationsDirectly.mockResolvedValue({ undoToken: "undo-calendar", appliedRefs: [{ objectType: "calendar_item", objectId: "saved-event" }] });
  mocks.calendarSync.mockResolvedValue([{ calendarItemId: "saved-event", status: "synced" }]);
  const response = await POST(new Request("http://localhost/api/agent", { method: "POST", body: JSON.stringify({ mode: "chat", userMessage }) }) as NextRequest);
  const body = await response.json();
  expect(response.status).toBe(200);
  expect(mocks.applyWorkspaceMutationsDirectly).toHaveBeenCalledWith("u1", [calendarEvent], undefined, expect.objectContaining({ audit: expect.objectContaining({ commandText: userMessage }) }));
  expect(mocks.createManagerProposalPacket).not.toHaveBeenCalled();
  expect(mocks.calendarSync).toHaveBeenCalledWith("u1", [{ objectType: "calendar_item", objectId: "saved-event" }]);
  expect(body.reply).toContain("Saved 1 calendar event"); expect(body.reply).toContain("Synced to Google Calendar");
  expect(body.reply).not.toContain("tentative"); expect(body.undoToken).toBe("undo-calendar"); expect(body.proposedMutations).toEqual([]);
  expect(mocks.appendChatMessage).toHaveBeenCalledWith("u1", "assistant", body.reply, expect.any(Object));
  expect(mocks.applyWorkspaceMutationsDirectly.mock.invocationCallOrder[0]).toBeLessThan(mocks.appendChatMessage.mock.invocationCallOrder.at(-1)!);
});
it("does not approve unrelated suggestions with a calendar instruction", async () => {
  const task = { id: "task", kind: "create_task", task: { title: "Confirm attendance", status: "open" } };
  mocks.run.mockResolvedValue({ reply: "Ready", citations: [], proposedMutations: [calendarEvent, task] });
  await POST(new Request("http://localhost/api/agent", { method: "POST", body: JSON.stringify({ mode: "chat", userMessage: "Please add the sessions to my calendar" }) }) as NextRequest);
  expect(mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1]).toEqual([calendarEvent]);
  expect(mocks.createManagerProposalPacket.mock.calls[0][1].mutations).toEqual([task]);
});
it("does not publish a success message when the calendar write fails", async () => {
  mocks.run.mockResolvedValue({ reply: "Saved", citations: [], proposedMutations: [calendarEvent] });
  mocks.applyWorkspaceMutationsDirectly.mockRejectedValue(new Error("Write failed"));
  const response = await POST(new Request("http://localhost/api/agent", { method: "POST", body: JSON.stringify({ mode: "chat", userMessage: "Please add the sessions to my calendar" }) }) as NextRequest);
  expect(response.status).toBe(500);
  expect(mocks.appendChatMessage.mock.calls.filter(c => c[1] === "assistant")).toHaveLength(0);
  expect(mocks.calendarSync).not.toHaveBeenCalled();
});
it("reports local calendar success separately from a Google sync failure", async () => {
  mocks.run.mockResolvedValue({ reply: "Proposed", citations: [], proposedMutations: [calendarEvent] });
  mocks.calendarSync.mockResolvedValue([{ calendarItemId: "saved-event", status: "failed" }]);
  const response = await POST(new Request("http://localhost/api/agent", { method: "POST", body: JSON.stringify({ mode: "chat", userMessage: "Please add the sessions to my calendar" }) }) as NextRequest);
  expect(response.status).toBe(200);
  expect((await response.json()).reply).toContain("Google Calendar sync did not complete");
});
it("saves all four evidenced sessions in a single audited operation", async () => {
  const sessions = [4, 11, 18, 25].map(day => ({ ...calendarEvent, id: `session-${day}`, calendarItem: { ...calendarEvent.calendarItem, startsAt: `2026-11-${String(day).padStart(2, "0")}T08:00:00Z` } }));
  mocks.run.mockResolvedValue({ reply: "Four tentative holds proposed", citations: [], proposedMutations: sessions });
  const response = await POST(new Request("http://localhost/api/agent", { method: "POST", body: JSON.stringify({ mode: "chat", userMessage: "can you add to each session to my calendar" }) }) as NextRequest);
  expect(response.status).toBe(200);
  expect(mocks.applyWorkspaceMutationsDirectly).toHaveBeenCalledTimes(1);
  expect(mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1]).toEqual(sessions);
  expect((await response.json()).reply).toContain("Saved 4 calendar events");
  expect(mocks.createManagerProposalPacket).not.toHaveBeenCalled();
});
it("saves the all-day follow-up instead of only promising a calendar write", async () => {
  const event = {...calendarEvent, calendarItem: {...calendarEvent.calendarItem, title: "Meeting with Seito", startsAt: "2026-11-08T00:00:00+09:00", allDay: true}};
  mocks.run.mockResolvedValue({reply: "I’ll add a whole-day calendar event.", citations: [], proposedMutations: [event]});
  const response = await POST(makeRequest({mode: "chat", userMessage: "maybe just add as a whole day event cause I am not sure about the time yet"}));
  expect(response.status).toBe(200);
  expect(mocks.applyWorkspaceMutationsDirectly).toHaveBeenCalledWith("u1", [event], undefined, expect.anything());
  expect((await response.json()).reply).toContain("Saved 1 calendar event");
});
it("does not publish an empty calendar promise as successful execution", async () => {
  mocks.run.mockResolvedValue({reply: "I’ll add a whole-day calendar event for your meeting with Seito.", citations: [], proposedMutations: []});
  const response = await POST(makeRequest({mode: "chat", userMessage: "Please add Seito tomorrow as an all-day event to my calendar"}));
  const body = await response.json();
  expect(body.reply).toContain("No calendar changes were saved");
  expect(mocks.applyWorkspaceMutationsDirectly).not.toHaveBeenCalled();
});
it("applies an authorized calendar edit and syncs the saved event", async () => {
 const mutation={id:"move-seito",kind:"update_calendar_item",calendarItemId:"event-owned",patch:{startsAt:"2026-11-09T16:00:00+09:00",endsAt:"2026-11-09T17:00:00+09:00",allDay:false}};
 mocks.run.mockResolvedValue({reply:"I’ll move it.",citations:[],proposedMutations:[mutation]});
 mocks.applyWorkspaceMutationsDirectly.mockResolvedValue({appliedRefs:[{objectType:"calendar_item",objectId:"event-owned"}]});
 mocks.calendarSync.mockResolvedValue([{calendarItemId:"event-owned",status:"synced"}]);
 const response=await POST(makeRequest({mode:"chat",userMessage:"Please move the Seito meeting in my calendar to November 9 at 4–5 pm"}));
 expect(mocks.applyWorkspaceMutationsDirectly).toHaveBeenCalledWith("u1",[mutation],undefined,expect.anything());
 expect(mocks.calendarSync).toHaveBeenCalledWith("u1",[{objectType:"calendar_item",objectId:"event-owned"}]);
 expect((await response.json()).reply).toContain("Synced to Google Calendar");
});
it("executes prepared email actions as the owner and publishes the saved draft receipt",async()=>{
 const action={kind:"save_email_draft",mode:"new",body:"Hello",subject:"Hi",clientDraftId:"11111111-1111-4111-8111-111111111111"};
 mocks.run.mockResolvedValue({reply:"I will save it",citations:[],proposedMutations:[],managerEmailActions:[action]});mocks.managerEmailActions.mockResolvedValue([{status:"draft_saved",draftId:action.clientDraftId,subject:"Hi"}]);
 const response=await POST(makeRequest({mode:"chat",conversationId:"conversation-1",userMessage:"Draft an email to friend@example.test"}));const body=await response.json();
 expect(mocks.managerEmailActions).toHaveBeenCalledWith("u1",[action],expect.objectContaining({message:"Draft an email to friend@example.test",conversationId:"conversation-1"}));expect(body.reply).toContain("Saved email draft: Hi");expect(body.managerEmailActions).toBeUndefined();expect(mocks.appendManagerConversationMessage.mock.calls.at(-1)?.[4]).toMatchObject({emailDraftId:action.clientDraftId});
});
it("withholds automatic chat sends and returns pendingEmailSend confirmation instead",async()=>{
 mocks.run.mockResolvedValue({reply:"Sent!",citations:[],proposedMutations:[],managerEmailActions:[{kind:"send_email_draft",draftId:"draft",expectedUpdatedAt:"2026-11-16T00:00:00Z"}],emailDraftReview:{needsReview:false}});
 const response=await POST(makeRequest({mode:"chat",userMessage:"Send that draft"}));
 const body=await response.json();
 expect(mocks.managerEmailActions).not.toHaveBeenCalled();
 expect(body.pendingEmailSend).toMatchObject({draftId:"draft"});
 expect(body.reply).toContain("confirm below before sending");
 expect(body.reply).not.toContain("Sent!");
});
it("confirms project changes only after the persistence service succeeds",async()=>{
 mocks.isExplicitWorkspaceCommand.mockReturnValue(true);mocks.run.mockResolvedValue({reply:"I will update it",citations:[],proposedMutations:[{id:"p",kind:"update_plan",planId:"project",patch:{title:"Revised"}}]});
 const response=await POST(makeRequest({mode:"chat",userMessage:"Update project title to Revised"}));expect((await response.json()).reply).toContain("Saved 1 workspace change");expect(mocks.applyWorkspaceMutationsDirectly).toHaveBeenCalled();
});
it("does not apply unrelated note suggestions with a project instruction",async()=>{
 mocks.isExplicitWorkspaceCommand.mockReturnValue(true);const project={id:"p",kind:"update_plan",planId:"project",patch:{title:"Revised"}},note={id:"n",kind:"update_note",noteId:"note",patch:{bodyMd:"Unrequested"}};mocks.run.mockResolvedValue({reply:"Ready",citations:[],proposedMutations:[project,note]});
 await POST(makeRequest({mode:"chat",userMessage:"Please update the project title"}));expect(mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1]).toEqual([project]);expect(mocks.createManagerProposalPacket.mock.calls[0][1].mutations).toEqual([note]);
});
it("saves a new note without being asked by name, keeps the Manager's reply and links the note",async()=>{
 const note={id:"n",kind:"create_note",title:"Grant ideas",folderPath:"Projects",noteType:"research",bodyMd:"Ideas"};
 mocks.run.mockResolvedValue({reply:"I wrote these down for you.",citations:[],proposedMutations:[note]});
 mocks.applyWorkspaceMutationsDirectly.mockResolvedValue({appliedRefs:[{mutationId:"n",objectType:"note",objectId:"saved-note"}]});
 const body=await (await POST(makeRequest({mode:"chat",userMessage:"Some thoughts on grants"}))).json();
 expect(mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1]).toEqual([note]);
 expect(body.reply).toBe("I wrote these down for you.\n\nSaved note: [Grant ideas](/knowledge?view=notes&note=saved-note)");
});
it("turns an explicit note edit into a suggestion and says it isn't made yet",async()=>{
 mocks.isExplicitWorkspaceCommand.mockReturnValue(true);mocks.createManagerProposalPacket.mockResolvedValue("note-packet");
 const edit={id:"e",kind:"update_note",noteId:"note",patch:{bodyMd:"Revised"}};
 mocks.run.mockResolvedValue({reply:"Here is the revised note.",citations:[],proposedMutations:[edit]});
 const body=await (await POST(makeRequest({mode:"chat",userMessage:"Update my note with the new deadline"}))).json();
 expect(mocks.applyWorkspaceMutationsDirectly).not.toHaveBeenCalled();
 expect(mocks.createManagerProposalPacket.mock.calls[0][1].mutations).toEqual([edit]);
 expect(body.reply).toBe("Here is the revised note.\n\nThe edit to “Note” has not been made yet. [Review and approve it](/proposals?proposal=note-packet).");
});
it("does not publish an empty workspace promise as a completed change",async()=>{
 mocks.run.mockResolvedValue({reply:"I will update the project.",citations:[],proposedMutations:[]});const response=await POST(makeRequest({mode:"chat",userMessage:"Please update the project title"}));const body=await response.json();expect(body.reply).toContain("No changes were saved or sent");expect(body.reply).not.toContain("I will");
});
it("saves drafts but withholds sending when the existing quality gate requires review",async()=>{
 const save={kind:"save_email_draft",mode:"new",body:"Hello"},send={kind:"send_email_draft",draftId:"draft",expectedUpdatedAt:"prepared"};mocks.run.mockResolvedValue({reply:"Ready",citations:[],proposedMutations:[],managerEmailActions:[save,send],emailDraftReview:{needsReview:true}});mocks.managerEmailActions.mockResolvedValue([{status:"draft_saved",draftId:"draft"}]);
 const response=await POST(makeRequest({mode:"chat",userMessage:"Send an email"}));expect(mocks.managerEmailActions.mock.calls[0][1]).toEqual([save]);expect((await response.json()).reply).toContain("It was not sent");
});

it.each(["Please create a calendar event for Seito tomorrow","maybe just add as a whole day event cause I am not sure about the time yet","Make it all day please"])("saves authorized chat calendar requests with no proposal step: %s",async userMessage=>{
 mocks.calendarAuthorize.mockResolvedValue({calendarCommand:true});mocks.run.mockResolvedValue({reply:"Proposed",citations:[],proposedMutations:[calendarEvent]});
 const response=await POST(makeRequest({mode:"chat",conversationId:"owned-chat",userMessage}));const body=await response.json();
 expect(mocks.calendarAuthorize).toHaveBeenCalledWith("u1",userMessage,"owned-chat",undefined,{reviewOnly:undefined,selectedUpdate:undefined});expect(mocks.run.mock.calls[0][1].calendarWriteAuthorized).toBe(true);expect(mocks.applyWorkspaceMutationsDirectly).toHaveBeenCalled();expect(mocks.createManagerProposalPacket).not.toHaveBeenCalled();expect(body.proposedMutations).toEqual([]);expect(body.reply).toContain("Saved 1 calendar event");
});
it("ignores a browser-supplied calendar authorization flag",async()=>{
 mocks.calendarAuthorize.mockResolvedValue({calendarCommand:false});mocks.run.mockResolvedValue({reply:"Ready",citations:[],proposedMutations:[calendarEvent]});await POST(makeRequest({mode:"chat",userMessage:"Should I add this?",calendarWriteAuthorized:true}));expect(mocks.run.mock.calls[0][1].calendarWriteAuthorized).toBe(false);expect(mocks.applyWorkspaceMutationsDirectly).not.toHaveBeenCalled();
});

// Uses real prompt matching, calendar date/window logic and answer rendering; only
// authentication/storage/provider boundaries use owned fixtures. No model replies.
describe("welcome starter request-to-persisted-answer integration", () => {
  for (const locale of ["en", "zh-CN", "ja"] as const) it.each(managerChatStarters(locale))(`${locale} $id reads calendar sources and persists the actual answer`, async starter => {
    const real = await vi.importActual<typeof import("@/lib/server/chat-agenda")>("@/lib/server/chat-agenda");
    vi.mocked(readChatAgenda).mockImplementation(real.readChatAgenda);
    mocks.requireActiveManagerConversation.mockResolvedValue({kind:"ordinary", titleSource:"pending"});
    const stamp = new Date().toISOString();
    mocks.agendaRows.mockResolvedValue({error:null,data:[{title:"Owner's calendar meeting",starts_at:stamp}]});
    mocks.agendaGoogle.mockResolvedValue([{title:"Owner's connected calendar",startsAt:stamp}]);
    const response = await executeAgentRequest(makeRequest({mode:"chat",conversationId:"owned-new-chat",userMessage:starter.prompt,locale,clientTimeZone:"Asia/Tokyo"}),
      {userId:"u1",turnId:"owned-turn",beforeExecution:vi.fn(),assertActive:vi.fn()});
    expect(response.status).toBe(200);
    const answer = await response.json();
    expect(answer.reply).toContain("Owner's calendar meeting");
    expect(answer.reply).toContain("Owner's connected calendar");
    expect(answer.reply).toContain("Asia/Tokyo");
    expect(answer.reply).toContain("](/calendar)");
    expect(mocks.agendaOwner).toHaveBeenCalledWith("user_id","u1");
    expect(mocks.agendaGoogle).toHaveBeenCalledWith("u1",expect.any(Number),expect.any(Number));
    expect(mocks.appendManagerConversationMessage).toHaveBeenCalledWith("u1","owned-new-chat","assistant",answer.reply);
    expect(mocks.finalizeAgentChatTurn).toHaveBeenCalledWith("u1","owned-turn","succeeded",answer);
    expect(mocks.run).not.toHaveBeenCalled();
  });
  it("fails the turn without publishing a made-up empty schedule when calendar storage fails", async () => {
    const real = await vi.importActual<typeof import("@/lib/server/chat-agenda")>("@/lib/server/chat-agenda");
    vi.mocked(readChatAgenda).mockImplementation(real.readChatAgenda);
    mocks.requireActiveManagerConversation.mockResolvedValue({kind:"ordinary", titleSource:"manual"});
    mocks.agendaRows.mockResolvedValue({error:{message:"offline"},data:null});
    mocks.agendaGoogle.mockResolvedValue(undefined);
    const response = await executeAgentRequest(makeRequest({mode:"chat",conversationId:"owned-new-chat",userMessage:managerChatStarters("en")[0].prompt}),
      {userId:"u1",turnId:"owned-turn",beforeExecution:vi.fn(),assertActive:vi.fn()});
    expect(response.status).toBe(500);
    expect(mocks.appendManagerConversationMessage).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.finalizeAgentChatTurn).toHaveBeenCalledWith("u1","owned-turn","failed",undefined,expect.stringContaining("Could not load"));
  });
});

it("sets canonical update provenance on chat-created to-dos instead of trusting caller context",async()=>{
 mocks.resolveManagerReply.mockResolvedValue({replyTo:{messageId:"owned-update",preview:"A reply"},selectedMessageContext:{messageId:"owned-update",role:"assistant",body:"A reply",updateMessageId:"owned-update"},hasEmailSource:false});
 mocks.isExplicitWorkspaceCommand.mockReturnValue(true);
 mocks.run.mockResolvedValue({reply:"Ready",citations:[],proposedMutations:[{id:"todo-from-update",kind:"create_task",task:{title:"Check shared rides",status:"open",priority:"medium"}}]});
 const response=await POST(makeRequest({mode:"chat",conversationId:"owned-chat",replyToMessageId:"owned-update",userMessage:"Add a task to check shared rides",selectedMessageContext:{updateMessageId:"foreign"}}));
 expect(response.status).toBe(200);
 expect(mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1][0].task).toMatchObject({sourceType:"update",sourceId:"owned-update"});
});

it("publishes the locally committed event before awaiting Google and asks for optional details",async()=>{
 const item={id:"saved-event",title:"Meet Seito",kind:"other",startsAt:"2026-11-09T12:00:00Z",allDay:true,updatedAt:"2026-11-08T01:00:00Z"};
 mocks.run.mockResolvedValue({reply:"I will add it",citations:[],proposedMutations:[{id:"new",kind:"create_calendar_item",calendarItem:item}]});
 mocks.getWorkspaceForUser.mockResolvedValue({...workspace,calendarItems:[item]});
 mocks.applyWorkspaceMutationsDirectly.mockResolvedValue({appliedRefs:[{objectType:"calendar_item",objectId:item.id}]});
 const publish=vi.fn().mockResolvedValue(undefined);
 mocks.calendarSync.mockImplementation(async()=>{expect(publish).toHaveBeenCalledWith({calendarItems:[item],contacts:[]});return [];});
 const result=await executeAgentRequest(makeRequest({mode:"chat",conversationId:"owned-chat",userMessage:"Please put Seito tomorrow in my calendar"}),{userId:"u1",turnId:"turn",assertActive:async()=>{},beforeExecution:async()=>{},reportWorkspaceChanges:publish});
 expect(result.status).toBe(200);const body=await result.json();expect(body.reply).toContain("time or location");expect(body.workspaceChanges.calendarItems).toEqual([item]);
 expect(mocks.appendManagerConversationMessage.mock.calls.at(-1)?.[4]).toMatchObject({calendarReceipt:{items:[item],timeUnspecified:true}});
});
it("recalls and directly updates an existing person in a different chat without creating a duplicate",async()=>{
 const person={id:"seito",label:"Seito",kind:"other",status:"active",notes:"Friend",updatedAt:"2026-11-01"};
 mocks.getWorkspaceForUser.mockResolvedValue({...workspace,contacts:[person]});
 mocks.run.mockResolvedValue({reply:"Updated",citations:[],proposedMutations:[{id:"update",kind:"update_contact",contactId:"seito",patch:{organization:"Kyoto University"},evidence:["Seito works at Kyoto University"]}]});
 const result=await POST(makeRequest({mode:"chat",conversationId:"another-owned-chat",userMessage:"Update Seito's person card: Seito works at Kyoto University"}));
 expect(result.status).toBe(200);expect(mocks.run.mock.calls[0][0].workspaceSnapshot.contacts).toEqual([person]);
 expect(mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1]).toMatchObject([{kind:"update_contact",contactId:"seito",patch:{organization:"Kyoto University"}}]);expect(mocks.createManagerProposalPacket).not.toHaveBeenCalled();
});
it("keeps a friend-card suggestion separate from a directly saved calendar event",async()=>{
 mocks.getWorkspaceForUser.mockResolvedValue({...workspace,contacts:[]});mocks.createManagerProposalPacket.mockResolvedValue("person-packet");
 mocks.run.mockResolvedValue({reply:"Saved",citations:[],proposedMutations:[calendarEvent]});
 const result=await POST(makeRequest({mode:"chat",conversationId:"new-person-chat",userMessage:"I am meeting with a friend called Seito tomorrow, put it in my calendar"}));
 expect(result.status).toBe(200);expect(mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1]).toEqual([calendarEvent]);
 expect(mocks.createManagerProposalPacket.mock.calls[0][1].mutations).toMatchObject([{kind:"create_contact",contact:{label:"Seito"}}]);
 expect(mocks.appendManagerConversationMessage.mock.calls.at(-1)?.[4]).toMatchObject({personProposal:{id:"person-packet",label:"Seito"}});
});
it("binds a time/location clarification to the same saved event instead of creating a duplicate",async()=>{
 const saved={id:"saved-seito",title:"Meet Seito",kind:"other",startsAt:"2026-11-09T12:00:00Z",allDay:true,updatedAt:"2026-11-08"};mocks.getWorkspaceForUser.mockResolvedValue({...workspace,calendarItems:[saved]});
 mocks.calendarAuthorize.mockResolvedValue({calendarCommand:true,continuationCalendarId:saved.id});
 mocks.run.mockResolvedValue({reply:"Updated",citations:[],proposedMutations:[{id:"mistaken-create",kind:"create_calendar_item",calendarItem:{...saved,title:"Wrong replacement title",startsAt:"2026-11-09T15:00:00+09:00",allDay:false,location:"Café X"}}]});
 const result=await POST(makeRequest({mode:"chat",conversationId:"owned-chat",userMessage:"At 3 pm at Café X"}));expect(result.status).toBe(200);expect(mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1]).toMatchObject([{kind:"update_calendar_item",calendarItemId:saved.id,patch:{allDay:false,location:"Café X"}}]);expect(mocks.applyWorkspaceMutationsDirectly.mock.calls[0][1][0].patch).not.toHaveProperty("title");
});
it("uses the authenticated owner's saved personal details rather than browser-supplied profile claims", async () => {
 const stored={agentName:"Sora",personalProfile:{preferredName:"Alex",about:"Teacher and photographer",birthdayMonth:9,birthdayDay:10,mbti:"INFJ",friendlyTeasing:false}};
 mocks.getWorkspaceForUser.mockResolvedValue({...workspace,bootstrapAnswers:stored});
 const response=await POST(makeRequest({mode:"chat",userMessage:"What do you know about my interests?",bootstrapAnswers:{agentName:"Spoof",personalProfile:{about:"Foreign profile",friendlyTeasing:true}},workspaceSnapshot:workspace}));
 expect(response.status).toBe(200);
 expect(mocks.run).toHaveBeenCalledWith(expect.objectContaining({bootstrapAnswers:stored,workspaceSnapshot:expect.objectContaining({bootstrapAnswers:stored})}),expect.objectContaining({userId:"u1"}));
});
