vi.mock("./ApprovalInbox",()=>({ApprovalInbox:()=>null}));
import { NextIntlClientProvider } from "next-intl";
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ManagerWorkspaceProvider, useManagerWorkspace } from "./ManagerWorkspaceProvider";
import { emptyInboxCounts } from "./inbox-cache";
import { ChatRouteSurface, InboxRouteSurface } from "./route-surfaces";
import { getSetupGuideCollapsedStorageKey } from "@/components/use-setup-guide-visibility";
import { emptyBootstrapAnswers } from "@/components/manager-desk-workflows";
import { initialWorkspace } from "@/lib/sample-workspace";
import { saveStoredWorkspace } from "@/lib/workspace";
import enMessages from "@/messages/en.json";
import zhMessages from "@/messages/zh-CN.json";
import { PreferencesProvider } from "@/lib/hooks/usePreferences";
import type {
  EmailForwardingConfirmationSummary,
  EmailSettingsSummary,
  EmailTriageV2,
  PendingEmailDraft,
  RoutedEmailMessage,
  Workspace
} from "@/lib/types";

const navigationMocks = vi.hoisted(() => ({
  replace: vi.fn(),
  searchParams: new URLSearchParams()
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: navigationMocks.replace }),
  usePathname: () => "/inbox",
  useSearchParams: () => navigationMocks.searchParams
}));

const route = {
  agentEmail: "route@example.com",
  routeKey: "route-key",
  forwardingVerified: false,
  verificationToken: "token"
};

const configuredGmailSettings: EmailSettingsSummary = {
  route,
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

const forwardingConfirmation: EmailForwardingConfirmationSummary = {
  provider: "gmail",
  receivedAt: "2026-06-13T00:00:00Z",
  subject: "Gmail Forwarding Confirmation",
  code: "123456789"
};

function renderWithIntl(ui: React.ReactNode, locale: "en" | "zh-CN" = "en") {
  const messages = locale === "zh-CN" ? zhMessages : enMessages;
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <PreferencesProvider>{ui}</PreferencesProvider>
    </NextIntlClientProvider>
  );
}

function makeTriage(overrides: Partial<EmailTriageV2> = {}): EmailTriageV2 {
  return {
    queue: "needs_reply",
    priority: "high",
    disposition: "inbox",
    flags: [],
    reason: "Test triage",
    summary: "Reply requested",
    suggestedAction: "Draft or send a reply.",
    labels: [],
    suggestedLabels: [],
    dismissedLabels: [],
    source: "fallback",
    userLockedFields: [],
    version: 2,
    ...overrides
  };
}

function makeBootstrapNote(title: string, noteType: Workspace["notes"][number]["noteType"]): Workspace["notes"][number] {
  return {
    id: `note-${title.toLowerCase()}`,
    folderPath: "OpenClaw",
    title,
    noteType,
    bodyMd: `# ${title}`,
    frontmatter: {},
    trustState: "approved",
    tags: [],
    sourceRefs: [],
    updatedAt: "2026-06-23T00:00:00.000Z"
  };
}

function bootstrapNotes(): Workspace["notes"] {
  return [
    makeBootstrapNote("IDENTITY.md", "identity"),
    makeBootstrapNote("SOUL.md", "soul"),
    makeBootstrapNote("AGENTS.md", "skill"),
    makeBootstrapNote("USER.md", "user"),
    makeBootstrapNote("TOOLS.md", "skill"),
    makeBootstrapNote("MEMORY.md", "memory")
  ];
}

function deferredWorkspaceResponse(workspace: Workspace) {
  let resolveWorkspaceResponse: (value: {
    ok: boolean;
    json: () => Promise<{ workspace: Workspace }>;
  }) => void;
  const workspaceResponse = new Promise<{
    ok: boolean;
    json: () => Promise<{ workspace: Workspace }>;
  }>((resolve) => {
    resolveWorkspaceResponse = resolve;
  });

  return {
    workspaceResponse,
    resolve: () =>
      resolveWorkspaceResponse({
        ok: true,
        json: async () => ({ workspace })
      })
  };
}

