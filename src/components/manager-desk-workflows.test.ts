import { describe, expect, it, vi } from "vitest";
import {
  applyAgentAnswerToWorkspace,
  celebrateEmailConnection,
  isMailSetupReady,
  replacementStateForWorkspace,
  usesMailForwarding,
  workspaceWithEmailState
} from "./manager-desk-workflows";
import type { WorkspaceView } from "./manager-desk-workflows";
import { initialWorkspace } from "@/lib/sample-workspace";
import type { AgentResponsePayload, EmailSettingsSummary, Workspace } from "@/lib/types";

describe("manager desk workflow helpers", () => {
  it("normalizes replacement workspace state and active selections", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      bootstrapStep: "folders" as never,
      sessions: [{ ...initialWorkspace.sessions[0], id: "session-active" }],
      notes: [{ ...initialWorkspace.notes[0], id: "note-active" }]
    };

    expect(replacementStateForWorkspace(workspace)).toMatchObject({
      workspace,
      bootstrapStep: "personalization",
      activeSessionId: "session-active",
      activeNoteId: "note-active"
    });
  });

  it("merges email route, drafts, and connector statuses into workspace state", () => {
    const settings: EmailSettingsSummary = {
      route: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token"
      },
      connectors: [
        {
          provider: "gmail",
          fromEmail: "me@example.com",
          smtpHost: "smtp.gmail.com",
          smtpPort: 465,
          smtpUsername: "me",
          status: "verification_failed",
          lastError: "bad password",
          updatedAt: "2026-06-01T00:00:00.000Z"
        }
      ]
    };
    const draft = {
      id: "draft-1",
      provider: "gmail" as const,
      fromEmail: "client@example.com",
      toEmail: "me@example.com",
      subject: "Booking",
      summary: "Asked about a call.",
      suggestedReply: "Thanks.",
      actionItems: [],
      state: "draft" as const,
      attachments: [],
      receivedAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z"
    };

    const next = workspaceWithEmailState(initialWorkspace, settings, [draft]);

    expect(next.emailRoute).toEqual(settings.route);
    expect(next.emailDrafts).toEqual([draft]);
    expect(next.connectors.find((connector) => connector.kind === "gmail")?.status).toBe("needs_review");
  });

  it("maps a real SMTP verification ('configured') to the 'connected' status, not 'mock_connected'", () => {
    // Bug: when the server verified SMTP successfully, the server returns
    // status "configured" but the client mapper was returning "mock_connected",
    // making the Settings card and chat intro show "mock connected" after
    // a real setup. The fake "Connect mock" button still uses "mock_connected".
    const settings: EmailSettingsSummary = {
      route: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token"
      },
      connectors: [
        {
          provider: "gmail",
          fromEmail: "me@example.com",
          smtpHost: "smtp.gmail.com",
          smtpPort: 465,
          smtpUsername: "me",
          status: "configured",
          updatedAt: "2026-06-01T00:00:00.000Z"
        }
      ]
    };

    const next = workspaceWithEmailState(initialWorkspace, settings, []);

    expect(next.connectors.find((connector) => connector.kind === "gmail")?.status).toBe("connected");
  });

  it("creates missing email connector rows from configured email settings", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      connectors: []
    };
    const settings: EmailSettingsSummary = {
      connectors: [
        {
          provider: "gmail",
          fromEmail: "creator@gmail.com",
          smtpHost: "smtp.gmail.com",
          smtpPort: 465,
          smtpUsername: "creator@gmail.com",
          status: "configured",
          updatedAt: "2026-06-13T00:00:00.000Z"
        }
      ]
    };

    const next = workspaceWithEmailState(workspace, settings, []);

    expect(next.connectors.find((connector) => connector.kind === "gmail")).toMatchObject({
      id: "connector-gmail",
      label: "Gmail",
      status: "connected"
    });
    expect(next.connectors.find((connector) => connector.kind === "outlook")?.status).toBe("not_connected");
  });

  it("creates missing email connector rows for failed email settings", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      connectors: []
    };
    const settings: EmailSettingsSummary = {
      connectors: [
        {
          provider: "gmail",
          fromEmail: "creator@gmail.com",
          smtpHost: "smtp.gmail.com",
          smtpPort: 465,
          smtpUsername: "creator@gmail.com",
          status: "verification_failed",
          lastError: "bad password",
          updatedAt: "2026-06-13T00:00:00.000Z"
        }
      ]
    };

    const next = workspaceWithEmailState(workspace, settings, []);

    expect(next.connectors.find((connector) => connector.kind === "gmail")?.status).toBe("needs_review");
    expect(next.connectors.find((connector) => connector.kind === "outlook")?.status).toBe("not_connected");
  });

  it("creates default email connector rows when email settings are empty", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      connectors: []
    };

    const next = workspaceWithEmailState(workspace, { connectors: [] }, []);

    expect(next.connectors.map((connector) => connector.kind)).toEqual(["gmail", "outlook"]);
    expect(next.connectors.every((connector) => connector.status === "not_connected")).toBe(true);
  });

  it("does not treat failed SMTP verification as connected", () => {
    const settings: EmailSettingsSummary = {
      connectors: [
        {
          provider: "gmail",
          fromEmail: "me@example.com",
          smtpHost: "smtp.gmail.com",
          smtpPort: 465,
          smtpUsername: "me",
          status: "verification_failed",
          lastError: "bad password",
          updatedAt: "2026-06-09T00:00:00.000Z"
        }
      ]
    };

    const next = workspaceWithEmailState(initialWorkspace, settings, []);

    expect(next.connectors.find((connector) => connector.kind === "gmail")?.status).toBe("needs_review");
  });

  it("applies agent responses without a server workspace by appending chat and queueing mutations", () => {
    const response: AgentResponsePayload = {
      reply: "I proposed a task.",
      citations: [],
      proposedMutations: [
        {
          id: "mutation-task",
          kind: "create_task",
          task: {
            title: "Follow up",
            status: "open"
          }
        }
      ]
    };

    const next = applyAgentAnswerToWorkspace(initialWorkspace, response, 123);

    expect(next.chatMessages.at(-1)).toMatchObject({
      id: "assistant-123",
      role: "assistant",
      body: "I proposed a task."
    });
    expect(next.pendingMutations.map((mutation) => mutation.id)).toContain("mutation-task");
  });
});