function stubFetchForWorkspace(
  workspace: Workspace,
  options: {
    emailSettings?: EmailSettingsSummary;
    forwardingConfirmation?: EmailForwardingConfirmationSummary | null;
    drafts?: PendingEmailDraft[];
    messages?: RoutedEmailMessage[];
    saveDraftOk?: boolean;
    workspaceResponse?: Promise<{
      ok: boolean;
      json: () => Promise<{ workspace: Workspace }>;
    }>;
  } = {}
) {
  const emailSettings = options.emailSettings ?? { connectors: [] };
  let currentDrafts = options.drafts ?? workspace.emailDrafts;
  let currentMessages = options.messages ?? workspace.emailMessages;
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (new URL(url, "http://localhost").pathname === "/api/workspace" && options.workspaceResponse) {
        return options.workspaceResponse;
      }
      if (url.includes("/api/email/drafts/") && url.endsWith("/send")) {
        return Promise.resolve({ ok: true, json: async () => ({ ok: true }) });
      }
      if (url.includes("/api/email/drafts/") && init?.method === "PATCH") {
        const ok = options.saveDraftOk ?? true;
        if (ok) {
          const draftId = decodeURIComponent(url.match(/\/api\/email\/drafts\/([^/?]+)/)?.[1] ?? "");
          const body = typeof init.body === "string" ? JSON.parse(init.body) as { state?: string } : {};
          if (draftId && body.state === "rejected") {
            currentDrafts = currentDrafts.filter((draft) => draft.id !== draftId);
            currentMessages = currentMessages.map((message) =>
              message.draft?.id === draftId ? { ...message, draft: undefined } : message
            );
          }
        }
        return Promise.resolve({
          ok,
          json: async () => ok ? ({ ok: true }) : ({ error: "save failed" })
        });
      }
      if (url.includes("/api/email/connectors")) {
        return Promise.resolve({ ok: true, json: async () => emailSettings });
      }
      if (url.includes("/api/email/drafts")) {
        return Promise.resolve({ ok: true, json: async () => ({ drafts: currentDrafts }) });
      }
      if (url.includes("/api/email/messages")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            messages: currentMessages,
            counts: emptyInboxCounts(),
            unreadCounts: emptyInboxCounts()
          })
        });
      }
      if (url.includes("/api/email/summaries")) {
        return Promise.resolve({ ok: true, json: async () => ({ latest: null, reports: [] }) });
      }
      if (url.includes("/api/email/forwarding/confirmation")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ confirmation: options.forwardingConfirmation ?? null })
        });
      }
      if (init?.method === "PATCH") {
        return Promise.resolve({ ok: true, json: async () => ({ workspace }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({ workspace }) });
    })
  );
}

describe("ManagerWorkspaceProvider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("waits for a completed returning workspace before showing bootstrap when browser storage is empty", async () => {
    const completedWorkspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: []
    };
    const deferredWorkspace = deferredWorkspaceResponse(completedWorkspace);
    stubFetchForWorkspace(completedWorkspace, { workspaceResponse: deferredWorkspace.workspaceResponse });

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={initialWorkspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>,
      "zh-CN"
    );

    expect(screen.queryByRole("heading", { name: "从熟悉彼此开始。" })).not.toBeInTheDocument();

    deferredWorkspace.resolve();

    expect(await screen.findByRole("button", { name: "打开设置指南" })).toBeInTheDocument();
  });

  it("waits for server confirmation instead of showing bootstrap from a stale incomplete cache", async () => {
    const completedWorkspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: []
    };
    saveStoredWorkspace(initialWorkspace, "user-1");
    const deferredWorkspace = deferredWorkspaceResponse(completedWorkspace);
    stubFetchForWorkspace(completedWorkspace, { workspaceResponse: deferredWorkspace.workspaceResponse });

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={initialWorkspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>,
      "zh-CN"
    );

    expect(screen.queryByRole("heading", { name: "从熟悉彼此开始。" })).not.toBeInTheDocument();

    deferredWorkspace.resolve();

    expect(await screen.findByRole("button", { name: "打开设置指南" })).toBeInTheDocument();
  });

  it("keeps workspace fetch failures in the neutral status shell instead of bootstrap", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ error: "Could not load workspace." })
      })
    );

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={initialWorkspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>,
      "zh-CN"
    );

    expect(await screen.findByText("Could not load workspace.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "从熟悉彼此开始。" })).not.toBeInTheDocument();
  });

  it("routes a completed workspace without baseline bootstrap notes back to Manager setup", async () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: [],
      chatMessages: []
    };
    stubFetchForWorkspace(workspace);

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>
    );

    expect(await screen.findByRole("heading", { name: "Finish setting up your manager." })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open setup guide" })).not.toBeInTheDocument();
  });

  it("renders bootstrap repair mode in Chinese", async () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: [],
      chatMessages: []
    };
    stubFetchForWorkspace(workspace);

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>,
      "zh-CN"
    );

    expect(await screen.findByRole("heading", { name: "完成你的 Manager 设置。" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "使用基础设置" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Finish setting up your manager." })).not.toBeInTheDocument();
  });

  it("renders the first-run bootstrap screen and pending basic setup status in Chinese", async () => {
    const bootstrappedWorkspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: []
    };
    let resolveManualSetup: ((value: Response) => void) | undefined;
    const manualSetupResponse = new Promise<Response>((resolve) => {
      resolveManualSetup = resolve;
    });
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/workspace/manual-setup")) {
        return manualSetupResponse;
      }
      if (new URL(url, "http://localhost").pathname === "/api/workspace") {
        return Promise.resolve({ ok: true, json: async () => ({ workspace: initialWorkspace }) });
      }
      if (url.includes("/api/email/connectors")) {
        return Promise.resolve({ ok: true, json: async () => ({ connectors: [] }) });
      }
      if (url.includes("/api/email/drafts")) {
        return Promise.resolve({ ok: true, json: async () => ({ drafts: [] }) });
      }
      if (url.includes("/api/email/messages")) {
        return Promise.resolve({ ok: true, json: async () => ({ messages: [] }) });
      }
      if (url.includes("/api/email/summaries")) {
        return Promise.resolve({ ok: true, json: async () => ({ latest: null, reports: [] }) });
      }
      if (url.includes("/api/email/forwarding/confirmation")) {
        return Promise.resolve({ ok: true, json: async () => ({ confirmation: null }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({ workspace: bootstrappedWorkspace }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={initialWorkspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>,
      "zh-CN"
    );

    const user = userEvent.setup();
    expect(await screen.findByRole("heading", { name: "从熟悉彼此开始。" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /关于你/ })).toBeInTheDocument();
    expect(screen.getByLabelText("你平时做什么，又喜欢什么？")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "下一步" }));
    expect(screen.queryByRole("button", { name: "接客户" })).not.toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "个性化你的管家" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^沉稳/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "创建工作区" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "使用基础设置" }));
    expect(await screen.findByText("正在创建基础 Manager 设置...")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspace/manual-setup",
      { method: "POST" }
    );

    resolveManualSetup?.(
      new Response(
        JSON.stringify({ workspace: bootstrappedWorkspace }),
        { status: 200 }
      )
    );
    await user.click(await screen.findByRole("button", { name: "进入工作区" }));
    expect(await screen.findByRole("button", { name: "打开设置指南" })).toBeInTheDocument();
  });

  it("uses the bootstrap flow when the user chooses basic setup", async () => {
    const bootstrappedWorkspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: []
    };
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/workspace/manual-setup")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ workspace: bootstrappedWorkspace })
        });
      }
      if (new URL(url, "http://localhost").pathname === "/api/workspace") {
        return Promise.resolve({ ok: true, json: async () => ({ workspace: initialWorkspace }) });
      }
      if (url.includes("/api/email/connectors")) {
        return Promise.resolve({ ok: true, json: async () => ({ connectors: [] }) });
      }
      if (url.includes("/api/email/drafts")) {
        return Promise.resolve({ ok: true, json: async () => ({ drafts: [] }) });
      }
      if (url.includes("/api/email/messages")) {
        return Promise.resolve({ ok: true, json: async () => ({ messages: [] }) });
      }
      if (url.includes("/api/email/summaries")) {
        return Promise.resolve({ ok: true, json: async () => ({ latest: null, reports: [] }) });
      }
      if (url.includes("/api/email/forwarding/confirmation")) {
        return Promise.resolve({ ok: true, json: async () => ({ confirmation: null }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({ workspace: bootstrappedWorkspace }) });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={initialWorkspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Use basic setup" }));

    await screen.findByRole("heading", { name: "Connect your tools" });
    await user.click(screen.getByRole("button", { name: "Continue to workspace" }));
    await screen.findByRole("button", { name: "Open setup guide" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspace/manual-setup",
      { method: "POST" }
    );
  });

  it("opens the email setup wizard when the setup-guide connect-email item is clicked", async () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: [],
      onboardingTodos: [
        {
          id: "todo-connect-email",
          kind: "connect_email",
          label: "Connect your email",
          description: "Wire up Gmail or Outlook.",
          done: false
        }
      ]
    };
    stubFetchForWorkspace(workspace);

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>
    );

    // Bootstrap is complete so the guide is auto-collapsed on first render.
    // Open the guide before clicking the connect-email item.
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Open setup guide" }));
    await waitFor(() => expect(screen.getByText(/Connect your email/)).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Connect your email/ }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Connect your email/ })).toBeInTheDocument();
  });

  it("opens the localized email setup wizard directly in Chinese", async () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: [],
      onboardingTodos: [
        {
          id: "todo-connect-email",
          kind: "connect_email",
          label: "Connect your email",
          description: "Wire up Gmail or Outlook.",
          done: false
        }
      ]
    };
    stubFetchForWorkspace(workspace);

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>,
      "zh-CN"
    );

    // Bootstrap is complete; open the guide before clicking the
    // Chinese setup-guide item.
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /打开设置指南/ }));
    await user.click(await screen.findByRole("button", { name: /连接邮箱/ }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set up email" })).not.toBeInTheDocument();
  });

  it("keeps the setup guide collapsed after refresh when the user collapsed it in this browser", async () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: []
    };
    stubFetchForWorkspace(workspace);
    const user = userEvent.setup();
    const { unmount } = renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>
    );

    // Bootstrap is complete so the guide is auto-collapsed on first render.
    await screen.findByRole("button", { name: "Open setup guide" });
    await user.click(screen.getByRole("button", { name: "Open setup guide" }));
    await waitFor(() => expect(screen.getByLabelText("Setup guide")).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Collapse setup guide" }));
    expect(screen.queryByLabelText("Setup guide")).not.toBeInTheDocument();
    expect(window.localStorage.getItem(getSetupGuideCollapsedStorageKey("user-1"))).toBe("true");

    unmount();
    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>
    );

    await screen.findByRole("button", { name: "Open setup guide" });
    await waitFor(() => expect(screen.queryByLabelText("Setup guide")).not.toBeInTheDocument());
  });

  it("reopens a persisted collapsed setup guide and clears the browser preference while setup is incomplete", async () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: []
    };
    stubFetchForWorkspace(workspace);
    window.localStorage.setItem(getSetupGuideCollapsedStorageKey("user-1"), "true");
    const user = userEvent.setup();

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>
    );

    await screen.findByRole("button", { name: "Open setup guide" });
    expect(screen.queryByLabelText("Setup guide")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open setup guide" }));
    expect(await screen.findByLabelText("Setup guide")).toBeInTheDocument();
    expect(window.localStorage.getItem(getSetupGuideCollapsedStorageKey("user-1"))).toBeNull();
  });

  it("starts completed setup collapsed after refresh but still allows manual inspection", async () => {
    const verifiedRoute = {
      ...route,
      forwardingVerified: true
    };
    const verifiedSettings: EmailSettingsSummary = {
      route: verifiedRoute,
      connectors: configuredGmailSettings.connectors
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: [],
      emailRoute: verifiedRoute,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail" ? { ...connector, status: "connected" } : connector
      )
    };
    stubFetchForWorkspace(workspace, {
      emailSettings: verifiedSettings
    });
    const user = userEvent.setup();
    const { unmount } = renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="creator@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>
    );

    await screen.findByRole("button", { name: "Open setup guide" });
    await waitFor(() => expect(screen.queryByLabelText("Setup guide")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Open setup guide" }));
    expect(await screen.findByText("You're all set!")).toBeInTheDocument();
    expect(window.localStorage.getItem(getSetupGuideCollapsedStorageKey("user-1"))).toBeNull();

    unmount();
    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="creator@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>
    );

    await screen.findByRole("button", { name: "Open setup guide" });
    await waitFor(() => expect(screen.queryByLabelText("Setup guide")).not.toBeInTheDocument());
  });

  it("shows the Inbox forwarding-confirmation empty state when the workspace has no seeded email connector rows", async () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      connectors: [],
      emailRoute: route,
      emailDrafts: []
    };
    stubFetchForWorkspace(workspace, {
      emailSettings: configuredGmailSettings,
      forwardingConfirmation
    });

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="creator@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <InboxRouteSurface />
      </ManagerWorkspaceProvider>
    );

    expect(await screen.findByText("Confirm forwarding in Gmail")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Finish setup" }));

    expect(await screen.findByText("Copy Albarque forwarding address")).toBeInTheDocument();
    expect(screen.getByLabelText("Albarque forwarding email address")).toHaveTextContent(route.agentEmail);
  });

  it("keeps legacy Connect your email todos clickable when email setup is incomplete", async () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      connectors: [],
      emailRoute: route,
      chatMessages: [],
      onboardingTodos: [
        {
          id: "todo-connect-email",
          label: "Connect your email",
          description: "Legacy row without a kind",
          done: true
        } as never
      ]
    };
    stubFetchForWorkspace(workspace, {
      emailSettings: configuredGmailSettings,
      forwardingConfirmation
    });

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="creator@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>
    );

    // Bootstrap is complete; open the auto-collapsed guide before clicking
    // the legacy connect-email todo.
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Open setup guide" }));
    expect(await screen.findByText(/1 of 1 remaining/)).toBeInTheDocument();
    const connectItem = screen.getByRole("button", { name: /Connect your email/ });
    expect(connectItem).not.toBeDisabled();
    await user.click(connectItem);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Connect your email/ })).toBeInTheDocument();
  });

  it("keeps routed Inbox draft edits controlled by updating message draft state", async () => {
    const user = userEvent.setup();
    const draft: PendingEmailDraft = {
      id: "draft-1",
      provider: "gmail",
      fromEmail: "creator@gmail.com",
      toEmail: "sender@example.com",
      subject: "Customer reply",
      summary: "Reply requested",
      suggestedReply: "Original reply",
      actionItems: ["Reply"],
      state: "draft",
      attachments: [],
      receivedAt: "2026-06-17T00:00:00.000Z",
      updatedAt: "2026-06-17T00:01:00.000Z"
    };
    const message: RoutedEmailMessage = {
      id: "message-1",
      provider: "gmail",
      fromEmail: "sender@example.com",
      sender: "Sender <sender@example.com>",
      recipients: ["route@example.com"],
      subject: "Customer reply",
      preview: "Can you reply?",
      triage: makeTriage(),
      cardPreview: "Can you reply?",
      cardContentFlags: [],
      verificationMatched: false,
      draft: { ...draft },
      attachments: [],
      receivedAt: "2026-06-17T00:00:00.000Z"
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail" ? { ...connector, status: "connected" } : connector
      ),
      emailRoute: { ...route, forwardingVerified: true },
      emailDrafts: [{ ...draft }],
      emailMessages: [message]
    };
    stubFetchForWorkspace(workspace, {
      emailSettings: { ...configuredGmailSettings, route: { ...route, forwardingVerified: true } },
      drafts: [{ ...draft }],
      messages: [message]
    });

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="creator@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <InboxRouteSurface />
      </ManagerWorkspaceProvider>
    );

    const textarea = await screen.findByLabelText("Reply draft for Customer reply");
    await user.clear(textarea);
    await user.type(textarea, "Updated reply");

    expect(textarea).toHaveValue("Updated reply");
  });

  it("does not send a routed Inbox draft when the pre-send save fails", async () => {
    const user = userEvent.setup();
    const draft: PendingEmailDraft = {
      id: "draft-1",
      provider: "gmail",
      fromEmail: "creator@gmail.com",
      toEmail: "sender@example.com",
      subject: "Send guard",
      summary: "Reply requested",
      suggestedReply: "Original reply",
      actionItems: ["Reply"],
      state: "draft",
      attachments: [],
      receivedAt: "2026-06-17T00:00:00.000Z",
      updatedAt: "2026-06-17T00:01:00.000Z"
    };
    const message: RoutedEmailMessage = {
      id: "message-1",
      provider: "gmail",
      fromEmail: "sender@example.com",
      sender: "Sender <sender@example.com>",
      recipients: ["route@example.com"],
      subject: "Send guard",
      preview: "Can you reply?",
      triage: makeTriage(),
      cardPreview: "Can you reply?",
      cardContentFlags: [],
      verificationMatched: false,
      draft: { ...draft },
      attachments: [],
      receivedAt: "2026-06-17T00:00:00.000Z"
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail" ? { ...connector, status: "connected" } : connector
      ),
      emailRoute: { ...route, forwardingVerified: true },
      emailDrafts: [{ ...draft }],
      emailMessages: [message]
    };
    stubFetchForWorkspace(workspace, {
      emailSettings: { ...configuredGmailSettings, route: { ...route, forwardingVerified: true } },
      drafts: [{ ...draft }],
      messages: [message],
      saveDraftOk: false
    });

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="creator@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <InboxRouteSurface />
      </ManagerWorkspaceProvider>
    );

    await screen.findByLabelText("Reply draft for Send guard");
    await user.click(screen.getByRole("button", { name: "Approve & send" }));

    const fetchMock = vi.mocked(fetch);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url, init]) =>
        String(url).includes("/api/email/drafts/draft-1") && init?.method === "PATCH"
      )).toBe(true)
    );
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/email/drafts/draft-1/send"))).toBe(false);
  });

  it("clears routed Inbox message draft state after reject", async () => {
    const user = userEvent.setup();
    const draft: PendingEmailDraft = {
      id: "draft-1",
      provider: "gmail",
      fromEmail: "creator@gmail.com",
      toEmail: "sender@example.com",
      subject: "Reject guard",
      summary: "Reply requested",
      suggestedReply: "Original reply",
      actionItems: ["Reply"],
      state: "draft",
      attachments: [],
      receivedAt: "2026-06-17T00:00:00.000Z",
      updatedAt: "2026-06-17T00:01:00.000Z"
    };
    const message: RoutedEmailMessage = {
      id: "message-1",
      provider: "gmail",
      fromEmail: "sender@example.com",
      sender: "Sender <sender@example.com>",
      recipients: ["route@example.com"],
      subject: "Reject guard",
      preview: "Can you reply?",
      triage: makeTriage(),
      cardPreview: "Can you reply?",
      cardContentFlags: [],
      verificationMatched: false,
      draft: { ...draft },
      attachments: [],
      receivedAt: "2026-06-17T00:00:00.000Z"
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail" ? { ...connector, status: "connected" } : connector
      ),
      emailRoute: { ...route, forwardingVerified: true },
      emailDrafts: [{ ...draft }],
      emailMessages: [message]
    };
    stubFetchForWorkspace(workspace, {
      emailSettings: { ...configuredGmailSettings, route: { ...route, forwardingVerified: true } },
      drafts: [{ ...draft }],
      messages: [message]
    });

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="creator@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <InboxRouteSurface />
      </ManagerWorkspaceProvider>
    );

    await screen.findByLabelText("Reply draft for Reject guard");
    await user.click(screen.getByRole("button", { name: "Reject" }));

    await waitFor(() =>
      expect(screen.queryByLabelText("Reply draft for Reject guard")).not.toBeInTheDocument()
    );
  });

  it("opens the email wizard directly from the Chinese setup-guide item", async () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: [],
      bootstrapAnswers: {
        ...emptyBootstrapAnswers,
        agentName: "Mina",
        voicePreset: "calm_operator"
      },
      onboardingTodos: [
        {
          id: "todo-connect-email",
          kind: "connect_email",
          label: "连接邮箱",
          description: "连接 Gmail 或 Outlook。",
          done: false
        }
      ]
    };
    stubFetchForWorkspace(workspace);

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>,
      "zh-CN"
    );

    const user = userEvent.setup();
    // Bootstrap is complete; open the auto-collapsed guide first.
    await user.click(await screen.findByRole("button", { name: /打开设置指南/ }));
    await user.click(screen.getByRole("button", { name: /连接邮箱/ }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByText(/Mina 在这里|在这里/)).not.toBeInTheDocument();
    expect(screen.queryByText(/first dependency for inbox management/)).not.toBeInTheDocument();
  });

  it("renders the setup guide card and button in Chinese when the locale is zh-CN", async () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: bootstrapNotes(),
      chatMessages: [],
      bootstrapAnswers: {
        ...emptyBootstrapAnswers,
        agentName: "Mina"
      },
      onboardingTodos: [
        {
          id: "todo-connect-email",
          kind: "connect_email",
          label: "Connect your email",
          description: "Wire up Gmail or Outlook.",
          done: false
        }
      ]
    };
    stubFetchForWorkspace(workspace);

    renderWithIntl(
      <ManagerWorkspaceProvider
        authEmail="me@gmail.com"
        initialWorkspace={workspace}
        signOut={vi.fn()}
        userId="user-1"
      >
        <ChatRouteSurface />
      </ManagerWorkspaceProvider>,
      "zh-CN"
    );

    // Bootstrap is complete; the guide auto-collapses. Open it via the
    // chat-header button before asserting on the card.
    expect(await screen.findByRole("button", { name: "打开设置指南" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "打开设置指南" }));
    expect(await screen.findByRole("heading", { name: "设置指南" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起设置指南" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /连接邮箱/ })).toBeInTheDocument();
    expect(screen.getByText(/剩余 \d+\/\d+/)).toBeInTheDocument();
    expect(screen.queryByText("Setup guide")).not.toBeInTheDocument();
    expect(screen.queryByText("You're all set!")).not.toBeInTheDocument();
  });
});