describe("WorkspaceView union", () => {
  it("includes 'agent' for the top-of-sidebar chat tab", () => {
    const accepts: WorkspaceView = "agent";
    expect(accepts).toBe("agent");
  });
});

describe("celebrateEmailConnection", () => {
  const verifiedRoute = {
    agentEmail: "om-rte@albarque.com",
    routeKey: "rte",
    forwardingVerified: true,
    verificationToken: "v"
  };

  it("appends a celebratory assistant message and stamps welcomedAt when forwarding is verified and welcomedAt is unset", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      emailRoute: verifiedRoute,
      chatMessages: []
    };
    const fixedNow = new Date("2026-06-15T10:00:00Z");
    const next = celebrateEmailConnection(workspace, fixedNow);

    expect(next.welcomedAt).toBe("2026-06-15T10:00:00.000Z");
    expect(next.chatMessages).toHaveLength(1);
    expect(next.chatMessages[0].role).toBe("assistant");
    expect(next.chatMessages[0].id).toBe(`welcome-celebration-${fixedNow.getTime()}`);
    expect(next.chatMessages[0].body).toMatch(/You're connected/);
  });

  it("is a no-op when forwarding is not verified", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      emailRoute: { ...verifiedRoute, forwardingVerified: false },
      chatMessages: []
    };
    const next = celebrateEmailConnection(workspace);
    expect(next.welcomedAt).toBeUndefined();
    expect(next.chatMessages).toHaveLength(0);
  });

  it("is a no-op when welcomedAt is already set (no duplicate celebration across reloads)", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      emailRoute: verifiedRoute,
      welcomedAt: "2026-06-14T08:00:00.000Z",
      chatMessages: [
        { id: "earlier", role: "assistant", body: "earlier celebration" }
      ]
    };
    const next = celebrateEmailConnection(workspace);
    expect(next).toBe(workspace);
    expect(next.chatMessages).toHaveLength(1);
  });
});

describe("usesMailForwarding / isMailSetupReady OAuth vs forwarding split", () => {
  const baseConnectors = initialWorkspace.connectors.map((connector) =>
    connector.kind === "gmail"
      ? { ...connector, status: "connected" as const, email: "linwen@gmail.com", emailAuthMethod: "oauth" as const }
      : connector
  );
  const oauthWorkspace: Workspace = {
    ...initialWorkspace,
    onboardingComplete: true,
    connectors: baseConnectors,
    emailRoute: {
      agentEmail: "route@example.com",
      routeKey: "route-key",
      forwardingVerified: false,
      verificationToken: "token"
    }
  };
  const smtpWorkspace: Workspace = {
    ...oauthWorkspace,
    connectors: initialWorkspace.connectors.map((connector) =>
      connector.kind === "gmail"
        ? { ...connector, status: "connected" as const, email: "linwen@gmail.com", emailAuthMethod: "smtp" as const }
        : connector
    )
  };

  it("returns false from usesMailForwarding for a Gmail OAuth workspace even when emailRoute.forwardingVerified is false", () => {
    expect(usesMailForwarding(oauthWorkspace)).toBe(false);
  });

  it("returns true from usesMailForwarding for an SMTP workspace", () => {
    expect(usesMailForwarding(smtpWorkspace)).toBe(true);
  });

  it("never uses forwarding in the desktop app, which reads every mailbox directly", () => {
    vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "1");
    try {
      expect(usesMailForwarding(smtpWorkspace)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("isMailSetupReady is true for Gmail OAuth regardless of forwardingVerified", () => {
    expect(isMailSetupReady(oauthWorkspace)).toBe(true);
    expect(isMailSetupReady({ ...oauthWorkspace, emailRoute: undefined })).toBe(true);
  });

  it("isMailSetupReady for SMTP requires forwardingVerified", () => {
    expect(isMailSetupReady(smtpWorkspace)).toBe(false);
    expect(
      isMailSetupReady({
        ...smtpWorkspace,
        emailRoute: { ...smtpWorkspace.emailRoute!, forwardingVerified: true }
      })
    ).toBe(true);
  });

  it("isMailSetupReady is false when no email connector is connected at all", () => {
    expect(isMailSetupReady(initialWorkspace)).toBe(false);
  });
});