it("does not fetch generic mail bodies or retired summaries after a connected startup", async () => {
  const workspace: Workspace = { ...initialWorkspace, onboardingComplete: true, notes: bootstrapNotes(),
    emailRoute: { ...route, forwardingVerified: true },
    connectors: [{ ...initialWorkspace.connectors[0], kind: "gmail", status: "connected" }] };
  stubFetchForWorkspace(workspace);
  renderWithIntl(<ManagerWorkspaceProvider initialWorkspace={workspace} userId="startup-owner" signOut={vi.fn()}><p>Startup ready</p></ManagerWorkspaceProvider>);
  expect(await screen.findByText("Startup ready")).toBeVisible();
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url) === "/api/email/drafts")).toBe(true));
  const requests = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
  expect(requests).toContain("/api/workspace?projection=startup");
  expect(requests).not.toContain("/api/email/messages");
  expect(requests).not.toContain("/api/email/summaries");
  expect(requests).not.toContain("/api/email/connectors");
  expect(requests).not.toContain("/api/workspace?projection=content");
});

function IntroductionReplayProbe() {
 const manager=useManagerWorkspace();
 return <div><p>Workspace content</p><button type="button" onClick={manager.showIntroduction}>Replay guide</button></div>;
}
it("resumes a pending interactive tour, saves skip, and replays from the beginning with the chosen manager name",async()=>{
 let saved:Workspace={...initialWorkspace,onboardingComplete:true,notes:bootstrapNotes(),bootstrapAnswers:{...emptyBootstrapAnswers,agentName:"Sora",introductionStatus:"pending"}};
 const fetchMock=vi.fn().mockImplementation(async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(String(input)==="/api/workspace"&&init?.method==="PATCH")saved={...saved,...JSON.parse(String(init.body)).settings};
  return {ok:true,json:async()=>({workspace:saved,connectors:[],drafts:[],messages:[],latest:null,reports:[],confirmation:null})};
 });vi.stubGlobal("fetch",fetchMock);
 const mount=()=>renderWithIntl(<ManagerWorkspaceProvider initialWorkspace={saved} signOut={vi.fn()} userId="guide-owner"><IntroductionReplayProbe/></ManagerWorkspaceProvider>);
 const view=mount();const user=userEvent.setup();
 expect(await screen.findByTitle("Interactive tour with Sora")).toBeInTheDocument();
 await user.click(screen.getByRole("button",{name:"Skip tour"}));
 expect(await screen.findByText("Workspace content")).toBeInTheDocument();expect(saved.bootstrapAnswers?.introductionStatus).toBe("skipped");
 view.unmount();mount();expect(await screen.findByText("Workspace content")).toBeInTheDocument();
 localStorage.setItem("om-product-guide:v1:guide-owner","9");
 await user.click(screen.getByRole("button",{name:"Replay guide"}));
 const frame=await screen.findByTitle("Interactive tour with Sora") as HTMLIFrameElement;
 expect(new URL(frame.src).searchParams.get("step")).toBe("0");
 const session=new URL(frame.src).searchParams.get("session");
 fireEvent(window,new MessageEvent("message",{origin:location.origin,source:frame.contentWindow,data:{channel:"albarque-product-guide-v1",session,kind:"finish",status:"completed"}}));
 expect(await screen.findByText("Workspace content")).toBeInTheDocument();expect(saved.bootstrapAnswers?.introductionStatus).toBe("completed");
});
