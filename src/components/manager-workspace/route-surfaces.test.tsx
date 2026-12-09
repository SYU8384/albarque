vi.mock("./ApprovalInbox",()=>({ApprovalInbox:()=>null}));
import { clearClientResourceCacheForUser, readClientResource } from "@/lib/client-resource-cache";
import { clearMailboxCacheForUser } from "@/lib/mailbox-cache";
import { personalAssessment } from "@/lib/work-suggestion-fixture";
import React from "react";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  ManagerWorkspaceContext,
  type ManagerWorkspaceValue,
} from "./ManagerWorkspaceProvider";
import {
  ChatRouteSurface,
  InboxRouteSurface,
  NotesRouteSurface,
  ObjectRouteSurface,
  RelationshipsRouteSurface,
} from "./route-surfaces";
import { ToastProvider } from "@/components/primitives/Toast";
import {
  workspaceWithEmailState,
  type GenerateDraftResult,
} from "@/components/manager-desk-workflows";
import { initialWorkspace } from "@/lib/sample-workspace";
import type {
  AgentSession,
  EmailForwardingConfirmationSummary,
  EmailLabelSummary,
  EmailTriageV2,
  InboxMessageListItem,
  InboxMessageDetail,
  OnboardingTodoItem,
  PendingEmailDraft,
  Workspace,
} from "@/lib/types";
import enMessages from "@/messages/en.json";
import zhMessages from "@/messages/zh-CN.json";
import { navigateClient } from "@/lib/client-navigation";
import { PrimarySurfaceHost } from "./PrimarySurfaceHost";
import {
  clearInboxCacheForUser,
  defaultInboxQuery,
  emptyInboxCounts,
  getCachedInboxPage,
  getCachedInboxUnreadCounts,
  setCachedInboxPage,
  setCachedInboxUnreadCounts,
  type InboxQuery,
} from "./inbox-cache";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";

const navigationMocks = vi.hoisted(() => ({
  pathname: "/inbox",
  push: vi.fn(),
  replace: vi.fn(),
  searchParams: new URLSearchParams(),
}));

const realtimeMocks = vi.hoisted(() => ({
  emailMessagesCallback: undefined as
    | undefined
    | ((payload: {
        eventType?: "INSERT" | "UPDATE" | "DELETE";
        table?: string;
        new?: { id?: string };
        old?: { id?: string };
      }) => void),
  removeChannel: vi.fn(),
  subscriptionCallback: undefined as undefined | ((status: string) => void),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: navigationMocks.push,
    replace: navigationMocks.replace,
  }),
  usePathname: () => navigationMocks.pathname,
  useSearchParams: () => navigationMocks.searchParams,
}));

vi.mock("@/lib/supabase-browser", () => ({
  createSupabaseBrowserClient: () => {
    const channel = {
      on: vi.fn(
        (
          event: string,
          filter: { table?: string },
          callback: typeof realtimeMocks.emailMessagesCallback,
        ) => {
          if (
            event === "postgres_changes" &&
            filter.table === "email_messages"
          ) {
            realtimeMocks.emailMessagesCallback = callback;
          }
          return channel;
        },
      ),
      subscribe: vi.fn((callback?: (status: string) => void) => {
        realtimeMocks.subscriptionCallback = callback;
        callback?.("SUBSCRIBED");
        return channel;
      }),
    };
    return {
      channel: vi.fn(() => channel),
      removeChannel: realtimeMocks.removeChannel,
    };
  },
}));

function filterTrigger(){return document.querySelector<HTMLButtonElement>('button[aria-controls="inbox-refine-panel"]')!;}
function messageToolbar(){return screen.getByRole("group",{name:"Message actions"});}
function processingQueues(){return screen.getByRole("group",{name:"Mail status"});}
function getQueueButton(label:string|RegExp){return within(processingQueues()).getByRole("button",{name:label});}
// Filter chips expose their unread count in the button's accessible description ("<state>. N unread");
// Needs action also gives its open count first ("<state>. N open, M unread").
function chipShowsUnread(button:HTMLElement,count:number){const description=button.getAttribute("aria-description")??"";return description===`${count} unread`||description.endsWith(`. ${count} unread`)||description.endsWith(`, ${count} unread`);}
function getChipUnread(button:HTMLElement,count:number){if(!chipShowsUnread(button,count))throw new Error(`Waiting for ${count} unread on ${button.getAttribute("aria-label")}; description: ${button.getAttribute("aria-description")}`);return button;}
function queryQueueCount(label:string,count:number){const button=within(processingQueues()).queryByRole("button",{name:label});return button&&chipShowsUnread(button,count)?button:null;}
function getQueueCount(label:string,count:number){const button=queryQueueCount(label,count);if(!button)throw new Error(`Waiting for ${label} count ${count}`);return button;}
function findQueueCount(label:string,count:number){return waitFor(()=>getQueueCount(label,count));}

const emptyEmailForms = {
  "qq": { fromEmail: "", smtpUsername: "", smtpPassword: "" },
  "yahoo": { fromEmail: "", smtpUsername: "", smtpPassword: "" },
  "yahoo_japan": { fromEmail: "", smtpUsername: "", smtpPassword: "" },
  "163": { fromEmail: "", smtpUsername: "", smtpPassword: "" },
  "126": { fromEmail: "", smtpUsername: "", smtpPassword: "" },
  "imap": { fromEmail: "", smtpUsername: "", smtpPassword: "" },
  gmail: {
    fromEmail: "",
    smtpUsername: "",
    smtpPassword: "",
  },
  outlook: {
    fromEmail: "",
    smtpUsername: "",
    smtpPassword: "",
  },
};

function makeTriage(overrides: Partial<EmailTriageV2> = {}): EmailTriageV2 {
  return {
    queue: "fyi",
    priority: "low",
    disposition: "inbox",
    flags: [],
    reason: "Test triage",
    summary: "Test summary",
    suggestedAction: "Archive when done.",
    labels: [],
    suggestedLabels: [],
    dismissedLabels: [],
    source: "fallback",
    userLockedFields: [],
    version: 2,
    ...overrides,
  };
}

function makeManagerValue(
  overrides: Partial<ManagerWorkspaceValue> = {},
): ManagerWorkspaceValue {
  const workspace: Workspace = overrides.workspace ?? {
    ...initialWorkspace,
    onboardingComplete: true,
  };

  return {
    setWorkHelpRequest: vi.fn(),
    persistWorkspaceMutation: vi.fn().mockResolvedValue(undefined),
    userId: "user-1",
    authEmail: "me@gmail.com",
    workspace,
    loadedWorkspace: workspace,
    assistantName: "Mina",
    checklistCollapsed: false,
    effectiveOnboardingTodos: [],
    showSetupGuideGlow: false,
    signOut: vi.fn(),
    openEmailWizard: vi.fn(),
    closeEmailWizard: vi.fn(),
    handleChecklistCollapse: vi.fn(),
    handleChecklistReopen: vi.fn(),
    showConnectionStep: vi.fn(),
    handleChecklistItemClick: vi.fn(),
    handleInlineMessageAction: vi.fn(),
    handleInlineMemoryAction: vi.fn(),
    handleInlineProposalAction: vi.fn(),
    updateAgentPersonalization: vi.fn(),
    // Workflow-state fields surfaced through the context.
    workspaceView: "agent",
    setWorkspaceView: vi.fn(),
    activeSession: undefined,
    activeNote: undefined,
    noteFolders: [],
    activeSessionId: workspace.sessions[0]?.id ?? "",
    setActiveSessionId: vi.fn(),
    setActiveNoteId: vi.fn(),
    newFolderName: "",
    setNewFolderName: vi.fn(),
    bootstrapAnswers: initialWorkspace.bootstrapAnswers ?? {
      creatorProfile: {
        creatorType: "",
        channels: [],
        contentOrOffer: "",
        audience: "",
        goals: [],
        customGoal: "",
        revenueModels: [],
        importantRelationships: "",
        boundariesAndPreferences: "",
      },
      tone: "",
      workflowStyle: "",
      folderPreference: "",
      agentName: "Mina",
      agentNameCustom: "",
      voicePreset: "calm_operator",
      voiceInstructions: "",
    },
    setBootstrapAnswers: vi.fn(),
    bootstrapStep: "creator",
    setBootstrapStep: vi.fn(),
    userDisplayName: "",
    setUserDisplayName: vi.fn(),
    agentStatus: "",
    agentBusy: false,
    emailStatus: "",
    emailBusy: false,
    emailRefreshing: false,
    emailForwardingConfirmation: null,
    emailSummaryBusy: false,
    emailSummaryReport: null,
    emailSummaryReports: [],
    emailForms: emptyEmailForms,
    contactForm: {
      localizedLabels: {},
      label: "",
      email: "",
      organization: "",
      relationshipToUser: "",
      phone: "",
      location: "",
      entityType: "person",
      status: "lead",
      notes: "",
    },
    setContactForm: vi.fn(),
    opportunityForm: {
      title: "",
      contactId: "",
      valueLabel: "",
      deadlineAt: "",
      status: "open",
      notes: "",
    },
    setOpportunityForm: vi.fn(),
    taskForm: {
      title: "",
      status: "open",
      priority: "medium",
      projectId: "",
      opportunityId: "",
      contactId: "",
      blockedReason: "",
      sourceType: "",
      sourceId: "",
      dueAt: "",
    },
    setTaskForm: vi.fn(),
    revisionDrafts: {},
    setRevisionDrafts: vi.fn(),
    calendarForm: {
      title: "",
      kind: "other",
      startsAt: "",
      endsAt: "",
      allDay: false,
      location: "",
      notes: "",
      colorId: "9",
      reminderMinutes: "",
      sourceType: "",
      sourceId: "",
    },
    setCalendarForm: vi.fn(),
    planForm: {
      title: "",
      status: "planned",
      goalIds: [],
      summary: "",
      outcome: "",
      targetAt: "",
      riskSummary: "",
      blockerSummary: "",
      opportunityId: "",
    },
    setPlanForm: vi.fn(),
    editingContactId: undefined,
    editingOpportunityId: undefined,
    editingTaskId: undefined,
    editingCalendarItemId: undefined,
    editingPlanId: undefined,
    patchWorkspaceSettings: vi.fn(),
    updateWorkspaceState: vi.fn(),
    setAgentStatus: vi.fn(),
    updateConnector: vi.fn(),
    togglePermission: vi.fn(),
    refreshEmailState: vi.fn(),
    refreshEmailSetupState: vi.fn(),
    refreshForwardingConfirmation: vi.fn(),
    generateEmailSummaryReport: vi.fn(),
    updateEmailForm: vi.fn(),
    saveEmailConnector: vi.fn(),
    disconnectEmailConnector: vi.fn(),
    rotateVerificationToken: vi.fn(),
    sendForwardingVerification: vi.fn(),
    rotateChatSession: vi.fn(),
    loadChatSessionState: vi.fn(),
    updatePendingEmailDraft: vi.fn(),
    updatePendingEmailDraftReplyMode: vi.fn(),
    savePendingEmailDraft: vi.fn(),
    rejectPendingEmailDraft: vi.fn(),
    sendPendingEmailDraft: vi.fn(),
    updateEmailMessageTriage: vi.fn(),
    generateDraftForEmailMessage: vi.fn(),
    completeBootstrap: vi.fn(),
    useBasicSetup: vi.fn(),
    addFolder: vi.fn(),
    createContact: vi.fn(),
    createOpportunity: vi.fn(),
    createTask: vi.fn(),
    createCalendarItem: vi.fn(),
    createPlan: vi.fn(),
    startNewTask: vi.fn(),
    startNewPlan: vi.fn(),
    updateTask: vi.fn(),
    patchTask: vi.fn(),
    startNewCalendarItem: vi.fn(),
    editContact: vi.fn(),
    cancelContactEdit: vi.fn(),
    editOpportunity: vi.fn(),
    editTask: vi.fn(),
    editCalendarItem: vi.fn(),
    editPlan: vi.fn(),
    approveMutation: vi.fn(),
    rejectMutation: vi.fn(),
    reviseMutation: vi.fn(),
    updateNoteTrust: vi.fn(),
    ...overrides,
  };
}

function makeNote(
  overrides: Partial<Workspace["notes"][number]> = {},
): Workspace["notes"][number] {
  const title = overrides.title ?? "Project notes.md";
  return {
    id:
      overrides.id ?? `note-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    folderPath: overrides.folderPath ?? "Notebook",
    title,
    noteType: overrides.noteType ?? "brand",
    bodyMd: overrides.bodyMd ?? `# ${title}\nUseful note body.`,
    frontmatter: overrides.frontmatter ?? {},
    trustState: overrides.trustState ?? "approved",
    tags: overrides.tags ?? [],
    sourceRefs: overrides.sourceRefs ?? [],
    updatedAt: overrides.updatedAt ?? "2026-07-06T00:00:00.000Z",
  };
}

function renderWithManagerValue(
  value: ManagerWorkspaceValue,
  children: React.ReactNode,
  locale: "en" | "zh-CN" = "en",
) {
  return renderWithIntl(
    <ToastProvider>
      <ManagerWorkspaceContext.Provider value={value}>
        {children}
      </ManagerWorkspaceContext.Provider>
    </ToastProvider>,
    { locale }
  );
}

function actionLabelsForSubject(subject: string) {
  const actions = screen.getByLabelText(`Actions for ${subject}`);
  return Array.from(actions.children)
    .flatMap((element) => element.classList.contains("om-inbox-response-actions") ? Array.from(element.children) : [element])
    .flatMap((element) => {
      if (element instanceof HTMLButtonElement) {
        return [element.getAttribute("aria-label") || element.textContent?.replace(/\s+/g, " ").trim() || ""];
      }
      if (
        element instanceof HTMLElement &&
        element.classList.contains("om-card-menu")
      ) {
        const trigger = Array.from(element.children).find(
          (child): child is HTMLButtonElement =>
            child instanceof HTMLButtonElement,
        );
        return [trigger?.getAttribute("aria-label") || trigger?.textContent?.replace(/\s+/g, " ").trim() || ""];
      }
      return [];
    })
    .filter(Boolean);
}

function labelCounts(
  overrides: Partial<{
    inbox: number;
    unread: number;
    actionableUnread: number;
    done: number;
    suggested: number;
    suggestions: number;
    important: number;
    waiting: number;
    fyi: number;
    spam: number;
    trash: number;
    unreadSuggestions: number;
    unreadImportant: number;
    unreadWaiting: number;
    unreadFyi: number;
    unreadDone: number;
    unreadSpam: number;
    unreadTrash: number;
  }> = {},
) {
  const inbox = overrides.inbox ?? 0;
  const unread = overrides.unread ?? 0;
  const actionableUnread = overrides.actionableUnread ?? 0;
  const done = overrides.done ?? 0;
  const suggested = overrides.suggested ?? 0;
  return {
    inbox,
    unread,
    actionableUnread,
    done,
    suggested,
    views: {
      suggestions: overrides.suggestions ?? 0,
      important: overrides.important ?? 0,
      waiting: overrides.waiting ?? 0,
      fyi: overrides.fyi ?? 0,
      done,
      spam: overrides.spam ?? 0,
      trash: overrides.trash ?? 0,
    },
    unreadViews: {
      suggestions: overrides.unreadSuggestions ?? unread,
      important: overrides.unreadImportant ?? 0,
      waiting: overrides.unreadWaiting ?? 0,
      fyi: overrides.unreadFyi ?? 0,
      done: overrides.unreadDone ?? 0,
      spam: overrides.unreadSpam ?? 0,
      trash: overrides.unreadTrash ?? 0,
    },
  };
}

function inboxListMessage(
  id: string,
  subject: string,
  workflowState: InboxMessageListItem["workflowState"],
): InboxMessageListItem {
  return {
    id,
    provider: "gmail",
    fromEmail: "sender@example.com",
    sender: "Sender <sender@example.com>",
    recipients: ["route@example.com"],
    subject,
    preview: subject,
    cardPreview: subject,
    cardContentFlags: [],
    triage: makeTriage({
      queue:
        workflowState === "waiting"
          ? "waiting"
          : workflowState === "fyi"
            ? "fyi"
            : workflowState === "important"
              ? "review"
              : "to_do",
      priority: "medium",
      summary: subject,
    }),
    verificationMatched: false,
    attachments: [],
    receivedAt: "2026-06-14T00:00:00.000Z",
    workflowState,
    recommendedAction: "none",
    urgencyReasons: [],
    managerSentence: subject,
    replyState: "none",
    workState: "none",
    linkedRecordCount: 0,
    updatedAt: "2026-06-14T00:01:00.000Z",
  };
}

function verifiedInboxWorkspace(
  messages: InboxMessageListItem[] = [],
): Workspace {
  return {
    ...initialWorkspace,
    onboardingComplete: true,
    connectors: initialWorkspace.connectors.map((connector) =>
      connector.kind === "gmail"
        ? { ...connector, status: "connected" }
        : connector,
    ),
    emailRoute: {
      agentEmail: "route@example.com",
      routeKey: "route-key",
      forwardingVerified: true,
      verificationToken: "token",
    },
    emailMessages: messages,
  };
}

function gmailOAuthInboxWorkspace(
  messages: Workspace["emailMessages"] = [],
): Workspace {
  return {
    ...initialWorkspace,
    onboardingComplete: true,
    connectors: initialWorkspace.connectors.map((connector) =>
      connector.kind === "gmail"
        ? {
            ...connector,
            status: "connected" as const,
            email: "linwen@gmail.com",
            emailAuthMethod: "oauth" as const,
          }
        : connector,
    ),
    emailRoute: {
      agentEmail: "route@example.com",
      routeKey: "route-key",
      forwardingVerified: false,
      verificationToken: "token",
    },
    emailMessages: messages,
  };
}

function stubCompactViewport() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 900px)",
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function stubWideViewport() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

function actionsForSubject(subject: string) {
  return screen.getByLabelText(`Actions for ${subject}`);
}

function moveLabelsForSubject(subject: string) {
  const actions = screen.getByLabelText(`Actions for ${subject}`);
  const moveMenu = actions.querySelector(".om-card-menu-group");
  if (!moveMenu) return [];
  return Array.from(moveMenu.querySelectorAll("button")).map(
    (button) => button.textContent?.replace(/\s+/g, " ").trim() ?? "",
  );
}

async function expectDirectReplyComposer(user: ReturnType<typeof userEvent.setup>, subject: string) {
  const reply = within(responseActions()).getByRole("button", { name: "Reply" });
  await user.click(reply);
  const composer = screen.getByRole("group", { name: "Reply composer" });
  expect(within(composer).getByRole("textbox", { name: `Manual reply for ${subject}` })).toBeInTheDocument();
  expect(within(composer).getByRole("button", { name: "Draft with Mina" })).toBeEnabled();
  expect(within(composer).getByRole("button", { name: "Revise with Mina" })).toBeDisabled();
  await user.click(within(composer).getByRole("button", { name: "Cancel" }));
}

function responseActions() {
  return screen.getByRole("group", { name: "Reply and forward" });
}

function moreLabelsForSubject(subject: string) {
  const actions = screen.getByLabelText(`Actions for ${subject}`);
  const moreMenu = actions.querySelector(".om-card-more-menu");
  if (!moreMenu) return [];
  return Array.from(moreMenu.querySelectorAll(".om-card-menu-list > button")).map(
    (button) => button.textContent?.replace(/\s+/g, " ").trim() ?? "",
  );
}

function markLabelsForSubject(subject: string) {
  const actions = screen.getByLabelText(`Actions for ${subject}`);
  const markMenu = actions.querySelector(".om-card-mark-menu");
  if (!markMenu) return [];
  return Array.from(markMenu.querySelectorAll(".om-card-menu-list > button")).map(
    (button) => button.textContent?.replace(/\s+/g, " ").trim() ?? "",
  );
}

function menuButtonByText(menu: HTMLElement, label: string) {
  const button = Array.from(
    menu.querySelectorAll<HTMLButtonElement>(".om-card-menu-list button"),
  ).find((item) => item.textContent?.replace(/\s+/g, " ").trim() === label);
  expect(button).toBeTruthy();
  return button as HTMLButtonElement;
}

function menuItemByText(menu: HTMLElement, label: string) {
  return within(menu).getByRole("menuitem", { name: label });
}

function currentHref() {
  return `${window.location.pathname}${window.location.search}`;
}

async function openMoreForSubject(
  user: ReturnType<typeof userEvent.setup>,
  subject: string,
) {
  const actions = screen.getByLabelText(`Actions for ${subject}`);
  const moreMenu = actions.querySelector(".om-card-more-menu");
  expect(moreMenu).toBeTruthy();
  await user.click(within(moreMenu as HTMLElement).getByRole("button", { name: "More" }));
  return moreMenu as HTMLElement;
}

beforeEach(() => {
  navigationMocks.pathname = "/inbox";
  window.history.replaceState(null, "", "/inbox");
  realtimeMocks.emailMessagesCallback = undefined;
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  clearClientResourceCacheForUser("user-1");
  clearMailboxCacheForUser("user-1");
  clearInboxCacheForUser("user-1");
  clearInboxCacheForUser("user-hollin");
  navigationMocks.push.mockClear();
  navigationMocks.replace.mockClear();
  navigationMocks.searchParams = new URLSearchParams();
  realtimeMocks.removeChannel.mockClear();
  vi.unstubAllGlobals();
});

const baseTodo: OnboardingTodoItem = {
  id: "todo-connect-email",
  kind: "connect_email",
  label: "Connect your email",
  description: "Wire up Gmail or Outlook.",
  done: false,
};

const forwardingConfirmation: EmailForwardingConfirmationSummary = {
  provider: "gmail",
  receivedAt: "2026-06-13T00:00:00Z",
  subject: "Gmail Forwarding Confirmation",
  code: "123456789",
};

describe("NotesRouteSurface", () => {
  it("opens manager note recovery from Notes and applies the restored body to the workspace", async () => {
    const current = makeNote({ id: "agents", title: "AGENTS.md", bodyMd: "Current instructions" });
    const workspace = { ...initialWorkspace, agentsNoteId: current.id, notes: [current] };
    const updateWorkspaceState = vi.fn();
    const backupPath = "OpenClaw/_backup_2026-06-21T12-00-00-000Z";
    const restoredNote = { id: current.id, bodyMd: "Earlier instructions", updatedAt: "2026-11-13T00:00:00Z" };
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ backups: [{ backupPath, updatedAt: "2026-06-21T12:00:00Z" }] }))
      .mockResolvedValueOnce(Response.json({ restoredNote })));

    renderWithManagerValue(makeManagerValue({ workspace, updateWorkspaceState }), <NotesRouteSurface />);
    await userEvent.click(screen.getByRole("button", { name: "Restore manager note" }));
    await userEvent.click(await screen.findByRole("button", { name: /Backup from/ }));
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));

    expect(await screen.findByText(/Manager note restored/)).toBeInTheDocument();
    expect(updateWorkspaceState.mock.calls[0][0](workspace).notes).toEqual([{ ...current, ...restoredNote }]);
  });

  it("does not preview archived legacy root notes when there are no visible notes", () => {
    const heartbeatNote = makeNote({
      id: "legacy-heartbeat",
      folderPath: "OpenClaw",
      title: "HEARTBEAT.md",
      noteType: "archive",
      bodyMd: "# HEARTBEAT.md\nFuture heartbeat loop",
      trustState: "archived",
      tags: ["legacy-canonical"],
    });
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: [heartbeatNote],
    };

    renderWithManagerValue(
      makeManagerValue({
        workspace,
        activeNote: heartbeatNote,
      }),
      <NotesRouteSurface />,
    );

    expect(screen.getByText("0 visible notes")).toBeInTheDocument();
    expect(screen.getByText("No notes yet")).toBeInTheDocument();
    expect(screen.queryByText("Select a note")).not.toBeInTheDocument();
    expect(screen.queryByText("HEARTBEAT.md")).not.toBeInTheDocument();
    expect(screen.queryByText("Future heartbeat loop")).not.toBeInTheDocument();
  });

  it("falls back to the first visible note when the active note is hidden", () => {
    const heartbeatNote = makeNote({
      id: "legacy-heartbeat",
      folderPath: "OpenClaw",
      title: "HEARTBEAT.md",
      noteType: "archive",
      bodyMd: "# HEARTBEAT.md\nFuture heartbeat loop",
      trustState: "archived",
    });
    const visibleNote = makeNote({
      id: "visible-note",
      folderPath: "Notebook",
      title: "Project notes.md",
      bodyMd: "# Project notes\nVisible note body.",
    });
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      notes: [heartbeatNote, visibleNote],
    };

    renderWithManagerValue(
      makeManagerValue({
        workspace,
        activeNote: heartbeatNote,
      }),
      <NotesRouteSurface />,
    );

    expect(screen.getByText("1 visible note")).toBeInTheDocument();
    expect(screen.queryByText("HEARTBEAT.md")).not.toBeInTheDocument();
    expect(screen.queryByText("Future heartbeat loop")).not.toBeInTheDocument();
    expect(screen.getAllByText("Project notes.md").length).toBeGreaterThan(0);
    expect(screen.getByText("Visible note body.")).toBeInTheDocument();
  });
});

describe("InboxRouteSurface", () => {
  it("suspends an inactive Inbox and reconciles immediately on return", async () => {
    const timers = new Map<number, () => void>(); let timerId = 0;
    const interval = vi.spyOn(window,"setInterval").mockImplementation(((callback: () => void) => { const id=++timerId; timers.set(id,callback); return id; }) as typeof window.setInterval);
    const clear = vi.spyOn(window,"clearInterval").mockImplementation(id => { timers.delete(Number(id)); });
    const message=inboxListMessage("idle-cost-source","Preserved Inbox row","important");
    const fetcher=vi.fn(async(_input: RequestInfo | URL)=>Response.json({messages:[message],counts:{...emptyInboxCounts(),important:1},unreadCounts:emptyInboxCounts(),labels:[],accounts:[],enabled:false}));
    vi.stubGlobal("fetch",fetcher);
    const workspace=verifiedInboxWorkspace();
    function ActivityHarness(){const [active,setActive]=React.useState(true);return <><button onClick={()=>setActive(value=>!value)}>Toggle page activity</button><section hidden={!active}><InboxRouteSurface active={active}/></section></>;}
    const view=renderWithManagerValue(makeManagerValue({workspace,loadedWorkspace:workspace}),<ActivityHarness/>);
    const listCalls=()=>fetcher.mock.calls.filter(call=>String(call[0]).startsWith("/api/email/messages?")).length;
    try {
      expect((await screen.findAllByText("Preserved Inbox row")).length).toBeGreaterThan(0);
      await act(async()=>{});const before=listCalls();expect(before).toBeGreaterThan(0);
      const badge={...emptyInboxCounts(),important:7};setCachedInboxUnreadCounts("user-1",badge);
      fireEvent.click(screen.getByText("Toggle page activity"));
      expect(getCachedInboxUnreadCounts("user-1")).toEqual(badge);
      await act(async()=>{for(const callback of [...timers.values()])callback();window.dispatchEvent(new Event("email-follow-ups-changed"));});
      expect(listCalls()).toBe(before);
      fireEvent.click(screen.getByText("Toggle page activity"));
      await waitFor(()=>expect(listCalls()).toBeGreaterThan(before));
      expect(screen.getAllByText("Preserved Inbox row")[0]).toBeVisible();
    } finally {view.unmount();interval.mockRestore();clear.mockRestore();}
  });

  it("keeps the original Inbox layout even for a legacy Aging URL", async () => {
    navigationMocks.searchParams = new URLSearchParams("aging=all");
    window.history.replaceState(null, "", "/inbox?aging=all");
    const message = inboxListMessage("aging-source", "Older review request", "important");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      messages: [message], counts: { ...emptyInboxCounts(), important: 1 }, unreadCounts: emptyInboxCounts(),
      labels: [], accounts: [], enabled: false,
    })));
    const workspace = verifiedInboxWorkspace();
    const { container } = renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }), <InboxRouteSurface />);
    expect((await screen.findAllByText("Older review request")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "Aging" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Aging" })).not.toBeInTheDocument();
    expect(container.querySelector(".om-inbox-aging-filter")).toBeNull();
  });

  it("shows off-page delivery addresses in one Inbox row and opens the chosen copy", async () => {
    const first = { ...inboxListMessage("main-copy", "Delivered to both addresses", "suggestions"), accountId: "account-a", accountEmail: "a@example.com", deliveryKey: "shared-source", deliveryCopies: [
      { id: "main-copy", accountId: "account-a", accountEmail: "a@example.com", isUnread: true, workflowState: "suggestions" as const },
      { id: "off-page-copy", accountId: "account-b", accountEmail: "b@example.com", isUnread: false, workflowState: "suggestions" as const },
    ] };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/email/messages/off-page-copy") return Response.json({ message: { ...first, id: "off-page-copy", bodyText: "The chosen original copy.", thread: [] } });
      return Response.json({ messages: [first], counts: { ...emptyInboxCounts(), suggestions: 2 }, unreadCounts: emptyInboxCounts(), labels: [], accounts: [], enabled: false });
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }), <InboxRouteSurface />);
    await userEvent.click(await screen.findByText("Received at 2 addresses"));
    await userEvent.click(screen.getByRole("button", { name: "b@example.com Read" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input) === "/api/email/messages/off-page-copy")).toBe(true));
    expect(screen.getAllByRole("option", { name: /Delivered to both addresses/ })).toHaveLength(1);
  });

  it("restores included and excluded Inbox chips on remount and keeps them outside Advanced search", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/messages?")) return Response.json({
        messages: [], hasPinned: false, hasUnpinned: false,
      });
      return Response.json({ labels: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace = verifiedInboxWorkspace();
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    const mounted = renderWithManagerValue(manager, <InboxRouteSurface />);
    await userEvent.click(await screen.findByRole("button", { name: "FYI" }));
    await userEvent.click(screen.getByRole("button", { name: "FYI" }));
    await userEvent.click(screen.getByRole("button", { name: "For review" }));
    expect(screen.getByRole("button", { name: "FYI" })).toHaveAttribute("data-selection", "exclude");
    expect(screen.getByRole("button", { name: "For review" })).toHaveAttribute("data-selection", "include");
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => {
      const url = new URL(String(input), "https://fixture.invalid");
      return url.pathname === "/api/email/messages" &&
        url.searchParams.getAll("workflow").join(",") === "important";
    })).toBe(true));
    await userEvent.click(filterTrigger());
    const filters = screen.getByRole("dialog", { name: "Advanced search" });
    expect(within(filters).queryByRole("group", { name: "Mail status" })).not.toBeInTheDocument();
    expect(within(filters).queryByRole("group", { name: "Categories" })).not.toBeInTheDocument();
    mounted.unmount();
    navigationMocks.searchParams = new URLSearchParams();
    window.history.replaceState(null, "", "/inbox");
    renderWithManagerValue(manager, <InboxRouteSurface />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "FYI" })).toHaveAttribute("data-selection", "exclude");
      expect(screen.getByRole("button", { name: "For review" })).toHaveAttribute("data-selection", "include");
    });
  });
  it("opens Mailing lists from a client-navigated Inbox and returns with its filters", async () => {
    const closeDescriptor = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: () => {} });
    try {
      navigationMocks.pathname = "/manager";
      const original = "/inbox?workflow=fyi&q=news";
      window.history.replaceState(null, "", original);
      navigationMocks.searchParams = new URLSearchParams("workflow=fyi&q=news");
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({
        lists: [], scans: [], accounts: [], enabled: false,
        messages: [], labels: [], counts: emptyInboxCounts(), unreadCounts: emptyInboxCounts()
      })));
      const workspace = verifiedInboxWorkspace();
      renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }),
        <PrimarySurfaceHost><div>Stale server route child</div></PrimarySurfaceHost>);
      const link = await screen.findByRole("link", { name: "Mailing lists" });
      await userEvent.click(link);
      expect(await screen.findByRole("heading", { name: "Mailing lists" })).toBeVisible();
      expect(window.location.pathname).toBe("/inbox/mailing-lists");
      expect(new URLSearchParams(window.location.search).get("returnTo")).toBe(original);
      await userEvent.click(screen.getByRole("link", { name: "Back to Inbox" }));
      expect(window.location.pathname + window.location.search).toBe(original);
      expect(screen.getByRole("searchbox", { name: "Search mail" })).toHaveValue("news");
      expect(screen.queryByRole("heading", { name: "Mailing lists" })).not.toBeInTheDocument();
    } finally {
      if (closeDescriptor) Object.defineProperty(HTMLDialogElement.prototype, "close", closeDescriptor);
      else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    }
  });


  it("resolves saved opening filters before requesting the first message page", async () => {
    let resolvePreferences!: (response: Response) => void;
    const preferences = new Promise<Response>(resolve => { resolvePreferences = resolve; });
    const counts = { ...emptyInboxCounts(), important: 1 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/email/inbox-preferences") return preferences;
      if (url.startsWith("/api/email/messages?")) return Response.json({
        messages: [inboxListMessage("saved-opening", "Saved view message", "important")],
        hasPinned: false, hasUnpinned: true
      });
      if (url.startsWith("/api/email/inbox/counts?")) return Response.json({counts, unreadCounts: counts});
      return Response.json({labels: []});
    });
    vi.stubGlobal("fetch", fetchMock);
    // Hold the idle filter-chip prefetches: they request neighbouring views and are not opening requests.
    vi.stubGlobal("requestIdleCallback", () => 0);vi.stubGlobal("cancelIdleCallback", () => undefined);
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(makeManagerValue({workspace, loadedWorkspace: workspace}), <InboxRouteSurface />);
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/email/messages?"))).toBe(false);
    await act(async () => resolvePreferences(Response.json({filters: ["q:important"]})));
    expect((await screen.findAllByText("Saved view message")).length).toBeGreaterThan(0);
    const messageRequests = fetchMock.mock.calls.map(([url]) => String(url)).filter(url => url.startsWith("/api/email/messages?"));
    expect(messageRequests.length).toBeGreaterThan(0);
    expect(messageRequests.every(url => url.includes("workflow=important") && !url.includes("workflow=suggestions") && url.includes("includeCounts=false"))).toBe(true);
  });

  it.each([false, true])("keeps loaded messages usable when counts fail (empty=%s)", async (empty) => {
    navigationMocks.searchParams = new URLSearchParams("workflow=important");
    window.history.replaceState(null, "", "/inbox?workflow=important");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/inbox/counts?")) return Response.json({error: "Counts unavailable"}, {status: 503});
      if (url.startsWith("/api/email/messages?")) return Response.json({
        messages: empty ? [] : [inboxListMessage("counts-failed", "Mail remains available", "important")],
        hasPinned: false, hasUnpinned: !empty
      });
      return Response.json({labels: []});
    }));
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(makeManagerValue({workspace, loadedWorkspace: workspace}), <InboxRouteSurface />);
    expect(await screen.findByRole("button", {name: "Retry counts"})).toBeEnabled();
    if (!empty) {
      expect((await screen.findAllByText("Mail remains available")).length).toBeGreaterThan(0);
      expect(screen.getByText("Updating counts…")).toBeInTheDocument();
    } else {
      await waitFor(() => expect(screen.queryByText("Loading Inbox...")).not.toBeInTheDocument());
    }
    expect(screen.queryByText("Could not load messages")).not.toBeInTheDocument();
    expect(queryQueueCount('For review', 0)).not.toBeInTheDocument();
  });

  it("ignores a delayed count bundle after navigating to another Inbox query", async () => {
    navigationMocks.searchParams = new URLSearchParams("workflow=important");
    window.history.replaceState(null, "", "/inbox?workflow=important");
    let resolveOldCounts!: (response: Response) => void;
    const oldCounts = new Promise<Response>(resolve => { resolveOldCounts = resolve; });
    const counts = {...emptyInboxCounts(), fyi: 2};
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const fyi = new URL(url, "http://localhost").searchParams.getAll("workflow").join(",") === "fyi";
      if (url.startsWith("/api/email/inbox/counts?")) {
        return fyi ? Response.json({counts, unreadCounts: counts}) : oldCounts;
      }
      if (url.startsWith("/api/email/messages?")) return Response.json({
        messages: [inboxListMessage(fyi ? "new-query" : "old-query", fyi ? "Current Updates mail" : "Old Important mail", fyi ? "fyi" : "important")],
        hasPinned: false, hasUnpinned: true
      });
      return Response.json({labels: []});
    }));
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(makeManagerValue({workspace, loadedWorkspace: workspace}), <InboxRouteSurface />);
    await screen.findAllByText("Old Important mail");
    await userEvent.click(getQueueButton("For review"));
    await userEvent.click(getQueueButton(/^FYI/));
    await screen.findAllByText("Current Updates mail");
    expect(await findQueueCount('FYI', 2)).toBeInTheDocument();
    await act(async () => resolveOldCounts(Response.json({counts: {...counts, fyi: 999}, unreadCounts: {...counts, fyi: 999}})));
    expect(getQueueCount('FYI', 2)).toBeInTheDocument();
    expect(screen.queryByText("Old Important mail")).not.toBeInTheDocument();
  });

  it("shows opening messages before delayed exact counts resolve", async () => {
    window.history.replaceState(null, "", "/inbox?workflow=important");
    navigationMocks.searchParams = new URLSearchParams("workflow=important");
    let resolveCounts!: (response: Response) => void;
    const countsResponse = new Promise<Response>(resolve => { resolveCounts = resolve; });
    const counts = { ...emptyInboxCounts(), important: 7 };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/inbox/counts?")) return countsResponse.then(response => response.clone());
      if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
        if (!url.includes("includeCounts=false")) return countsResponse.then(response => response.clone());
        return new Response(JSON.stringify({
          messages: [inboxListMessage("fast-opening", "Ready before counts", "important")],
          hasPinned: false, hasUnpinned: true
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ labels: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace = verifiedInboxWorkspace();
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);
    expect((await screen.findAllByText("Ready before counts")).length).toBeGreaterThan(0);
    expect(queryQueueCount('For review', 0)).not.toBeInTheDocument();
    await act(async () => resolveCounts(new Response(JSON.stringify({
      counts, unreadCounts: counts, hasPinned: false, hasUnpinned: true
    }), { status: 200 })));
    expect(await findQueueCount('For review', 7)).toBeInTheDocument();
  });


  it("marks an Inbox message whose current triage is delayed", async () => {
    const message = inboxListMessage(
      "message-triage-retry",
      "Needs triage retry",
      "suggestions",
    );
    message.triageProcessingState = "dead_lettered";
    message.triage.reviewState = "delayed";
    const workspace = verifiedInboxWorkspace([message]);

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect(await screen.findByRole("status", { name: "Triage delayed" })).toBeInTheDocument();
    expect((await screen.findAllByText("Triage delayed")).length).toBe(1);
  });

  it("does not show a stale dead-letter badge after successful reanalysis", async () => {
    const message = inboxListMessage(
      "message-triage-recovered",
      "Triage recovered",
      "suggestions",
    );
    message.triageProcessingState = "dead_lettered";
    message.triage.reviewState = "completed";
    const workspace = verifiedInboxWorkspace([message]);

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect(screen.queryByText("Triage needs retry")).not.toBeInTheDocument();
    expect(screen.queryByText("Triage delayed")).not.toBeInTheDocument();
  });
  it("loads and appends the next Inbox page when the message list reaches the bottom", async () => {
    const first = {
      ...inboxListMessage("page-1", "First page", "suggestions"),
      isUnread: true,
    };
    const second = {
      ...inboxListMessage("page-2", "Second page", "suggestions"),
      isUnread: true,
    };
    const counts = {
      suggestions: 2,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    let resolveNextPage: ((response: Response) => void) | undefined;
    const nextPageResponse = new Promise<Response>((resolve) => {
      resolveNextPage = resolve;
    });
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url.includes("cursor=page-cursor")) {
        return nextPageResponse.then(response => response.clone());
      }
      if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [first],
              counts,
              unreadCounts: counts,
              nextCursor: "page-cursor",
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect((await screen.findAllByText("First page")).length).toBeGreaterThan(
      0,
    );
    const list = screen.getByRole("listbox", { name: "Inbox messages" });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 25));
    });
    expect(fetchMock.mock.calls.filter(([input]) =>
      String(input).includes("cursor=page-cursor"),
    )).toHaveLength(0);
    Object.defineProperties(list, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 800 },
      scrollTop: { configurable: true, value: 400 },
    });
    fireEvent.scroll(list);
    fireEvent.scroll(list);

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([input]) =>
          String(input).includes("cursor=page-cursor"),
        ),
      ).toHaveLength(1),
    );
    resolveNextPage?.(
      new Response(JSON.stringify({ messages: [first, second] }), {
        status: 200,
      }),
    );

    expect((await screen.findAllByText("Second page")).length).toBeGreaterThan(
      0,
    );
    expect(
      fetchMock.mock.calls.some(([input]) => {
        const url = String(input);
        return (
          url.includes("cursor=page-cursor") &&
          url.includes("includeCounts=false")
        );
      }),
    ).toBe(true);
    expect(screen.getAllByText("First page").length).toBeGreaterThan(0);
  });

  it.each([false, true])("allows a manual continuation and retry with an empty first page (%s)", async (emptyFirstPage) => {
    const first = inboxListMessage(
      "retry-1",
      "Retry first page",
      "suggestions",
    );
    const second = inboxListMessage(
      "retry-2",
      "Retry second page",
      "suggestions",
    );
    const counts = {
      suggestions: 2,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    let continuationCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts"))
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        if (url.includes("cursor=retry-cursor")) {
          continuationCalls += 1;
          return Promise.resolve(
            continuationCalls === 1
              ? new Response(JSON.stringify({ error: "Temporary failure" }), {
                  status: 500,
                })
              : new Response(JSON.stringify({ messages: [second] }), {
                  status: 200,
                }),
          );
        }
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: emptyFirstPage ? [] : [first],
                counts,
                unreadCounts: counts,
                nextCursor: "retry-cursor",
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Load more messages" }));
    await user.click(await screen.findByRole("button", { name: "Could not load more. Retry" }));
    expect(
      (await screen.findAllByText("Retry second page")).length,
    ).toBeGreaterThan(0);
    expect(continuationCalls).toBe(2);
  });

  it.each([200, 500])("ignores a late continuation (%i) after the Inbox filter changes", async (status) => {
    const oldFirst = inboxListMessage(
      "stale-first",
      "Old first page",
      "suggestions",
    );
    const staleNext = inboxListMessage(
      "stale-next",
      "Stale continuation",
      "suggestions",
    );
    const fyiMessage = inboxListMessage("fresh-fyi", "Fresh Updates query", "fyi");
    const counts = {
      suggestions: 2,
      important: 0,
      waiting: 0,
      fyi: 1,
      done: 0,
      spam: 0,
      trash: 0,
    };
    let resolveContinuation: ((response: Response) => void) | undefined;
    const continuation = new Promise<Response>((resolve) => {
      resolveContinuation = resolve;
    });
    let continuationStarted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts"))
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        if (url.includes("cursor=stale-cursor")) {
          continuationStarted = true;
          return continuation;
        }
        if (new URL(url, "http://localhost").searchParams.getAll("workflow").join(",") === "fyi")
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [fyiMessage],
                counts,
                unreadCounts: counts,
              }),
              { status: 200 },
            ),
          );
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [oldFirst],
                counts,
                unreadCounts: counts,
                nextCursor: "stale-cursor",
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };
    const user = userEvent.setup();

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );
    expect(
      (await screen.findAllByText("Old first page")).length,
    ).toBeGreaterThan(0);
    await user.click(await screen.findByRole("button", { name: "Load more messages" }));
    await waitFor(() => expect(continuationStarted).toBe(true));
    await user.click(getQueueButton(/^FYI/));
    expect(
      (await screen.findAllByText("Fresh Updates query")).length,
    ).toBeGreaterThan(0);
    await act(async () => {
      resolveContinuation?.(Response.json(
        status === 200 ? { messages: [staleNext] } : { error: "Stale failure" },
        { status },
      ));
    });

    expect(screen.getAllByText("Fresh Updates query").length).toBeGreaterThan(0);
    expect(screen.queryByText("Stale continuation")).not.toBeInTheDocument();
    const previousQuery = {
      ...defaultInboxQuery(["suggestions", "important", "waiting", "fyi", "done"]),
      conversations: true,
      includeOutgoing: true,
    };
    expect(getCachedInboxPage("user-1", previousQuery)?.messages.map(({ id }) => id)).toEqual([oldFirst.id]);
    expect(screen.queryByRole("button", { name: "Could not load more. Retry" })).not.toBeInTheDocument();
  });

  it("selects every matching message and marks loaded rows read optimistically", async () => {
    const user = userEvent.setup();
    const message = {
      ...inboxListMessage(
        "all-match-1",
        "Unread matching message",
        "suggestions",
      ),
      isUnread: true,
    };
    const counts = {
      suggestions: 226,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    let resolveBulk: ((response: Response) => void) | undefined;
    const bulkResponse = new Promise<Response>((resolve) => {
      resolveBulk = resolve;
    });
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url === "/api/email/messages/bulk") return bulkResponse.then(response => response.clone());
      if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [message],
              counts,
              unreadCounts: counts,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect(
      await screen.findByRole("option", {
        name: /Unread matching message.*Unread/i,
      }),
    ).toBeInTheDocument();
    const toolbar = screen.getByRole("toolbar", { name: "Bulk email actions" });
    await user.click(within(toolbar).getByRole("checkbox"));
    expect(
      within(toolbar).getByText("226 matching selected"),
    ).toBeInTheDocument();
    expect(
      within(messageToolbar()).queryByRole("button", { name: "Adjust status" }),
    ).not.toBeInTheDocument();
    await user.click(within(messageToolbar()).getByRole("button", { name: "Mark" }));
    await user.click(within(messageToolbar()).getByRole("menuitem", { name: "Read" }));

    expect(
      screen.getByRole("option", { name: /Unread matching message/i }),
    ).not.toHaveAccessibleName(/Unread$/i);
    expect(within(toolbar).getByText("Marking 226...")).toBeInTheDocument();
    const bulkCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === "/api/email/messages/bulk",
    );
    expect(bulkCall).toBeTruthy();
    expect(JSON.parse(String((bulkCall?.[1] as RequestInit).body))).toEqual({
      action: "mark_read",
      selection: {
        mode: "query",
        query: {
          category: [],
          flag: "all",
          flagged: false,
          priority: "all",
          q: "",
          unread: false,
          workflows: ["suggestions", "important", "waiting", "fyi", "done"],
          sort: "newest",
          conversations: true, includeOutgoing: true,
        },
        excludedMessageIds: [],
      },
    });

    resolveBulk?.(
      new Response(
        JSON.stringify({
          updatedCount: 226,
          updated: [],
          skipped: [],
          errors: [],
        }),
        { status: 200 },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByText("Marking 226...")).not.toBeInTheDocument(),
    );
  });

  it("restores read styling and all-matching selection when bulk read fails", async () => {
    const user = userEvent.setup();
    const message = {
      ...inboxListMessage(
        "rollback-read",
        "Rollback unread message",
        "suggestions",
      ),
      isUnread: true,
    };
    const counts = {
      suggestions: 226,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts"))
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        if (url === "/api/email/messages/bulk")
          return Promise.resolve(
            new Response(JSON.stringify({ error: "Bulk read failed" }), {
              status: 500,
            }),
          );
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?"))
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [message],
                counts,
                unreadCounts: counts,
              }),
              { status: 200 },
            ),
          );
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );
    const toolbar = await screen.findByRole("toolbar", {
      name: "Bulk email actions",
    });
    await user.click(within(toolbar).getByRole("checkbox"));
    await user.click(within(messageToolbar()).getByRole("button", { name: "Mark" }));
    await user.click(within(messageToolbar()).getByRole("menuitem", { name: "Read" }));

    expect(await screen.findByText("Bulk read failed")).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /Rollback unread message.*Unread/i }),
    ).toBeInTheDocument();
    expect(
      within(toolbar).getByText("226 matching selected"),
    ).toBeInTheDocument();
  });
  it("closes standalone Compose after saving and confirms where to find the draft", async () => {
    const user = userEvent.setup();
    const draft: PendingEmailDraft = {
      id: "standalone-draft",
      provider: "gmail",
      fromEmail: "creator@example.com",
      toEmail: "recipient@example.com",
      subject: "Saved subject",
      summary: "Saved subject",
      suggestedReply: "Saved message",
      actionItems: [],
      state: "draft",
      attachments: [],
      receivedAt: "2026-07-12T00:00:00.000Z",
      updatedAt: "2026-07-12T00:00:00.000Z",
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url === "/api/email/drafts" && init?.method === "POST") {
            return Promise.resolve(
              new Response(JSON.stringify({ draft }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }),
            );
          }
          if (url === "/api/email/drafts?mailbox=drafts") {
            return Promise.resolve(
              new Response(JSON.stringify({ drafts: [draft] }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }),
            );
          }
          if (url === "/api/email/drafts?mailbox=sent") {
            return Promise.resolve(
              new Response(
                JSON.stringify({ drafts: [{ ...draft, state: "sent" }] }),
                {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                },
              ),
            );
          }
          if (
            url === "/api/email/drafts/standalone-draft/send" &&
            init?.method === "POST"
          ) {
            return Promise.resolve(
              new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { "Content-Type": "application/json" },
              }),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify({}), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }),
    );

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(screen.getByRole("button", { name: "Compose" }));
    const toInput = screen.getByLabelText("To");
    await user.type(toInput, "recipient@example.com{Enter}");
    await user.type(toInput, "second@example.com{Enter}");
    expect(screen.getByText("recipient@example.com")).toBeInTheDocument();
    expect(screen.getByText("second@example.com")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "To" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Subject"), "Saved subject");
    await user.type(screen.getByLabelText("Message"), "Saved message");
    await user.click(screen.getByRole("button", { name: "Save draft" }));

    const saveRequest = vi.mocked(fetch).mock.calls.find(
      ([input, init]) => String(input) === "/api/email/drafts" && init?.method === "POST",
    );
    expect(JSON.parse(String(saveRequest?.[1]?.body))).toMatchObject({
      toEmails: ["recipient@example.com", "second@example.com"],
    });

    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Mail compose and mailbox" }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getAllByRole("status").some(status => status.textContent?.includes("Draft saved."))).toBe(true);
    expect(
      screen.getByRole("button", { name: "View drafts" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "View drafts" }));
    expect(
      await screen.findByRole("button", { name: "Mailbox view: Drafts" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Saved subject")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Delete draft Saved subject" }),
    ).toBeInTheDocument();

    await user.click(screen.getByText("Saved subject"));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByRole("button", { name: "Mailbox view: Sent" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Saved subject")).toBeInTheDocument();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/email/drafts/standalone-draft" &&
            init?.method === "PATCH",
        ),
    ).toBe(false);
  });

  it("suggests known recipients and keeps the configured signature visible while composing", async () => {
    const user = userEvent.setup();
    const draft: PendingEmailDraft = {
      id: "recipient-draft",
      provider: "gmail",
      fromEmail: "creator@example.com",
      toEmail: "prescott@hollin.jp",
      subject: "Hello",
      summary: "Hello",
      suggestedReply: "Message",
      composeSignature: { closingPhrase: "Best", signatureName: "Wen" },
      actionItems: [],
      state: "draft",
      attachments: [],
      receivedAt: "2026-07-14T00:00:00.000Z",
      updatedAt: "2026-07-14T00:00:00.000Z",
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
    };
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/email/compose-context")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                signature: { closingPhrase: "Best", signatureName: "Wen" },
                recipients: [
                  {
                    email: "prescott@hollin.jp",
                    displayName: "Prescott Clara",
                    lastUsedAt: "2026-07-14T00:00:00.000Z",
                  },
                ],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        if (url === "/api/email/drafts" && init?.method === "POST")
          return Promise.resolve(
            new Response(JSON.stringify({ draft }), {
              status: 201,
              headers: { "Content-Type": "application/json" },
            }),
          );
        return Promise.resolve(
          new Response(JSON.stringify({}), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      });
    vi.stubGlobal("fetch", fetchMock);

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );
    await user.click(screen.getByRole("button", { name: "Compose" }));
    expect(
      await screen.findByLabelText("Signature closing phrase"),
    ).toHaveValue("Best");
    expect(screen.getByLabelText("Signature name")).toHaveValue("Wen");

    const to = screen.getByLabelText("To");
    await user.click(to);
    await user.type(to, "pre");
    await user.keyboard("[Enter]");
    expect(
      screen.getByTitle("Prescott Clara <prescott@hollin.jp>"),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText("Subject"), "Hello");
    await user.type(screen.getByLabelText("Message"), "Message");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === "/api/email/drafts" && init?.method === "POST",
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String((call?.[1] as RequestInit).body))).toMatchObject(
        {
          toEmails: ["prescott@hollin.jp"],
          composeSignature: { closingPhrase: "Best", signatureName: "Wen" },
        },
      );
    });
  });

  it("lists muted conversations in the Muted view, with the same toolbar as Inbox", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail" ? { ...connector, status: "connected" } : connector,
      ),
    };
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(
      new Response(JSON.stringify({ messages: [] }), { status: 200, headers: { "Content-Type": "application/json" } }),
    ));
    vi.stubGlobal("fetch", fetchMock);
    renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }), <InboxRouteSurface />);

    const toolbarControls = () => Array.from(
      screen.getByRole("group", { name: "Inbox toolbar" }).querySelectorAll("button, select, input"),
    ).map(control => control.getAttribute("aria-label") ?? control.textContent?.trim())
      .filter(name => !name?.startsWith("Mailbox view"));
    const inboxControls = toolbarControls();
    await user.click(screen.getByRole("button", { name: "Mailbox view: Inbox" }));
    await user.click(screen.getByRole("button", { name: "Muted" }));

    expect(screen.getByRole("button", { name: "Mailbox view: Muted" })).toBeInTheDocument();
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => {
      const url = String(input);
      return url.startsWith("/api/email/messages?") && url.includes("muted=true") && url.includes("workflow=done");
    })).toBe(true));
    expect(toolbarControls()).toEqual(inboxControls);
  });

  it("opens Sent mail in a read-only detail view and returns to the mailbox", async () => {
    const user = userEvent.setup();
    const sent: PendingEmailDraft = {
      id: "sent-message",
      provider: "gmail",
      fromName: "Creator",
      fromEmail: "creator@example.com",
      senderEmail: "creator@example.com",
      toEmail: "recipient@example.com",
      ccEmails: ["copy@example.com"],
      bccEmails: ["private@example.com"],
      subject: "Sent subject",
      summary: "Sent subject",
      suggestedReply: "First line.\nSecond line.",
      actionItems: [],
      state: "delivery_unknown",
      sendMethod: "smtp",
      attachments: [
        {
          id: "attachment-1",
          filename: "notes.pdf",
          contentType: "application/pdf",
          size: 2048,
        },
      ],
      receivedAt: "2026-07-12T00:00:00.000Z",
      updatedAt: "2026-07-12T00:00:00.000Z",
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        if (String(input) === "/api/email/drafts?mailbox=sent") {
          return Promise.resolve(
            new Response(JSON.stringify({ drafts: [sent] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }),
    );

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(screen.getByRole("button", { name: "Mailbox view: Inbox" }));
    await user.click(screen.getByRole("button", { name: "Sent" }));
    expect(screen.getByRole("button", { name: "Mailbox view: Sent" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Mail compose and mailbox" })).not.toBeInTheDocument();
    expect(screen.getByText("Select a message")).toBeInTheDocument();
    const sentRow = { name: /recipient@example\.com.*Sent subject.*Send result pending confirmation/i };
    const toolbar = screen.getByRole("group", { name: "Inbox toolbar" });
    await screen.findByRole("button", sentRow);
    // Sent keeps the Inbox toolbar: same search field, and controls that do not apply stay in place, disabled.
    expect(within(toolbar).getByRole("searchbox", { name: "Search mail" })).toHaveAttribute("placeholder", "Search mail");
    expect(within(toolbar).getByRole("combobox", { name: "Sort" })).toBeDisabled();
    expect(within(toolbar).getByRole("button", { name: "Flagged" })).toBeDisabled();
    expect(within(toolbar).getByRole("button", { name: "Mark" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Advanced search" }));
    await user.selectOptions(screen.getByLabelText("Sent date"), "7");
    expect(screen.queryByRole("button", sentRow)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("group", { name: "Inbox toolbar" })).toBe(toolbar);
    expect(screen.getByRole("button", { name: "Mailbox view: Sent" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", sentRow));

    expect(
      screen.getByRole("heading", { name: "Sent message" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Sent message: Sent subject"),
    ).toHaveTextContent("Creator");
    expect(within(screen.getByLabelText("Sent message: Sent subject")).getByText("recipient@example.com")).toBeInTheDocument();
    expect(screen.getByText("copy@example.com")).toBeInTheDocument();
    expect(screen.getByText("private@example.com")).toBeInTheDocument();
    expect(within(screen.getByLabelText("Sent message: Sent subject")).getByText("Send result pending confirmation")).toBeInTheDocument();
    expect(document.querySelector(".om-sent-message-body")).toHaveTextContent(
      "First line. Second line.",
    );
    expect(screen.getByLabelText("Attachments")).toHaveTextContent(
      "notes.pdf (2 KB)",
    );
    expect(screen.queryByLabelText("Message")).not.toBeInTheDocument();
    const backToSent = screen.getByRole("button", { name: "Back to Sent" });
    expect(backToSent.closest(".om-inbox-inline-mailbox-header")).toBeInTheDocument();
    expect(
      within(screen.getByLabelText("Sent message: Sent subject")).queryByRole(
        "button",
        { name: "Back to Sent" },
      ),
    ).not.toBeInTheDocument();

    await user.click(backToSent);
    expect(screen.getByText("Select a message")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Back to Sent" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: /recipient@example\.com.*Sent subject.*Send result pending confirmation/i,
      }),
    ).toBeInTheDocument();
  });

  it("keeps standalone Compose open when saving the draft fails", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
          if (
            String(input) === "/api/email/drafts" &&
            init?.method === "POST"
          ) {
            return Promise.resolve(
              new Response(JSON.stringify({ error: "Could not save draft." }), {
                status: 500,
                headers: { "Content-Type": "application/json" },
              }),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify({}), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }),
    );

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(screen.getByRole("button", { name: "Compose" }));
    await user.type(screen.getByLabelText("Subject"), "Unsaved subject");
    await user.click(screen.getByRole("button", { name: "Save draft" }));

    expect(
      await screen.findByText(/Save failed; your edits are retained/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Mail compose and mailbox" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Subject")).toHaveValue("Unsaved subject");
    expect(screen.queryByText("Draft saved.")).not.toBeInTheDocument();
  });

  it("shows 'Connect a mail account' when no email connector is connected", () => {
    const manager = makeManagerValue();
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.getByText("No mail yet")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Connect a mail account" }),
    ).toBeInTheDocument();
  });

  it("shows 'Continue setup' when a connector is connected but forwarding is not verified and no confirmation arrived", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: false,
        verificationToken: "token",
      },
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.getByText("Finish email setup")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Continue setup" }),
    ).toBeInTheDocument();
  });

  it("shows 'Finish setup' when a connector is connected and Gmail forwarding confirmation was received but forwarding is not verified", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: false,
        verificationToken: "token",
      },
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      emailForwardingConfirmation: forwardingConfirmation,
    });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.getByText("Confirm forwarding in Gmail")).toBeInTheDocument();
    expect(
      screen.getByText(/Gmail accepted the forwarding address/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Turn forwarding on in Gmail settings/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Finish setup" }),
    ).toBeInTheDocument();
  });

  it("shows 'Finish setup' after email settings create a missing Gmail connector", () => {
    const workspace = workspaceWithEmailState(
      {
        ...initialWorkspace,
        onboardingComplete: true,
        connectors: [],
      },
      {
        route: {
          agentEmail: "route@example.com",
          routeKey: "route-key",
          forwardingVerified: false,
          verificationToken: "token",
        },
        connectors: [
          {
            provider: "gmail",
            fromEmail: "creator@gmail.com",
            smtpHost: "smtp.gmail.com",
            smtpPort: 465,
            smtpUsername: "creator@gmail.com",
            status: "configured",
            updatedAt: "2026-06-13T00:00:00.000Z",
          },
        ],
      },
      [],
    );
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      emailForwardingConfirmation: forwardingConfirmation,
    });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.getByText("Confirm forwarding in Gmail")).toBeInTheDocument();
    expect(
      screen.getByText(/Gmail accepted the forwarding address/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Finish setup" }),
    ).toBeInTheDocument();
  });

  it("shows a finish-verification banner when forwarded mail arrives before the test-token loop completes", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: false,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-forwarded",
          provider: "gmail",
          fromEmail: "newsletter@example.com",
          sender: "Newsletter <newsletter@example.com>",
          recipients: ["route@example.com"],
          subject: "Forwarded newsletter",
          preview: "A normal forwarded email",
          cardPreview: "A normal forwarded email",
          cardContentFlags: [],
          triage: makeTriage({
            summary: "Forwarded newsletter",
            suggestedAction: "Review",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: true,
        },
      ],
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      emailForwardingConfirmation: forwardingConfirmation,
    });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      screen.getByText(/Albarque has received setup mail/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/forwarding is not verified yet/),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Forwarded newsletter").length).toBeGreaterThan(
      0,
    );
  });

  it("renders the complete Inbox shell for Gmail OAuth while the first message load is pending", () => {
    const pendingResponse = new Promise<Response>(() => undefined);
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(pendingResponse));
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? {
              ...connector,
              status: "connected" as const,
              email: "linwen@gmail.com",
              emailAuthMethod: "oauth" as const,
            }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: false,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-oauth",
          provider: "gmail",
          fromEmail: "newsletter@example.com",
          sender: "Newsletter <newsletter@example.com>",
          recipients: ["linwen@gmail.com"],
          subject: "OAuth newsletter",
          preview: "A Gmail-API newsletter",
          cardPreview: "A Gmail-API newsletter",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            summary: "OAuth newsletter",
            suggestedAction: "Review",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: true,
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      screen.queryByText(/forwarding is not verified yet/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Albarque has received setup mail/),
    ).not.toBeInTheDocument();
    const workflowRail = processingQueues();
    for (const label of [
      "Needs action",
      "FYI",
      "Archived",
    ]) {
      expect(
        within(workflowRail).getByRole("button", {
          name: new RegExp(`^${label}`),
        }),
      ).toBeInTheDocument();
    }
    expect(
      screen.getByRole("searchbox", { name: "Search mail" }),
    ).toBeInTheDocument();
    expect(filterTrigger()).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "All categories" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("listbox", { name: "Inbox messages" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Loading Inbox...")).toBeInTheDocument();
    expect(screen.getByLabelText("Loading Inbox").querySelector(".om-inbox-loading-rows")).toBeNull();
    expect(screen.getByLabelText("Loading Inbox").querySelector(".om-work-skeleton")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Briefing" }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText("OAuth newsletter").length).toBeGreaterThan(0);
  });

  it("shows custom categories for Gmail OAuth while the message request remains pending", async () => {
    const pendingMessages = new Promise<Response>(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                labels: [
                  {
                    id: "label-brand",
                    slug: "brand-deals",
                    name: "Brand Deals",
                    kind: "custom",
                    description: "",
                    routingInstructions: "",
                    counterexamples: "",
                    applicationMode: "auto",
                    status: "active",
                    createdBy: "user",
                    isPinned: true,
                    isHidden: false,
                    showInUnfilteredInbox: true,
                    counts: labelCounts({
                      inbox: 5,
                      unread: 2,
                      actionableUnread: 2,
                      suggestions: 5,
                    }),
                  },
                ],
              }),
              { status: 200 },
            ),
          );
        }
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) return pendingMessages;
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace = gmailOAuthInboxWorkspace();

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect(
      await screen.findByRole("button", { name: "Brand Deals" }),
    ).toBeInTheDocument();
    expect(processingQueues()).toBeInTheDocument();
    expect(
      screen.getByRole("searchbox", { name: "Search mail" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Loading Inbox...")).toBeInTheDocument();
  });

  it("keeps Gmail OAuth categories and cached messages visible when the message request fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: "Request failed." }), {
              status: 500,
            }),
          );
        }
        if (url === "/api/email/messages/message-cached") {
          return Promise.resolve(new Response(JSON.stringify({ message: {
            ...inboxListMessage("message-cached", "Cached OAuth message", "suggestions"),
            bodyText: "Cached message body",
          } }), { status: 200 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace = gmailOAuthInboxWorkspace([
      inboxListMessage("message-cached", "Cached OAuth message", "suggestions"),
    ]);

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect(await screen.findByText("Request failed.")).toBeInTheDocument();
    expect(document.querySelector(".om-inbox-main-scroll .om-banner")).toBeNull();
    const workflowRail = processingQueues();
    for (const label of [
      "Needs action",
      "FYI",
      "Archived",
    ]) {
      expect(
        within(workflowRail).getByRole("button", {
          name: new RegExp(`^${label}`),
        }),
      ).toBeInTheDocument();
    }
    expect(
      screen.getByRole("searchbox", { name: "Search mail" }),
    ).toBeInTheDocument();
    expect(filterTrigger()).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "All categories" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("listbox", { name: "Inbox messages" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Cached OAuth message").length).toBeGreaterThan(
      0,
    );
  });

  it("shows loading copy instead of the empty state while the verified Inbox first load is pending", async () => {
    let resolveMessages: (response: Response) => void = () => undefined;
    const messagesResponse = new Promise<Response>((resolve) => {
      resolveMessages = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          return messagesResponse.then(response => response.clone());
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.getAllByText("Loading Inbox...").length).toBeGreaterThan(0);
    const loading = screen.getByLabelText("Loading Inbox");
    const search = screen.getByRole("searchbox", { name: "Search mail" });
    expect(search.compareDocumentPosition(loading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(loading.querySelector(".om-inbox-loading-rows")).toBeNull();
    expect(loading.querySelector(".om-work-skeleton")).toBeNull();
    expect(screen.queryByText("No mail yet")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Inbox" })).toBeInTheDocument();
    expect(screen.queryByText(/Focus total:/)).not.toBeInTheDocument();

    const messageRequests = () => vi.mocked(fetch).mock.calls.filter(([url]) =>
      String(url).startsWith("/api/email/messages?")
    );
    await waitFor(() => expect(messageRequests()).toHaveLength(1));
    const firstRequestSignal = messageRequests()[0][1]?.signal;
    expect(firstRequestSignal).toBeDefined();
    act(() => {
      window.dispatchEvent(new Event("email-follow-ups-changed"));
    });
    expect(firstRequestSignal?.aborted).toBe(false);
    expect(messageRequests()).toHaveLength(1);

    resolveMessages(
      new Response(
        JSON.stringify({
          messages: [],
          counts: {
            suggestions: 0,
            important: 0,
            waiting: 0,
            fyi: 0,
            done: 0,
            spam: 0,
            trash: 0,
          },
          unreadCounts: {
            suggestions: 0,
            important: 0,
            waiting: 0,
            fyi: 0,
            done: 0,
            spam: 0,
            trash: 0,
          },
        }),
        { status: 200 },
      ),
    );

    expect(await screen.findByText("No new mail")).toBeInTheDocument();
  });

  it("shows retry instead of setup on a verified Inbox load failure and recovers", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace, emailStatus: "Draft discarded." });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.queryByText("Draft discarded.")).not.toBeInTheDocument();
    const emptyState = await screen.findByText("Could not load messages");
    const search = screen.getByRole("searchbox", { name: "Search mail" });

    expect(search).toBeInTheDocument();
    expect(
      getQueueButton(/Needs action/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "All categories" }),
    ).toBeInTheDocument();
    expect(
      search.compareDocumentPosition(emptyState) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(emptyState.parentElement!).getByRole("button", { name: "Retry" })).toBeEnabled();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => new Response(JSON.stringify({ messages: [], labels: [], counts: {}, unreadCounts: {} }))));
    await user.click(within(emptyState.parentElement!).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No new mail")).toBeInTheDocument();
    expect(screen.queryByText("Could not load messages")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: /Connect a mail account|Continue setup|Finish setup/,
      }),
    ).not.toBeInTheDocument();
  });

  it("keeps healthy automatic account sync out of the Inbox toolbar", async()=>{
    vi.stubGlobal("fetch",vi.fn().mockImplementation((input:RequestInfo|URL)=>Promise.resolve(new Response(JSON.stringify(
      String(input)==="/api/email/accounts" ? {enabled:true,accounts:[{id:"personal",email:"personal@example.com",provider:"gmail",transport:"gmail_api",status:"connected",enabled:true,last_sync_at:new Date().toISOString(),last_error:null}]} :
      String(input).includes("health=true") ? {status:"retrying",lastSuccessfulSyncAt:"2026-10-20T00:00:00Z"} :
      {messages:[],labels:[],counts:{},unreadCounts:{},imported:0}
    ),{status:200}))));
    const workspace=verifiedInboxWorkspace();
    renderWithManagerValue(makeManagerValue({workspace,loadedWorkspace:workspace}),<InboxRouteSurface/>);
    await screen.findByRole("button", { name: "All accounts" });
    expect(screen.queryByRole("button", { name: /Mail sync status:/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button",{name:/Gmail sync status:/})).not.toBeInTheDocument();
  });

  it.each(["delayed", "retrying", "reauth_required"])("keeps Gmail %s in the appropriate Inbox surface", async (status) => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => Promise.resolve(
      new Response(JSON.stringify(String(input).includes("health=true")
        ? { status, lastSuccessfulSyncAt: "2026-09-13T01:46:01Z" }
        : { messages: [], labels: [], counts: {}, unreadCounts: {}, imported: 0 }), { status: 200 }),
    ));
    vi.stubGlobal("fetch", fetchMock);
    const workspace = verifiedInboxWorkspace();
    const { container } = renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }), <InboxRouteSurface />,
    );
    // The legacy Gmail sync status lives in the account picker so the toolbar layout stays fixed.
    fireEvent.click(await screen.findByRole("button", { name: "All accounts" }));
    const accountPicker = screen.getByRole("dialog", { name: "Filter email accounts" });
    const trigger = await within(accountPicker).findByRole("button", { name: status === "reauth_required"
      ? "Gmail sync status: Reconnect required"
      : status === "retrying" ? "Gmail sync status: Retrying automatically" : "Gmail sync status: Catching up" });
    expect(screen.getAllByRole("button", { name: /Gmail sync status:/ })).toEqual([trigger]);
    expect(screen.queryByRole("dialog", { name: "Gmail sync details" })).not.toBeInTheDocument();
    expect(container.querySelector(".om-inbox-main-scroll")?.textContent).not.toContain("Gmail is catching up");
    if (status === "reauth_required") {
      expect(screen.getByRole("button", { name: "Reconnect Gmail" })).toBeInTheDocument();
    } else {
      expect(screen.queryByRole("button", { name: "Reconnect Gmail" })).not.toBeInTheDocument();
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/email/gmail-sync", {
        method: "POST", headers: { "x-force-sync": "true" },
      }));
    }
  });

  it("keeps core mailbox actions directly accessible on compact Inbox", () => {
    stubCompactViewport();
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect(screen.getByRole("button", { name: "Compose" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mailbox view: Inbox" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Gmail sync status:/ })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "More Inbox actions" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Inbox actions")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Rescan last 30 days" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Briefing" }),
    ).not.toBeInTheDocument();
  });

  it("opens desktop Refine as a non-modal popover without locking Inbox scroll", async () => {
    stubWideViewport();
    const user = userEvent.setup();
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    const trigger = filterTrigger();
    await user.click(trigger);

    const refine = screen.getByRole("dialog", { name: "Advanced search" });
    expect(refine).not.toHaveAttribute("aria-modal");
    expect(document.body.style.overflow).toBe("");
    expect(screen.getByRole("combobox", { name: "Sort" })).toHaveValue("newest");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await user.selectOptions(screen.getByRole("combobox", { name: "Sort" }), "priority");
    await user.click(trigger);
    await user.selectOptions(within(refine).getByLabelText("Priority"), "medium");
    const selectedParams = new URLSearchParams(window.location.search);
    selectedParams.delete("refine");
    // Explicit close must work without waiting for browser history traversal.
    const historyBack = vi.spyOn(window.history, "back").mockImplementation(() => {});

    await user.click(trigger);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Advanced search" })).not.toBeInTheDocument();
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(new URLSearchParams(window.location.search).has("refine")).toBe(false);
    });
    expect(new URLSearchParams(window.location.search).toString()).toBe(selectedParams.toString());
    await waitFor(() => expect(trigger).toHaveFocus());
    historyBack.mockRestore();

    await user.click(trigger);
    const reopened = screen.getByRole("dialog", { name: "Advanced search" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("combobox", { name: "Sort" })).toHaveValue("priority");
    expect(within(reopened).getByLabelText("Priority")).toHaveValue("medium");

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Advanced search" }),
      ).not.toBeInTheDocument(),
    );
    expect(trigger).toHaveFocus();
  });

  it("opens compact Advanced search with URL-backed priority and preserves the quick filters", async () => {
    stubCompactViewport();
    navigationMocks.searchParams = new URLSearchParams(
      "priority=medium&flagged=true&unread=true",
    );
    const user = userEvent.setup();
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(filterTrigger());

    const refine = screen.getByRole("dialog", { name: "Advanced search" });
    const quickFilters = screen.getByLabelText("Quick Inbox filters");
    expect(
      within(quickFilters).getByRole("button", { name: "Flagged" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(quickFilters).getByRole("button", { name: "Unread" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(within(refine).getByLabelText("Priority")).toHaveValue("medium");
    await user.selectOptions(within(refine).getByLabelText("Priority"), "all");

    await waitFor(() => {
      expect(currentHref()).toBe("/inbox?flagged=true&unread=true&refine=filters");
    });
  });

  it("keeps Refine history and filter URLs under the client-side Inbox path", async () => {
    stubCompactViewport();
    navigationMocks.pathname = "/manager";
    window.history.replaceState(null, "", "/inbox");
    const user = userEvent.setup();
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    const trigger = filterTrigger();
    const quickFilters = screen.getByLabelText("Quick Inbox filters");
    await user.click(
      within(quickFilters).getByRole("button", { name: "Flagged" }),
    );
    expect(currentHref()).toBe("/inbox?flagged=true");
    await user.click(
      within(quickFilters).getByRole("button", { name: "Unread" }),
    );
    expect(currentHref()).toBe("/inbox?flagged=true&unread=true");

    await user.click(trigger);
    expect(currentHref()).toBe(
      "/inbox?flagged=true&unread=true&refine=filters",
    );
  });

  it("consumes browser Back in Refine, then still navigates away from and back to Inbox", async () => {
    stubCompactViewport();
    navigationMocks.pathname = "/manager";
    window.history.replaceState(null, "", "/manager");
    act(() => navigateClient("/inbox"));
    const user = userEvent.setup();
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(filterTrigger());
    expect(currentHref()).toBe("/inbox?refine=filters");

    act(() => window.history.back());
    await waitFor(() => {
      expect(currentHref()).toBe("/inbox");
      expect(
        screen.queryByRole("dialog", { name: "Advanced search" }),
      ).not.toBeInTheDocument();
    });

    act(() => navigateClient("/manager"));
    await waitFor(() => expect(currentHref()).toBe("/manager"));
    act(() => window.history.back());
    await waitFor(() => {
      expect(currentHref()).toBe("/inbox");
      expect(
        filterTrigger(),
      ).toBeInTheDocument();
    });
  });

  it("closes Refine into Inbox with filters preserved, scroll released, and focus restored", async () => {
    stubCompactViewport();
    const user = userEvent.setup();
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    const trigger = filterTrigger();
    await user.click(
      within(screen.getByLabelText("Quick Inbox filters")).getByRole("button", {
        name: "Flagged",
      }),
    );
    await user.click(trigger);
    expect(document.body.style.overflow).toBe("hidden");

    const refine = screen.getByRole("dialog", { name: "Advanced search" });
    await user.click(
      within(refine).getByRole("button", { name: "Back to Inbox" }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Advanced search" }),
      ).not.toBeInTheDocument();
      expect(currentHref()).toBe("/inbox?flagged=true");
    });
    expect(document.body.style.overflow).toBe("");
    expect(trigger).toHaveFocus();
  });

  it("does not retain an open Refine sheet after leaving and reopening Inbox", async () => {
    stubCompactViewport();
    const user = userEvent.setup();
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(filterTrigger());
    expect(
      screen.getByRole("dialog", { name: "Advanced search" }),
    ).toBeInTheDocument();

    act(() => navigateClient("/manager"));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Advanced search" }),
      ).not.toBeInTheDocument();
      expect(currentHref()).toBe("/manager");
    });
    expect(document.body.style.overflow).toBe("");

    act(() => navigateClient("/inbox"));
    expect(
      screen.queryByRole("dialog", { name: "Advanced search" }),
    ).not.toBeInTheDocument();
    expect(filterTrigger()).toBeInTheDocument();
  });

  it("opens management from the compact category picker and restores focus", async () => {
    stubCompactViewport();
    const user = userEvent.setup();
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    const categories = screen.getByRole("button", { name: "All categories" });
    await user.click(categories);
    const manage = screen.getByRole("button", { name: "Categories & Rules" });
    await user.click(manage);
    expect(currentHref()).toBe("/inbox?manage=categories");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(currentHref()).toBe("/inbox"));
    await waitFor(() => expect(categories).toHaveFocus());
  });

  it("keeps Inbox mail visible when fetched messages exist but forwarding verification state is stale", async () => {
    const refreshEmailSetupState = vi.fn();
    const counts = {
      suggestions: 164,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const message: InboxMessageListItem = {
      id: "message-stale-route",
      provider: "gmail",
      fromEmail: "brand@example.com",
      sender: "Brand <brand@example.com>",
      recipients: ["route@example.com"],
      subject: "Stale route proposal",
      preview: "Can we book a campaign?",
      cardPreview: "Can we book a campaign?",
      cardContentFlags: [],
      triage: makeTriage({
        queue: "needs_reply",
        priority: "medium",
        summary: "Stale route proposal",
        suggestedAction: "Draft or send a reply.",
      }),
      verificationMatched: false,
      attachments: [],
      receivedAt: "2026-06-14T00:00:00.000Z",
      isUnread: true,
      workflowState: "suggestions",
      recommendedAction: "reply",
      urgencyReasons: [],
      managerSentence: "Reply suggested",
      replyState: "none",
      workState: "none",
      linkedRecordCount: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [message],
                counts,
                unreadCounts: { ...counts, suggestions: 1 },
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: false,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      refreshEmailSetupState,
    });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      (await screen.findAllByText("Stale route proposal")).length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Inbox" })).toBeInTheDocument();
    expect(screen.queryByText(/Focus total:/)).not.toBeInTheDocument();
    expect(
      screen.getByRole("searchbox", { name: "Search mail" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("listbox", { name: "Inbox messages" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Albarque has received setup mail/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: /Connect a mail account|Continue setup|Finish setup/,
      }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(refreshEmailSetupState).toHaveBeenCalledTimes(1),
    );
  });

  it("shows raw forwarded messages with action-first triage when forwarding is verified", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-1",
          provider: "gmail",
          fromEmail: "brand@example.com",
          sender: "Brand <brand@example.com>",
          recipients: ["route@example.com"],
          subject: "Collab proposal",
          preview: "Can we book a campaign?",
          cardPreview: "Can we book a campaign?",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "medium",
            summary: "Collab proposal",
            suggestedAction: "Draft or send a reply.",
            labels: [
              {
                id: "label-opportunity",
                slug: "opportunity",
                name: "Opportunity",
                kind: "system_topic",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "auto",
                status: "active",
                createdBy: "system",
                isPinned: false,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
            ],
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: true,
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.getAllByText("Collab proposal").length).toBeGreaterThan(0);
    expect(screen.queryByText("Opportunity")).not.toBeInTheDocument();
    expect(
      document.querySelector('.om-card-more-menu [aria-label="Analyze for proposals"]'),
    ).not.toBeInTheDocument();
    expect(processingQueues()).toBeInTheDocument();
    const card = screen
      .getByLabelText("Triage summary for Collab proposal")
      .closest("article");
    expect(card).toBeTruthy();
    expect(
      screen.getByLabelText("Triage summary for Collab proposal"),
    ).toHaveTextContent("Needs action");
    expect(screen.queryByText("Adjust triage")).not.toBeInTheDocument();
    expect(screen.queryByText("Manage this")).not.toBeInTheDocument();
    expect(screen.queryByText("Mark Updates")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Archive in Albarque"),
    ).not.toBeInTheDocument();
    expect(actionLabelsForSubject("Collab proposal")).toEqual([
      "Mark", "More",
    ]);
    await expectDirectReplyComposer(user, "Collab proposal");
    expect(
      within(actionsForSubject("Collab proposal")).queryByRole("button", {
        name: "Open message",
      }),
    ).not.toBeInTheDocument();
    expect(actionLabelsForSubject("Collab proposal")).not.toContain("Review");
    expect(moveLabelsForSubject("Collab proposal")).toEqual([
      "FYI",
      "Archived",
    ]);
    expect(moreLabelsForSubject("Collab proposal")).toEqual([
      "Mute",
      "Start project from email",
      "Make a rule from this email",
      "Don't mark mail like this as Needs action",
      "Triage details",
      "Mark as spam",
      "Delete",
    ]);
    expect(screen.queryByText("Disposition")).not.toBeInTheDocument();
    expect(
      within(card as HTMLElement).queryByLabelText("Queue"),
    ).not.toBeInTheDocument();
    expect(
      within(card as HTMLElement).queryByLabelText("Priority"),
    ).not.toBeInTheDocument();
    expect(
      within(card as HTMLElement).queryByLabelText(
        "Drafting instructions for Collab proposal",
      ),
    ).not.toBeInTheDocument();
  });

  it("renders verified Inbox mail as a selectable list with a persistent reading pane", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        if (url.startsWith("/api/email/messages/message-2")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                message: {
                  id: "message-2",
                  sender: "Second <second@example.com>",
                  recipients: ["route@example.com"],
                  subject: "Second proposal",
                  bodyText: "Full second proposal body.",
                  thread: [
                    {
                      id: "message-2",
                      kind: "inbound",
                      fromLabel: "Second <second@example.com>",
                      fromEmail: "second@example.com",
                      toEmails: ["route@example.com"],
                      subject: "Second proposal",
                      bodyText: "Full second proposal body.",
                      occurredAt: "2026-06-14T00:02:00.000Z",
                    },
                  ],
                  attachments: [],
                  receivedAt: "2026-06-14T00:02:00.000Z",
                },
              }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ error: "offline" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }),
    );
    const baseMessage = {
      provider: "gmail" as const,
      recipients: ["route@example.com"],
      cardContentFlags: [],
      verificationMatched: false,
      attachments: [],
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          ...baseMessage,
          id: "message-1",
          fromEmail: "first@example.com",
          sender: "First <first@example.com>",
          subject: "First proposal",
          preview: "First preview",
          cardPreview: "First preview",
          triage: makeTriage({ queue: "to_do", summary: "First proposal" }),
          receivedAt: "2026-06-14T00:01:00.000Z",
        },
        {
          ...baseMessage,
          id: "message-2",
          isFlagged: true,
          isPinned: true,
          fromEmail: "second@example.com",
          sender: "Second <second@example.com>",
          subject: "Second proposal",
          preview: "Second preview",
          cardPreview: "Second preview",
          triage: makeTriage({ queue: "to_do", summary: "Second proposal" }),
          receivedAt: "2026-06-14T00:02:00.000Z",
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      screen.getByRole("listbox", { name: "Inbox messages" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Actions for Second proposal"),
    ).toBeInTheDocument();
    expect(screen.getByText("Pinned")).toBeInTheDocument();
    expect(screen.getByText("Other messages")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Unflag Second proposal" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "Unpin Second proposal" }),
    ).toHaveAttribute("aria-pressed", "true");

    await user.click(
      screen.getByRole("option", { name: /first@example.com/i }),
    );

    expect(
      screen.getByLabelText("Actions for First proposal"),
    ).toBeInTheDocument();
    expect(currentHref()).toBe("/inbox?message=message-1");
  });

  it("keeps compact Inbox list-only until a row opens and restores focus on system Back", async () => {
    stubCompactViewport();
    const user = userEvent.setup();
    const message = inboxListMessage(
      "compact-message",
      "Compact proposal",
      "suggestions",
    );
    const workspace = verifiedInboxWorkspace([message]);
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    const row = screen.getByRole("option", { name: /sender@example.com/i });
    const rowButton = row.querySelector(
      ".om-inbox-list-row-button",
    ) as HTMLButtonElement;
    const readingPane = document.querySelector(".om-inbox-reading-pane");
    expect(readingPane).toHaveAttribute("data-mobile-open", "false");
    expect(
      within(readingPane as HTMLElement).queryByRole("button", {
        name: "Back to Inbox",
      }),
    ).not.toBeInTheDocument();

    await user.click(rowButton);

    expect(readingPane).toHaveAttribute("data-mobile-open", "true");
    expect(currentHref()).toBe("/inbox?message=compact-message");
    // Only the phone header's Back (which pops this same history entry) is shown.
    expect(
      within(readingPane as HTMLElement).getAllByRole("button", {
        name: "Back to Inbox",
      }),
    ).toHaveLength(1);
    act(() => window.history.back());

    await waitFor(() =>
      expect(readingPane).toHaveAttribute("data-mobile-open", "false"),
    );
    expect(currentHref()).toBe("/inbox");
    await waitFor(() =>
      expect(
        screen
          .getByRole("option", { name: /sender@example.com/i })
          .querySelector(".om-inbox-list-row-button"),
      ).toHaveFocus(),
    );
  });

  it("opens compact email action menus in portalled sheets", async () => {
    stubCompactViewport();
    const user = userEvent.setup();
    const message = inboxListMessage(
      "compact-actions",
      "Compact actions",
      "suggestions",
    );
    const workspace = verifiedInboxWorkspace([message]);
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    const row = screen.getByRole("option", { name: /sender@example.com/i });
    await user.click(
      row.querySelector(".om-inbox-list-row-button") as HTMLButtonElement,
    );

    const readingPane = document.querySelector(
      ".om-inbox-reading-pane",
    ) as HTMLElement;
    const actions = within(readingPane).getByLabelText(
      "Actions for Compact actions",
    );
    for (const label of ["Flag", "Pin"]) {
      expect(within(actions).queryByRole("button", { name: label })).not.toBeInTheDocument();
    }
    expect(within(actions).queryByRole("button", { name: "Adjust status" })).not.toBeInTheDocument();
    for (const label of ["More", "Reply"]) {
      const action = within(label === "More" ? actions : responseActions()).getByRole("button", {
        name: label,
      });
      expect(action.querySelector("svg")).not.toBeNull();
      expect(action).toHaveAccessibleName(label);
    }

    const reply = within(responseActions()).getByRole("button", { name: "Reply" });
    await user.click(reply);
    const composer = screen.getByRole("group", { name: "Reply composer" });
    expect(readingPane).toContainElement(composer);
    expect(within(composer).getByRole("button", { name: "Draft with Mina" })).toBeEnabled();
    expect(screen.queryByRole("dialog", { name: "Reply actions" })).not.toBeInTheDocument();
    await user.click(within(composer).getByRole("button", { name: "Cancel" }));

    expect(within(readingPane).queryByRole("button", { name: "Adjust status" })).not.toBeInTheDocument();
    expect(within(responseActions()).queryByRole("button", { name: "Forward" })).not.toBeInTheDocument();

    const trigger = within(actions).getByRole("button", { name: "More" });
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    await user.click(trigger);
    const sheet = screen.getByRole("dialog", { name: "More actions" });
    expect(document.body.contains(sheet)).toBe(true);
    expect(sheet.closest(".om-email-card-actions")).toBeNull();
    const statusGroup = within(sheet).getByRole("group", { name: "Adjust status" });
    expect(within(statusGroup).getByRole("menuitem", { name: "FYI" })).toBeEnabled();
    expect(within(sheet).getByRole("menuitem", { name: /^Forward$/ })).toBeEnabled();
    expect(within(sheet).getByRole("menuitem", { name: "Flag" })).toBeEnabled();
    expect(within(sheet).getByRole("menuitem", { name: "Pin" })).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  it("opens compact Inbox email actions after a sustained touch without replacing Flag or Pin", async () => {
    stubCompactViewport();
    vi.useFakeTimers();
    try {
      const message = inboxListMessage(
        "long-press-message",
        "Long-press proposal",
        "suggestions",
      );
      const workspace = verifiedInboxWorkspace([message]);
      renderWithManagerValue(
        makeManagerValue({ workspace, loadedWorkspace: workspace }),
        <InboxRouteSurface />,
      );

      const row = screen.getByRole("option", { name: /sender@example.com/i });
      const rowButton = row.querySelector(
        ".om-inbox-list-row-button",
      ) as HTMLButtonElement;
      const readingPane = document.querySelector(
        ".om-inbox-reading-pane",
      ) as HTMLElement;

      fireEvent.pointerDown(rowButton, {
        pointerType: "touch",
        clientX: 24,
        clientY: 24,
      });
      act(() => {
        vi.advanceTimersByTime(500);
      });

      const sheet = screen.getByRole("dialog", {
        name: "Email actions for Long-press proposal",
      });
      expect(within(sheet).getByRole("menuitem", { name: "Reply" })).toBeInTheDocument();
      expect(within(sheet).queryByRole("menuitem", { name: "Analyze" })).not.toBeInTheDocument();
      expect(within(sheet).getByRole("menuitem", { name: "Forward" })).toBeInTheDocument();
      expect(within(sheet).getByRole("menuitem", { name: "Move" })).toBeInTheDocument();
      expect(within(sheet).getByRole("menuitem", { name: "More" })).toBeInTheDocument();
      expect(within(sheet).queryByRole("menuitem", { name: "Flag" })).not.toBeInTheDocument();
      expect(within(sheet).queryByRole("menuitem", { name: "Pin" })).not.toBeInTheDocument();
      expect(readingPane).toHaveAttribute("data-mobile-open", "false");

      fireEvent.pointerUp(rowButton, { pointerType: "touch" });
      fireEvent.click(rowButton);
      expect(readingPane).toHaveAttribute("data-mobile-open", "false");

      // Only the sender and the owner's own route address are on this email, so no Reply all.
      expect(within(sheet).queryByRole("menuitem", { name: "Reply all" })).not.toBeInTheDocument();
      fireEvent.click(within(sheet).getByRole("menuitem", { name: "Reply" }));
      expect(readingPane).toHaveAttribute("data-mobile-open", "true");
      expect(
        screen.getByRole("group", { name: "Reply composer" }),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers Reply all in the compact action sheet when others are on the email", async () => {
    stubCompactViewport();
    vi.useFakeTimers();
    try {
      const message = {
        ...inboxListMessage("long-press-group", "Group plan", "suggestions"),
        recipients: ["route@example.com", "Colleague <colleague@example.com>"],
      };
      const workspace = verifiedInboxWorkspace([message]);
      renderWithManagerValue(
        makeManagerValue({ workspace, loadedWorkspace: workspace }),
        <InboxRouteSurface />,
      );
      const rowButton = screen
        .getByRole("option", { name: /sender@example.com/i })
        .querySelector(".om-inbox-list-row-button") as HTMLButtonElement;
      fireEvent.pointerDown(rowButton, { pointerType: "touch", clientX: 24, clientY: 24 });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      fireEvent.pointerUp(rowButton, { pointerType: "touch" });
      const sheet = screen.getByRole("dialog", { name: "Email actions for Group plan" });
      expect(within(sheet).getAllByRole("menuitem").map((item) => item.textContent?.trim()).slice(0, 3)).toEqual([
        "Reply", "Reply all", "Forward",
      ]);
      fireEvent.click(within(sheet).getByRole("menuitem", { name: "Reply all" }));
      const composer = screen.getByRole("group", { name: "Reply composer" });
      expect(within(composer).getByRole("radio", { name: "Reply all" })).toBeChecked();
      expect(within(composer).getByTitle("Colleague <colleague@example.com>")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a short touch and direct Inbox markers out of the long-press menu", async () => {
    stubCompactViewport();
    vi.useFakeTimers();
    try {
      const message = inboxListMessage(
        "cancelled-long-press-message",
        "Cancelled long press",
        "suggestions",
      );
      const workspace = verifiedInboxWorkspace([message]);
      renderWithManagerValue(
        makeManagerValue({ workspace, loadedWorkspace: workspace }),
        <InboxRouteSurface />,
      );

      const row = screen.getByRole("option", { name: /sender@example.com/i });
      const rowButton = row.querySelector(
        ".om-inbox-list-row-button",
      ) as HTMLButtonElement;
      const flagButton = within(row).getByRole("button", {
        name: "Flag Cancelled long press",
      });

      fireEvent.pointerDown(rowButton, {
        pointerType: "touch",
        clientX: 12,
        clientY: 12,
      });
      act(() => {
        vi.advanceTimersByTime(499);
      });
      fireEvent.pointerUp(rowButton, { pointerType: "touch" });
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.queryByRole("dialog", { name: /Email actions for/ })).not.toBeInTheDocument();

      fireEvent.pointerDown(flagButton, {
        pointerType: "touch",
        clientX: 12,
        clientY: 12,
      });
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.queryByRole("dialog", { name: /Email actions for/ })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])("shows waiting email instead of an empty tracking list (compact: %s)", async compact => {
    if (compact) stubCompactViewport();
    navigationMocks.searchParams = new URLSearchParams("workflow=waiting");
    window.history.replaceState(null, "", "/inbox?workflow=waiting");
    const message = inboxListMessage("waiting-email", "Waiting for a response", "waiting");
    const workspace = verifiedInboxWorkspace([message]);
    renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }), <InboxRouteSurface />);
    const row = await screen.findByRole("option", { name: /sender@example.com/i });
    expect(row.closest("[hidden]")).toBeNull();
    const sections = processingQueues();
    expect(within(sections).getByRole("button", { name: /^FYI/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("navigation", { name: "Mail views" })).not.toBeInTheDocument();
  });
  it.each([false,true])("opens legacy Following as ordinary conversation mail without plan maintenance (compact: %s)",async compact=>{
    if(compact)stubCompactViewport();
    navigationMocks.searchParams=new URLSearchParams("mailView=following&workflow=waiting");
    window.history.replaceState(null,"","/inbox?mailView=following&workflow=waiting");
    const message=inboxListMessage("following-reply","Live Following reply","fyi");
    vi.stubGlobal("fetch",vi.fn().mockImplementation((input:RequestInfo|URL)=>Promise.resolve(new Response(JSON.stringify(
      String(input).startsWith("/api/email/messages/following-reply")?{message}:
      String(input).startsWith("/api/email/follow-ups")?{enabled:true,items:[{message_id:"following-source",subject:"Tracked request",sender:"me@example.com",account_email:"me@example.com",state:"reply_received",received_message_id:"following-reply",due_at:"2026-12-01T00:00:00Z",revision:2,note:"Waiting for reply"}],counts:{active:1,due:0,waiting:0,reply_received:1,history:0},nextOffset:null}:
      {messages:[message],labels:[],counts:emptyInboxCounts(),unreadCounts:emptyInboxCounts()}
    ),{status:200}))));
    const workspace=verifiedInboxWorkspace(),value=makeManagerValue({workspace,loadedWorkspace:workspace});
    renderWithManagerValue(value,<InboxRouteSurface/>);
    const row=await screen.findByRole("option",{name:/sender@example.com/i});
    fireEvent.click(row.querySelector(".om-inbox-list-row-button")!);
    expect(screen.queryByRole("region", {name:"Follow-up list"})).not.toBeInTheDocument();
    const actions=await screen.findByLabelText("Actions for Live Following reply");
    expect(actions.closest("[hidden]")).toBeNull();
    expect(new URL(window.location.href).searchParams.get("message")).toBe("following-reply");
    if(compact){
      expect(document.querySelector(".om-inbox-reading-pane")).toHaveAttribute("data-mobile-open","true");
      expect(window.history.state?.albarqueOverlay).toBe("inbox-message");
      act(()=>window.history.back());
      await waitFor(()=>expect(new URL(window.location.href).searchParams.has("message")).toBe(false));
      await waitFor(()=>expect(document.querySelector(".om-inbox-reading-pane")).toHaveAttribute("data-mobile-open","false"));
    }
  });

  it("closes the compact reader from its visible Back button by popping the reader history entry", async () => {
    stubCompactViewport();
    navigationMocks.searchParams = new URLSearchParams("workflow=waiting");
    window.history.replaceState(null, "", "/inbox?workflow=waiting");
    const message = inboxListMessage("back-button-email", "Back button email", "waiting");
    const workspace = verifiedInboxWorkspace([message]);
    renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }), <InboxRouteSurface />);
    const row = await screen.findByRole("option", { name: /sender@example.com/i });
    fireEvent.click(row.querySelector(".om-inbox-list-row-button")!);
    await waitFor(() => expect(document.querySelector(".om-inbox-reading-pane")).toHaveAttribute("data-mobile-open", "true"));
    expect(window.history.state?.albarqueOverlay).toBe("inbox-message");
    const historyLength = window.history.length;

    const back = within(document.querySelector<HTMLElement>(".om-inbox-mobile-message-header")!)
      .getByRole("button", { name: "Back to Inbox" });
    fireEvent.click(back);

    await waitFor(() => expect(new URL(window.location.href).searchParams.has("message")).toBe(false));
    await waitFor(() => expect(document.querySelector(".om-inbox-reading-pane")).toHaveAttribute("data-mobile-open", "false"));
    expect(window.history.state?.albarqueOverlay).toBeUndefined();
    expect(window.history.length).toBe(historyLength);
    await waitFor(() => expect(row.querySelector(".om-inbox-list-row-button")).toHaveFocus());
  });

  it("opens a deep-linked compact message outside the loaded list page in the detail sheet", async () => {
    stubCompactViewport();
    navigationMocks.searchParams = new URLSearchParams(
      "message=deep-linked-message",
    );
    window.history.replaceState(null, "", "/inbox?message=deep-linked-message");
    const message = inboxListMessage(
      "deep-linked-message",
      "Deep-linked proposal",
      "suggestions",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/messages/deep-linked-message")) {
          return Promise.resolve(
            new Response(JSON.stringify({ message }), { status: 200 }),
          );
        }
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [],
              counts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
              unreadCounts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }),
    );
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await screen.findByLabelText("Actions for Deep-linked proposal");
    expect(document.querySelector(".om-inbox-reading-pane")).toHaveAttribute(
      "data-mobile-open",
      "true",
    );
    expect(
      screen.getByLabelText("Actions for Deep-linked proposal"),
    ).toBeInTheDocument();
    // The only Back control is the phone header's, which pops the same history
    // entry as the system Back gesture (no separate in-card Back that stacks history).
    const backButtons = within(
      document.querySelector(".om-inbox-reading-pane") as HTMLElement,
    ).getAllByRole("button", { name: "Back to Inbox" });
    expect(backButtons).toHaveLength(1);
    expect(backButtons[0].closest(".om-inbox-mobile-message-header")).not.toBeNull();

    act(() => window.history.back());
    await waitFor(() => {
      expect(currentHref()).toBe("/inbox");
      expect(
        document.querySelector(".om-inbox-reading-pane[data-mobile-open=\"true\"]"),
      ).not.toBeInTheDocument();
    });
  });

  it("uses Ctrl/Cmd-click and Shift-click to build Inbox bulk selections without opening those rows", async () => {
    const user = userEvent.setup();
    const messages = ["First", "Second", "Third"].map((subject, index) => ({
      ...inboxListMessage(`multi-${index + 1}`, subject, "suggestions"),
      fromEmail: `${subject.toLowerCase()}@example.com`,
      sender: `${subject} <${subject.toLowerCase()}@example.com>`,
      isUnread: index > 0,
    }));
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (
        url.startsWith("/api/email/messages?") ||
        url.includes("/api/email/messages/multi-")
      ) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: "offline" }), { status: 500 }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: messages,
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const first = await screen.findByRole("option", {
      name: /first@example.com/i,
    });
    const second = screen.getByRole("option", { name: /second@example.com/i });
    const third = screen.getByRole("option", { name: /third@example.com/i });
    const toolbar = screen.getByRole("toolbar", { name: "Bulk email actions" });

    await user.click(first);
    await user.keyboard("[ControlLeft>]");
    await user.click(second);
    await user.keyboard("[/ControlLeft]");

    expect(first).toHaveAttribute("aria-selected", "true");
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(within(toolbar).getByText("2 selected")).toBeInTheDocument();
    expect(within(messageToolbar()).queryByRole("button", { name: "Reply" })).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain(
      "/api/email/messages/multi-2/open",
    );

    await user.click(within(messageToolbar()).getByRole("button", { name: "Clear" }));
    await user.click(first);
    await user.keyboard("[MetaLeft>]");
    await user.click(second);
    await user.keyboard("[/MetaLeft]");
    expect(within(toolbar).getByText("2 selected")).toBeInTheDocument();

    await user.click(within(messageToolbar()).getByRole("button", { name: "Clear" }));
    await user.click(first);
    await user.keyboard("[ShiftLeft>]");
    await user.click(third);
    await user.keyboard("[/ShiftLeft]");
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(third).toHaveAttribute("aria-selected", "true");
    expect(within(toolbar).getByText("3 selected")).toBeInTheDocument();
    expect(within(messageToolbar()).queryByRole("button", { name: "Reply" })).not.toBeInTheDocument();
    fireEvent.contextMenu(second, { clientX: 80, clientY: 150 });
    const contextMenu = screen.getByRole("dialog", { name: "Email actions for Second" });
    expect(within(contextMenu).getByRole("button", { name: "Mark as spam" })).toBeEnabled();
    expect(within(contextMenu).getByRole("button", { name: "Delete" })).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(within(contextMenu).queryByRole("menuitem", { name: "Start project from email" })).not.toBeInTheDocument();
    expect(contextMenu).not.toBeInTheDocument();
    await user.click(first);
    fireEvent.contextMenu(second, { clientX: 80, clientY: 150 });
    const singleMenu = screen.getByRole("dialog", { name: "Email actions for Second" });
    expect(within(singleMenu).queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    expect(within(singleMenu).getAllByRole("menuitem").map(item => item.textContent?.trim()).slice(0, 4)).toEqual([
      "Reply", "Forward", "Adjust status", "Snooze…",
    ]);
    expect(within(singleMenu).queryByRole("menuitem", { name: /analy[sz]e/i })).not.toBeInTheDocument();
    await user.click(within(singleMenu).getByRole("menuitem", { name: "Start project from email" }));
    expect(singleMenu).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/projects");
    expect(new URLSearchParams(window.location.search).get("email")).toBe("multi-2");
    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain(
      "/api/email/messages/multi-3/open",
    );
  });

  it("renders quoted plaintext history as separate sender turns in the reading pane", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (url.startsWith("/api/email/messages/message-thread")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                message: {
                  id: "message-thread",
                  sender: "Clara Prescott <prescott@hollin.jp>",
                  recipients: ["route@example.com"],
                  subject: "Presentation schedule",
                  bodyText:
                    "Hi Wen,\nI cancelled for next week.\n\nhttps://tickets.example.jp/entry/u001.longtrackingvaluewithmorethan80charactersabcdefghijklmnopqrstuvwxyz1234567890\n\nOn Jul 2, 2026, at 11:50 AM, LIN, Wen <linwen@ruri.hollin.jp> wrote:\n\nDear Professor Prescott\n\nSorry for contacting you late.",
                  thread: [
                    {
                      id: "message-thread",
                      kind: "inbound",
                      fromLabel: "Clara Prescott",
                      fromEmail: "prescott@hollin.jp",
                      toEmails: ["route@example.com"],
                      subject: "Presentation schedule",
                      bodyText:
                        "Hi Wen,\nI cancelled for next week.\n\nhttps://tickets.example.jp/entry/u001.longtrackingvaluewithmorethan80charactersabcdefghijklmnopqrstuvwxyz1234567890\n\nOn Jul 2, 2026, at 11:50 AM, LIN, Wen <linwen@ruri.hollin.jp> wrote:\n\nDear Professor Prescott\n\nSorry for contacting you late.",
                      occurredAt: "2026-07-02T03:46:00.000Z",
                    },
                  ],
                  attachments: [],
                  receivedAt: "2026-07-02T03:46:00.000Z",
                },
              }),
              { status: 200 },
            ),
          );
        }
        if (url.startsWith("/api/email/messages?")) return Promise.resolve(Response.json({
          messages: [inboxListMessage("message-thread", "Presentation schedule", "suggestions")]
        }));
        return Promise.resolve(Response.json({counts: emptyInboxCounts(), unreadCounts: emptyInboxCounts()}));
      }),
    );
    const message = {
      id: "message-thread",
      provider: "gmail" as const,
      fromEmail: "prescott@hollin.jp",
      sender: "Clara Prescott <prescott@hollin.jp>",
      recipients: ["route@example.com"],
      subject: "Presentation schedule",
      preview: "Hi Wen, I cancelled for next week.",
      cardPreview: "Hi Wen, I cancelled for next week.",
      cardContentFlags: [],
      triage: makeTriage({
        queue: "needs_reply",
        priority: "high",
        summary: "Presentation schedule",
      }),
      verificationMatched: false,
      attachments: [],
      receivedAt: "2026-07-02T03:46:00.000Z",
      isUnread: false,
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [message],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(await screen.findByText("LIN, Wen")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /LIN, Wen/ }));
    expect(screen.getByText(/linwen@ruri.hollin.jp/)).toBeInTheDocument();
    expect(screen.getByText(/Dear Professor Prescott/)).toBeInTheDocument();
    // Quoted history is flattened into the earlier timeline as its own turn, without a separate notice.
    const quotedTurn = document.querySelector<HTMLElement>('.email-conversation-earlier [data-source="quoted"]');
    expect(quotedTurn).toHaveTextContent("Dear Professor Prescott");
    expect(document.querySelector(".email-conversation-history")).toBeNull();
    expect(screen.queryByText("Quoted in another email; a separate saved message is unavailable.")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", {
        name: "https://tickets.example.jp/entry/u001.longtrackingvaluewithmorethan80charactersabcdefghijklmnopqrstuvwxyz1234567890",
      }),
    ).toHaveAttribute(
      "href",
      "https://tickets.example.jp/entry/u001.longtrackingvaluewithmorethan80charactersabcdefghijklmnopqrstuvwxyz1234567890",
    );
  });

  it("hides controlled More menu items until the menu is opened and closes them on Escape, outside click, and action click", async () => {
    const user = userEvent.setup();
    const message = {
      id: "message-menu",
      provider: "gmail" as const,
      fromEmail: "brand@example.com",
      sender: "Brand <brand@example.com>",
      recipients: ["route@example.com"],
      subject: "Collab proposal",
      preview: "Can we book a campaign?",
      cardPreview: "Can we book a campaign?",
      cardContentFlags: [],
      triage: makeTriage({
        queue: "needs_reply",
        priority: "medium",
        summary: "Collab proposal",
        suggestedAction: "Draft or send a reply.",
      }),
      verificationMatched: false,
      attachments: [],
      receivedAt: "2026-06-14T00:00:00.000Z",
      isUnread: true,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [message],
                counts: {
                  suggestions: 1,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
                unreadCounts: {
                  suggestions: 1,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [message],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const actions = await screen.findByLabelText("Actions for Collab proposal");
    const moreMenu = actions.querySelector(".om-card-more-menu") as HTMLElement;
    expect(moreMenu).toBeTruthy();
    const menuList = moreMenu.querySelector(".om-card-menu-list");
    expect(menuList).toHaveAttribute("hidden");
    expect(
      screen.queryByRole("menuitem", { name: "Delete" }),
    ).not.toBeInTheDocument();

    await user.click(within(moreMenu).getByRole("button", { name: "More" }));
    expect(menuList).not.toHaveAttribute("hidden");
    expect(within(moreMenu).queryByRole("menuitem", { name: "Route similar emails…" })).not.toBeInTheDocument();
    expect(
      within(moreMenu).getByRole("menuitem", { name: "Triage details" }),
    ).toBeInTheDocument();
    expect(
      within(moreMenu).getByRole("menuitem", { name: "Mark as spam" }),
    ).toBeInTheDocument();
    expect(
      within(moreMenu).getByRole("menuitem", { name: "Delete" }),
    ).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(menuList).toHaveAttribute("hidden");

    await user.click(within(moreMenu).getByRole("button", { name: "More" }));
    await user.click(document.body);
    expect(menuList).toHaveAttribute("hidden");

    await user.click(within(moreMenu).getByRole("button", { name: "More" }));
    await user.click(
      within(moreMenu).getByRole("menuitem", { name: "Triage details" }),
    );
    expect(menuList).toHaveAttribute("hidden");
    expect(
      screen.getByRole("dialog", { name: "Mail status and categories" }),
    ).toBeInTheDocument();
  });

  it("keeps the batch command strip mounted and groups selected actions", async () => {
    navigationMocks.searchParams = new URLSearchParams("workflow=suggestions&workflow=important");
    window.history.replaceState(null, "", "/inbox?workflow=suggestions&workflow=important");
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-bulk",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          subject: "Batch proposal",
          preview: "Please review this.",
          cardPreview: "Please review this.",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "to_do",
            priority: "medium",
            summary: "Batch proposal",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: false,
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const toolbar = screen.getByRole("toolbar", { name: "Bulk email actions" });
    expect(
      within(toolbar).getByLabelText("Updating counts…"),
    ).toBeInTheDocument();
    expect(toolbar.querySelectorAll(".om-bulk-menu")).toHaveLength(0);
    expect(toolbar.querySelector("details")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: /Batch proposal/ }), { shiftKey: true });

    expect(within(toolbar).getByText("1 selected")).toBeInTheDocument();
    const menus = Array.from(messageToolbar().querySelectorAll(".om-bulk-menu"));
    expect(
      menus.map((menu) =>
        menu
          .querySelector(":scope > button")
          ?.textContent?.replace(/\s+/g, " ")
          .trim(),
      ),
    ).toEqual(["Adjust status", "Mark", "More"]);
    expect(toolbar.querySelector("details")).not.toBeInTheDocument();
    expect(
      Array.from(menus[0].querySelectorAll(".om-card-menu-list button")).map(
        (button) => button.textContent?.trim(),
      ),
    ).toEqual(["FYI", "Archived"]);
    expect(
      Array.from(menus[1].querySelectorAll(".om-card-menu-list button")).map(
        (button) => button.textContent?.trim(),
      ),
    ).toEqual(["Read", "Unread", "Flag", "Unflag", "Pin", "Unpin"]);
    // Snooze is a toolbar button beside the status menu, not a Mark item.
    expect(within(messageToolbar()).getByRole("button", { name: "Snooze…" })).toBeInTheDocument();
    expect(within(messageToolbar()).getByRole("button", { name: "Mute" })).toBeInTheDocument();
    await user.click(
      within(menus[0] as HTMLElement).getByRole("button", { name: "Adjust status" }),
    );
    expect(
      menuItemByText(menus[0] as HTMLElement, "FYI"),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(
      within(menus[0] as HTMLElement).queryByRole("menuitem", {
        name: "FYI",
      }),
    ).not.toBeInTheDocument();
    expect(
      within(messageToolbar()).getByRole("button", { name: "Clear" }),
    ).toBeInTheDocument();
    expect(
      within(messageToolbar()).queryByRole("button", { name: "Needs action" }),
    ).not.toBeInTheDocument();
  });

  it("revises a manual reply only on click and replaces text only after acceptance", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url === "/api/email/revise") {
        return Promise.resolve(
          new Response(
            JSON.stringify({ revision: "Could we meet tomorrow?" }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const generateDraftForEmailMessage = vi.fn();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-suggest",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          subject: "Suggestion needed",
          preview: "Could you reply?",
          cardPreview: "Could you reply?",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "high",
            summary: "Reply needed",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: false,
        },
      ],
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      generateDraftForEmailMessage,
    });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const replyActions = responseActions();
    await user.click(within(replyActions).getByRole("button", { name: "Reply" }));

    const textarea = screen.getByLabelText(
      "Manual reply for Suggestion needed",
    );
    await user.type(textarea, "First paragraph.");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(fetchMock.mock.calls.filter(([input]) =>
      String(input) === "/api/email/revise",
    )).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Revise with Mina" }));
    await waitFor(() =>
      expect(screen.getByText("Could we meet tomorrow?")).toBeInTheDocument(),
    );
    expect(fetchMock.mock.calls.filter(([input]) =>
      String(input) === "/api/email/revise",
    )).toHaveLength(1);
    expect(textarea).toHaveValue("First paragraph.");
    await user.click(screen.getByRole("button", { name: "Use revision" }));
    expect(textarea).toHaveValue("Could we meet tomorrow?");
    expect(
      fetchMock.mock.calls.some(([input, init]) =>
        String(input).includes("/manual-draft") && init?.method === "POST",
      ),
    ).toBe(false);
    expect(generateDraftForEmailMessage).not.toHaveBeenCalled();
  });

  it("cancels auto-draft pending state and ignores stale completion", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    let resolveDraft: ((value: GenerateDraftResult) => void) | undefined;
    const generateDraftForEmailMessage = vi.fn(
      (_messageId: string, _instructions = "", signal?: AbortSignal) =>
        new Promise<GenerateDraftResult>((resolve) => {
          resolveDraft = resolve;
          signal?.addEventListener("abort", () => {
            resolve({ ok: false, reason: "unavailable", message: "Canceled" });
          });
        }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-auto-cancel",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          subject: "Auto cancel needed",
          preview: "Could you reply?",
          cardPreview: "Could you reply?",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "high",
            summary: "Reply needed",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: false,
        },
      ],
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      generateDraftForEmailMessage,
    });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const replyActions = responseActions();
    await user.click(within(replyActions).getByRole("button", { name: "Reply" }));
    await user.click(screen.getByRole("button", { name: "Draft with Mina" }));
    const composer = screen.getByRole("group", { name: "Reply composer" });
    expect(composer).toBeInTheDocument();
    expect(within(composer).getByText("Mina is drafting a reply…")).toBeInTheDocument();
    const draftRequest = screen
      .getByLabelText("Drafting instructions for Auto cancel needed")
      .closest(".om-draft-request");
    expect(draftRequest).toBeTruthy();
    expect(
      within(draftRequest as HTMLElement).getByRole("button", {
        name: "Drafting…",
      }),
    ).toBeDisabled();
    await user.click(
      within(draftRequest as HTMLElement).getByRole("button", {
        name: "Cancel",
      }),
    );

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Drafting…" }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("group", { name: "Reply composer" })).toBeInTheDocument();
    resolveDraft?.({
      ok: false,
      reason: "unavailable",
      message: "Runtime finished late.",
    });
    await waitFor(() =>
      expect(
        screen.queryByText("Runtime finished late."),
      ).not.toBeInTheDocument(),
    );
  });

  it("renders inline reply, auto-draft, and forward panels above the message body and toggles them", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (url.startsWith("/api/email/messages/message-panel")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                message: {
                  id: "message-panel",
                  sender: "Sender <sender@example.com>",
                  recipients: ["route@example.com"],
                  subject: "Panel request",
                  bodyText: "Full message body.",
                  thread: [],
                  hasBlockedRemoteImages: false,
                  blockedRemoteImageCount: 0,
                  attachments: [],
                  receivedAt: "2026-06-14T00:00:00.000Z",
                },
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-panel",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          subject: "Panel request",
          preview: "Please reply.",
          cardPreview: "Please reply.",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "high",
            summary: "Panel request",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: false,
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const actionBar = actionsForSubject("Panel request");
    const messageBody = document.querySelector(".om-inbox-reading-message");
    const appearsBefore = (before: Element, after: Element) =>
      Boolean(
        before.compareDocumentPosition(after) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    const replyActions = responseActions();

    await user.click(
      within(replyActions).getByRole("button", { name: "Reply" }),
    );
    const manualPanel = screen
      .getByLabelText("Manual reply for Panel request")
      .closest(".om-manual-reply-editor");
    expect(manualPanel).toBeTruthy();
    expect(appearsBefore(actionBar, manualPanel as Element)).toBe(true);
    expect(appearsBefore(manualPanel as Element, messageBody as Element)).toBe(
      true,
    );
    expect(screen.queryByRole("menuitem", { name: "Write reply" })).not.toBeInTheDocument();

    await user.click(
      within(replyActions).getByRole("button", { name: "Reply" }),
    );
    expect(
      screen.queryByLabelText("Manual reply for Panel request"),
    ).not.toBeInTheDocument();

    await user.click(
      within(replyActions).getByRole("button", { name: "Reply" }),
    );
    await user.click(screen.getByRole("button", { name: "Draft with Mina" }));
    const autoDraftPanel = screen
      .getByLabelText("Drafting instructions for Panel request")
      .closest(".om-draft-request");
    expect(autoDraftPanel).toBeTruthy();
    expect(appearsBefore(actionBar, autoDraftPanel as Element)).toBe(true);
    expect(
      appearsBefore(autoDraftPanel as Element, messageBody as Element),
    ).toBe(true);

    await user.click(within(autoDraftPanel as HTMLElement).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Drafting instructions for Panel request")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Manual reply for Panel request")).toBeInTheDocument();

    await user.click(within(responseActions()).getByRole("button", { name: "Forward" }));
    const forwardPanel = screen
      .getByLabelText("Forward to")
      .closest(".om-forward-draft-form");
    expect(forwardPanel).toBeTruthy();
    expect(appearsBefore(actionBar, forwardPanel as Element)).toBe(true);
    expect(appearsBefore(forwardPanel as Element, messageBody as Element)).toBe(
      true,
    );

    await user.click(within(responseActions()).getByRole("button", { name: "Forward" }));
    expect(
      screen.queryByLabelText("Forward to"),
    ).not.toBeInTheDocument();
  });

  it("switches inline panels exclusively and clears the active panel when the selected message changes", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (url.startsWith("/api/email/messages/")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                message: {
                  id: url.includes("message-panel-a")
                    ? "message-panel-a"
                    : "message-panel-b",
                  sender: "Sender <sender@example.com>",
                  recipients: ["route@example.com"],
                  subject: url.includes("message-panel-a")
                    ? "Panel A"
                    : "Panel B",
                  bodyText: "Full message body.",
                  thread: [],
                  hasBlockedRemoteImages: false,
                  blockedRemoteImageCount: 0,
                  attachments: [],
                  receivedAt: "2026-06-14T00:00:00.000Z",
                },
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const baseMessage = {
      provider: "gmail" as const,
      recipients: ["route@example.com"],
      cardContentFlags: [],
      triage: makeTriage({
        queue: "needs_reply",
        priority: "high",
        summary: "Panel",
      }),
      verificationMatched: false,
      attachments: [],
      isUnread: false,
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          ...baseMessage,
          id: "message-panel-a",
          fromEmail: "a@example.com",
          sender: "A <a@example.com>",
          subject: "Panel A",
          preview: "A",
          cardPreview: "A",
          receivedAt: "2026-06-14T00:01:00.000Z",
        },
        {
          ...baseMessage,
          id: "message-panel-b",
          fromEmail: "b@example.com",
          sender: "B <b@example.com>",
          subject: "Panel B",
          preview: "B",
          cardPreview: "B",
          receivedAt: "2026-06-14T00:02:00.000Z",
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await user.click(screen.getByRole("option", { name: /b@example.com/i }));
    const replyActions = responseActions();
    await user.click(
      within(replyActions).getByRole("button", { name: "Reply" }),
    );
    expect(
      screen.getByLabelText("Manual reply for Panel B"),
    ).toBeInTheDocument();

    await user.click(within(responseActions()).getByRole("button", { name: "Forward" }));
    expect(
      screen.queryByLabelText("Manual reply for Panel B"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByLabelText("Forward to"),
    ).toBeInTheDocument();

    await user.click(
      within(replyActions).getByRole("button", { name: "Reply" }),
    );
    await user.click(screen.getByRole("button", { name: "Draft with Mina" }));
    expect(
      screen.queryByLabelText("Forward to"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByLabelText("Drafting instructions for Panel B"),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("option", { name: /a@example.com/i }));
    expect(
      screen.queryByLabelText("Drafting instructions for Panel B"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Manual reply for Panel A"),
    ).not.toBeInTheDocument();
  });

  it("marks unread rows opened only after an explicit row click", async () => {
    const user = userEvent.setup();
    let opened = false;
    const message = {
      id: "message-unread",
      provider: "gmail",
      fromEmail: "sender@example.com",
      sender: "Sender <sender@example.com>",
      recipients: ["route@example.com"],
      subject: "Unread proposal",
      preview: "Please review this.",
      cardPreview: "Please review this.",
      cardContentFlags: [],
      triage: makeTriage({
        queue: "to_do",
        priority: "medium",
        summary: "Unread proposal",
      }),
      verificationMatched: false,
      attachments: [],
      receivedAt: "2026-06-14T00:00:00.000Z",
      workflowState: "suggestions",
      recommendedAction: "create_work",
      urgencyReasons: [],
      managerSentence: "Unread proposal",
      replyState: "none",
      workState: "none",
      linkedRecordCount: 0,
      isUnread: !opened,
    };
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (
          url === "/api/email/messages/message-unread/open" &&
          init?.method === "POST"
        ) {
          opened = true;
          return Promise.resolve(
            new Response(
              JSON.stringify({ openedAt: "2026-07-02T00:00:00.000Z" }),
              { status: 200 },
            ),
          );
        }
        if (url.startsWith("/api/email/messages/message-unread")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                message: {
                  ...message,
                  bodyText: "Full unread proposal.",
                  thread: [],
                  hasBlockedRemoteImages: false,
                  blockedRemoteImageCount: 0,
                },
              }),
              { status: 200 },
            ),
          );
        }
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [{ ...message, isUnread: !opened }],
                counts: {
                  suggestions: 1,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
                unreadCounts: {
                  suggestions: opened ? 0 : 1,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      await waitFor(() => getChipUnread(getQueueButton("Needs action"), 1)),
    ).toBeInTheDocument();
    const unreadRow = await screen.findByRole("option", {
      name: /^Unread Sender \(sender@example\.com\)/i,
    });
    expect(unreadRow).toHaveClass("unread");
    expect(unreadRow.querySelector(".om-inbox-unread-marker")).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/email/messages/message-unread/open",
      expect.anything(),
    );
    const listReadsBeforeOpen = fetchMock.mock.calls.filter(([input]) =>
      String(input).startsWith("/api/email/messages?"),
    ).length;

    await user.click(unreadRow);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/email/messages/message-unread/open",
      { method: "POST" },
    );
    expect(
      await waitFor(() => getChipUnread(getQueueButton("Needs action"), 0)),
    ).toBeInTheDocument();
    await waitFor(()=>expect(getCachedInboxUnreadCounts("user-1")?.suggestions).toBe(0));
    const readRow = await screen.findByRole("option", {
      name: /^Read Sender \(sender@example\.com\)/i,
    });
    expect(readRow).not.toHaveClass("unread");
    expect(readRow.querySelector(".om-inbox-unread-marker")).toBeNull();
    // The saved read revision is confirmed with one background list request.
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(([input]) =>
          String(input).startsWith("/api/email/messages?"),
        ).length,
      ).toBe(listReadsBeforeOpen + 1);
    });
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input) === "/api/email/messages/message-unread/open",
      ),
    ).toHaveLength(1);
    expect(
      fetchMock.mock.calls.filter(
        ([input]) =>
          String(input) === "/api/email/messages/message-unread",
      ),
    ).toHaveLength(1);
  });

  it("reconciles read, flag, and pin state across unfiltered and warmed category pages", async () => {
    navigationMocks.searchParams = new URLSearchParams("workflow=suggestions&workflow=important");
    window.history.replaceState(null, "", "/inbox?workflow=suggestions&workflow=important");
    const user = userEvent.setup();
    const counts = {
      suggestions: 1,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const message = {
      ...inboxListMessage(
        "message-hollin-cached",
        "Hollin cached state",
        "suggestions",
      ),
      fromEmail: "office@hollin.jp",
      sender: "Hollin Office <office@hollin.jp>",
      isUnread: true,
    };
    const allQuery: InboxQuery = {
      category: [],
      flag: "all" as const,
      flagged: false,
      unread: false,
      priority: "all" as const,
      q: "",
      sort: "newest" as const, conversations: true, includeOutgoing: true,
      workflows: ["suggestions", "important"],
    };
    const categoryQuery = { ...allQuery, category: ["hollin"] };
    const page = {
      messages: [message],
      counts,
      unreadCounts: counts,
      hasPinned: false,
      hasUnpinned: true,
      countsExact: true,
    };
    setCachedInboxPage("user-1", allQuery, page);
    setCachedInboxPage("user-1", categoryQuery, page);

    let resolvePin: (response: Response) => void = () => undefined;
    let resolveFlag: (response: Response) => void = () => undefined;
    const pinResponse = new Promise<Response>((resolve) => {
      resolvePin = resolve;
    });
    const flagResponse = new Promise<Response>((resolve) => {
      resolveFlag = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.startsWith("/api/email/labels/counts")) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  labels: [
                    {
                      id: "label-hollin",
                      slug: "hollin",
                      name: "Hollin",
                      kind: "custom",
                      description: "",
                      routingInstructions: "Email from hollin.jp",
                      counterexamples: "",
                      applicationMode: "auto",
                      status: "active",
                      createdBy: "user",
                      isPinned: true,
                      isHidden: false,
                      showInUnfilteredInbox: true,
                      counts: labelCounts({
                        inbox: 1,
                        unread: 1,
                        actionableUnread: 1,
                        suggestions: 1,
                      }),
                    },
                  ],
                }),
                { status: 200 },
              ),
            );
          }
          if (
            url === "/api/email/messages/message-hollin-cached/open" &&
            init?.method === "POST"
          ) {
            return Promise.resolve(
              new Response(
                JSON.stringify({ openedAt: "2026-07-17T00:00:00.000Z" }),
                { status: 200 },
              ),
            );
          }
          if (url === "/api/email/messages/message-hollin-cached/commands") {
            const command = JSON.parse(String(init?.body)).command as string;
            return command === "pin" ? pinResponse : flagResponse;
          }
          if (url.startsWith("/api/email/messages/message-hollin-cached")) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  message: {
                    ...message,
                    bodyText: "Full Hollin message.",
                    thread: [],
                    hasBlockedRemoteImages: false,
                    blockedRemoteImageCount: 0,
                  },
                }),
                { status: 200 },
              ),
            );
          }
          if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
            return new Promise<Response>(() => undefined);
          }
          return Promise.resolve(
            new Response(JSON.stringify({}), { status: 200 }),
          );
        }),
    );

    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(
      await screen.findByRole("option", { name: /^Unread .*\(office@hollin\.jp\)/i }),
    );
    expect(
      getCachedInboxPage("user-1", categoryQuery)?.messages[0],
    ).toMatchObject({ isUnread: false });

    await user.click(
      screen.getByRole("button", { name: "Pin Hollin cached state" }),
    );
    expect(
      getCachedInboxPage("user-1", categoryQuery)?.messages[0],
    ).toMatchObject({ isPinned: true });
    await act(async () =>
      resolvePin(
        new Response(
          JSON.stringify({
            message: {
              ...message,
              isUnread: false,
              isPinned: true,
              pinnedAt: "2026-07-17T00:01:00.000Z",
            },
          }),
          { status: 200 },
        ),
      ),
    );
    await screen.findByRole("button", { name: "Unpin Hollin cached state" });

    await user.click(
      screen.getByRole("button", { name: "Flag Hollin cached state" }),
    );
    expect(
      getCachedInboxPage("user-1", categoryQuery)?.messages[0],
    ).toMatchObject({ isFlagged: true, isPinned: true });
    await act(async () =>
      resolveFlag(
        new Response(
          JSON.stringify({
            message: {
              ...message,
              isUnread: false,
              isPinned: true,
              isFlagged: true,
              flaggedAt: "2026-07-17T00:02:00.000Z",
            },
          }),
          { status: 200 },
        ),
      ),
    );
  });

  it("renders readable list rows with compact overflow signals", async () => {
    const longSubject =
      "【重要】TA/SPSE 勤務入力の確認と次回ミーティング資料の提出について";
    const message = {
      id: "message-readable",
      provider: "gmail" as const,
      fromEmail: "k.sugimoto11@kurenai.hollin.jp",
      sender: "Sugimoto <k.sugimoto11@kurenai.hollin.jp>",
      recipients: ["route@example.com"],
      subject: longSubject,
      preview:
        "長い本文プレビューが入っても、一覧では読みやすい高さと行数で表示される必要があります。",
      cardPreview:
        "長い本文プレビューが入っても、一覧では読みやすい高さと行数で表示される必要があります。",
      cardContentFlags: [],
      triage: makeTriage({
        queue: "to_do",
        priority: "high",
        summary: longSubject,
        suggestedAction: "Complete the requested academic action.",
        flags: ["deadline", "risk"],
      }),
      verificationMatched: false,
      attachments: [],
      receivedAt: "2026-07-02T01:23:00.000Z",
      workflowState: "suggestions",
      recommendedAction: "create_work",
      urgencyReasons: ["Due Jul 2", "Due Jul 3", "Deadline"],
      managerSentence: "Flagged academic message.",
      replyState: "none",
      workState: "none",
      linkedRecordCount: 0,
      isUnread: false,
    };
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url.startsWith("/api/email/messages/message-readable")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              message: {
                ...message,
                bodyText: message.preview,
                thread: [],
                hasBlockedRemoteImages: false,
                blockedRemoteImageCount: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [message],
              counts: {
                suggestions: 1,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
              unreadCounts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [message],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const row = await screen.findByRole("option", {
      name: /^Read Sugimoto \(k\.sugimoto11@kurenai\.hollin\.jp\)/i,
    });
    expect(row).not.toHaveClass("unread");
    expect(row.querySelector(".om-inbox-unread-marker")).toBeNull();
    expect(screen.queryByText(/with signals/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Filter")).not.toBeInTheDocument();
    expect(
      document.querySelector(".om-inbox-utility-row .om-filter-details"),
    ).toBeNull();
    expect(screen.getByRole("combobox", { name: "Sort" })).toHaveValue("newest");
    expect(screen.getByRole("button", { name: "Advanced search" })).toBeInTheDocument();
    expect(
      within(row).getByText("Sugimoto (k.sugimoto11@kurenai.hollin.jp)"),
    ).toBeInTheDocument();
    expect(within(row).getByText(longSubject)).toBeInTheDocument();
    expect(within(row).getByText(/長い本文プレビュー/)).toBeInTheDocument();

    expect(within(row).queryByLabelText(`Categories for ${longSubject}`)).not.toBeInTheDocument();
    expect(row).toHaveClass("priority-high");
    expect(within(row).queryByText("High")).not.toBeInTheDocument();
    expect(
      within(row).queryByRole("checkbox"),
    ).not.toBeInTheDocument();
  });

  it("keeps read and unread list row styling visually distinct", () => {
    const cssPath = path.resolve(__dirname, "../../app/globals.css");
    const cssText = fs.readFileSync(cssPath, "utf-8");

    expect(cssText).toMatch(
      /\.om-inbox-list-row-subject\s*\{[\s\S]*?font-weight:\s*650/,
    );
    expect(cssText).toMatch(
      /\.om-inbox-list-row\.unread \.om-inbox-list-row-subject\s*\{[\s\S]*?font-weight:\s*900/,
    );
    expect(cssText).toMatch(
      /\.om-inbox-unread-marker\s*\{[\s\S]*?background:\s*var\(--green\)/,
    );
  });

  it("keeps compact toolbar message actions on a single row", () => {
    const cssText = fs.readFileSync(path.resolve(__dirname, "../../app/globals.css"), "utf-8");

    expect(cssText).toMatch(
      /\.om-inbox-control-toolbar-compact \.om-inbox-message-toolbar > \.om-email-reader-actions\s*\{\s*flex-wrap:\s*nowrap/,
    );
    expect(cssText).toMatch(
      /\.om-inbox-control-toolbar-compact \.om-inbox-message-toolbar:has\(> \.om-inbox-placeholder-actions\)\s*\{\s*min-width:\s*max-content/,
    );
    expect(cssText).not.toMatch(
      /\.om-inbox-control-toolbar-compact \.om-inbox-message-toolbar :is\([^)]*\.om-email-reader-actions[^)]*\)\s*\{\s*flex-wrap:\s*wrap/,
    );
  });

  it("renders sanitized rich message HTML with normal remote images visible by default", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url.startsWith("/api/email/messages/message-rich")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              message: {
                id: "message-rich",
                sender: "Newsletter <news@example.com>",
                recipients: ["route@example.com"],
                subject: "Rich newsletter",
                bodyText: "Rich newsletter fallback",
                bodyHtml: `<p><strong>Rich newsletter body</strong></p><img src="https://example.com/photo.png" alt="Photo">`,
                hasBlockedRemoteImages: false,
                blockedRemoteImageCount: 0,
                thread: [
                  {
                    id: "message-rich",
                    kind: "inbound",
                    fromLabel: "Newsletter",
                    fromEmail: "news@example.com",
                    toEmails: ["route@example.com"],
                    subject: "Rich newsletter",
                    bodyText: "Rich newsletter fallback",
                    bodyHtml: `<p><strong>Rich newsletter body</strong></p><img src="https://example.com/photo.png" alt="Photo">`,
                    occurredAt: "2026-06-14T00:00:00.000Z",
                  },
                ],
                attachments: [
                  {
                    id: "photo-attachment",
                    providerAttachmentId: "gmail-photo-1",
                    filename: "photo.jpg",
                    contentType: "image/jpeg",
                    size: 375_000,
                  },
                ],
                receivedAt: "2026-06-14T00:00:00.000Z",
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [
                {
                  id: "message-rich",
                  provider: "gmail",
                  fromEmail: "news@example.com",
                  sender: "Newsletter <news@example.com>",
                  recipients: ["route@example.com"],
                  subject: "Rich newsletter",
                  preview: "Rich newsletter fallback",
                  cardPreview: "Rich newsletter fallback",
                  cardContentFlags: [],
                  triage: makeTriage({
                    queue: "review",
                    priority: "low",
                    summary: "Rich newsletter",
                  }),
                  verificationMatched: false,
                  attachments: [
                    {
                      id: "photo-attachment",
                      providerAttachmentId: "gmail-photo-1",
                      filename: "photo.jpg",
                      contentType: "image/jpeg",
                      size: 375_000,
                    },
                  ],
                  receivedAt: "2026-06-14T00:00:00.000Z",
                  workflowState: "important",
                  recommendedAction: "review",
                  urgencyReasons: [],
                  managerSentence: "Rich newsletter",
                  replyState: "none",
                  workState: "none",
                  linkedRecordCount: 0,
                  isUnread: false,
                },
              ],
              counts: {
                suggestions: 0,
                important: 1,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
              unreadCounts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(await screen.findByText("Rich newsletter body")).toBeInTheDocument();
    const reader = screen.getByText("Rich newsletter body").closest(".email-conversation-reader");
    expect(reader?.querySelector(".email-conversation-message-heading")).toBeNull();
    expect(reader?.querySelector(".email-conversation-addresses")).toBeNull();
    expect(screen.getAllByText("photo.jpg", { exact: true })).toHaveLength(1);
    expect(screen.queryByText("Original email")).not.toBeInTheDocument();
    expect(screen.getByAltText("Photo")).toHaveAttribute(
      "src",
      "https://example.com/photo.png",
    );
    expect(screen.getByRole("link", { name: "View photo.jpg" })).toHaveAttribute(
      "href",
      "/api/email/messages/message-rich/attachments/photo-attachment?disposition=inline",
    );
    expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute(
      "href",
      "/api/email/messages/message-rich/attachments/photo-attachment",
    );
    expect(screen.queryByText("[image blocked]")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Show images" }),
    ).not.toBeInTheDocument();

    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/email/messages/message-rich?images=show"),
      ),
    ).toBe(false);
  });

  it.each([
    ["needs_reply", "Reply needed"] as const,
    ["to_do", "Task needed"] as const,
    ["review", "Review needed"] as const,
  ])(
    "shows workflow Move choices for %s Inbox cards",
    async (queue, subject) => {
      const user = userEvent.setup();
      const workspace: Workspace = {
        ...initialWorkspace,
        onboardingComplete: true,
        connectors: initialWorkspace.connectors.map((connector) =>
          connector.kind === "gmail"
            ? { ...connector, status: "connected" }
            : connector,
        ),
        emailRoute: {
          agentEmail: "route@example.com",
          routeKey: "route-key",
          forwardingVerified: true,
          verificationToken: "token",
        },
        emailMessages: [
          {
            id: `message-${queue}`,
            provider: "gmail",
            fromEmail: "sender@example.com",
            sender: "Sender <sender@example.com>",
            recipients: ["route@example.com"],
            subject,
            preview: "Please handle this.",
            cardPreview: "Please handle this.",
            cardContentFlags: [],
            triage: makeTriage({
              queue,
              priority: "medium",
              summary: subject,
              suggestedAction: "Handle this work item.",
            }),
            verificationMatched: false,
            attachments: [],
            receivedAt: "2026-06-14T00:00:00.000Z",
            isUnread: true,
          },
        ],
      };
      const manager = makeManagerValue({
        workspace,
        loadedWorkspace: workspace,
      });
      renderWithManagerValue(manager, <InboxRouteSurface />);
      if (queue === "review") {
        await user.click(getQueueButton("For review"));
      }

      expect(actionLabelsForSubject(subject)).not.toContain("Adjust status");
      expect(actionLabelsForSubject(subject)).not.toContain("Review");
      expect(actionLabelsForSubject(subject)).not.toContain("Archived");
      expect(moveLabelsForSubject(subject)).toEqual(
        ["FYI", "Archived"],
      );
    },
  );

  it("shows all available destinations for Waiting cards", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-waiting",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          subject: "Waiting reply",
          preview: "Waiting on the other person.",
          cardPreview: "Waiting on the other person.",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "waiting",
            priority: "medium",
            summary: "Waiting reply",
            suggestedAction: "Waiting on the sender.",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: true,
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await user.click(getQueueButton("FYI"));

    expect(actionLabelsForSubject("Waiting reply")).not.toContain("Adjust status");
    expect(actionLabelsForSubject("Waiting reply")).not.toContain("Archived");
    expect(moveLabelsForSubject("Waiting reply")).toEqual([
      "For review",
      "Archived",
    ]);
  });

  it("moves a conversation to Updates and offers revision-checked Undo without rule maintenance", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/email/labels")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url.includes("/commands")) {
        return Promise.resolve(
          new Response(JSON.stringify({ message: { ...inboxListMessage("message-reply-needed", "Reply needed", "fyi"), updatedAt: "2026-11-03T09:00:00Z" } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url.includes("/api/email/messages?")) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: "offline" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-reply-needed",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          subject: "Reply needed",
          preview: "Can you answer this?",
          cardPreview: "Can you answer this?",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "high",
            summary: "Reply needed",
            suggestedAction: "Reply to sender.",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: true,
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const actions = screen.getByLabelText("Actions for Reply needed");
    const moveMenu = within(actions).getByRole("button", { name: "More" });
    await user.click(moveMenu);
    await user.click(menuItemByText(actions, "FYI"));

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/email/messages/message-reply-needed/commands",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"command":"mark_fyi"'),
      }),
    );
    expect(await screen.findByText("Conversation status updated.")).toBeInTheDocument();
    expect(screen.queryByRole("button", {name:"Create rule"})).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", {name:"Undo"}));
    expect(manager.updateEmailMessageTriage).toHaveBeenCalledWith("message-reply-needed", expect.objectContaining({ queue:"needs_reply", priority:"high", disposition:"inbox", flags:[], dueAt:null, expectedConversationHeadId:"message-reply-needed", expectedUpdatedAt:"2026-11-03T09:00:00Z" }));
  });

  it("moves with j, archives with e and shows help with ? while leaving typed text alone", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/commands")) {
        return Promise.resolve(new Response(JSON.stringify({ message: { ...inboxListMessage("message-key-second", "Second by key", "suggestions"), updatedAt: "2026-11-03T09:00:00Z" } }), {
          status: 200, headers: { "Content-Type": "application/json" },
        }));
      }
      if (url.includes("/api/email/messages?")) {
        return Promise.resolve(new Response(JSON.stringify({ error: "offline" }), { status: 500, headers: { "Content-Type": "application/json" } }));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace = verifiedInboxWorkspace([
      { ...inboxListMessage("message-key-first", "First by key", "suggestions"), receivedAt: "2026-06-15T00:00:00.000Z" },
      { ...inboxListMessage("message-key-second", "Second by key", "suggestions"), receivedAt: "2026-06-14T00:00:00.000Z" },
    ]);
    renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }), <InboxRouteSurface />);
    const list = await screen.findByRole("listbox", { name: "Inbox messages" });
    await waitFor(() => expect(list).toHaveAttribute("aria-activedescendant", "inbox-row-message-key-first"));

    const search = screen.getAllByRole("searchbox")[0];
    fireEvent.keyDown(search, { key: "e" });
    fireEvent.keyDown(search, { key: "j" });
    expect(list).toHaveAttribute("aria-activedescendant", "inbox-row-message-key-first");

    fireEvent.keyDown(document.body, { key: "j" });
    await waitFor(() => expect(list).toHaveAttribute("aria-activedescendant", "inbox-row-message-key-second"));

    // Each key runs the reading pane's own toolbar or Mark menu item.
    fireEvent.keyDown(document.body, { key: "s" });
    expect(await screen.findByText("Flagged.")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/email/messages/message-key-second/commands",
      expect.objectContaining({ body: expect.stringContaining('"command":"flag"') }));
    fireEvent.keyDown(document.body, { key: "U", shiftKey: true });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/email/messages/bulk",
      expect.objectContaining({ body: expect.stringContaining("mark_unread") })));
    fireEvent.keyDown(document.body, { key: "b" });
    const snoozeDialog = await screen.findByRole("heading", { name: "Snooze until" });
    fireEvent.click(within(snoozeDialog.closest("form")!).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Snooze until" })).not.toBeInTheDocument());

    fireEvent.keyDown(document.body, { key: "e" });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/email/messages/message-key-second/commands",
      expect.objectContaining({ method: "POST", body: expect.stringContaining('"command":"archive"') }),
    ));
    expect(fetchMock).not.toHaveBeenCalledWith("/api/email/messages/message-key-first/commands", expect.anything());
    // The reading pane's own Done item ran, so its status toast and Undo appear.
    expect(await screen.findByText("Conversation status updated.")).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    expect(await screen.findByRole("heading", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    // m is listed now that the reading pane runs its Mute item for it.
    expect(screen.getByText("Mute conversation")).toBeInTheDocument();
  });

  it("pins a row immediately without reloading the Inbox list", async () => {
    const user = userEvent.setup();
    const pinningMessage = {
      ...inboxListMessage("message-pin-now", "Pin now", "suggestions"),
      fromEmail: "pin@example.com",
    };
    const otherMessage = {
      ...inboxListMessage("message-other", "Other message", "suggestions"),
      fromEmail: "other@example.com",
    };
    let resolveCommand: (response: Response) => void = () => undefined;
    const commandResponse = new Promise<Response>((resolve) => {
      resolveCommand = resolve;
    });
    let activeListRequests = 0;
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url === "/api/email/messages/message-pin-now/commands")
        return commandResponse.then(response => response.clone());
      if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
        if (url.includes("inbox=true")) activeListRequests += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [pinningMessage, otherMessage],
              counts: {
                suggestions: 2,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
              unreadCounts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await screen.findByRole("button", { name: "Pin Pin now" });
    expect(activeListRequests).toBe(1);
    await user.click(screen.getByRole("button", { name: "Pin Pin now" }));

    expect(screen.getByText("Pinned")).toBeInTheDocument();
    expect(screen.getByText("Other messages")).toBeInTheDocument();
    const savingPin = screen.getByRole("button", { name: "Saving pin for Pin now" });
    expect(savingPin).toBeDisabled();
    expect(savingPin).toHaveAttribute("aria-pressed", "true");
    expect(savingPin.querySelector(".lucide-pin")).toBeInTheDocument();
    expect(savingPin.querySelector(".om-inbox-marker-spinner")).not.toBeInTheDocument();
    expect(
      screen.getByRole("listbox", { name: "Inbox messages" }),
    ).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText("Updating Inbox...")).not.toBeInTheDocument();

    resolveCommand(
      new Response(
        JSON.stringify({
          message: {
            ...pinningMessage,
            isPinned: true,
            pinnedAt: "2026-06-14T00:02:00.000Z",
            updatedAt: "2026-06-14T00:02:00.000Z",
          },
        }),
        { status: 200 },
      ),
    );

    expect(
      await screen.findByRole("button", { name: "Unpin Pin now" }),
    ).toBeEnabled();
    expect(activeListRequests).toBe(1);
  });

  it("restores an unpinned row when pinning fails", async () => {
    const user = userEvent.setup();
    const message = {
      ...inboxListMessage("message-pin-fail", "Restore pin", "suggestions"),
      fromEmail: "restore-pin@example.com",
    };
    let resolveCommand: (response: Response) => void = () => undefined;
    const commandResponse = new Promise<Response>((resolve) => {
      resolveCommand = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts"))
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        if (url === "/api/email/messages/message-pin-fail/commands")
          return commandResponse.then(response => response.clone());
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [message],
                counts: {
                  suggestions: 1,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
                unreadCounts: {
                  suggestions: 0,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(
      await screen.findByRole("button", { name: "Pin Restore pin" }),
    );
    expect(screen.getByText("Pinned")).toBeInTheDocument();
    resolveCommand(
      new Response(JSON.stringify({ error: "Pin failed." }), { status: 500 }),
    );

    expect(
      await screen.findByRole("button", { name: "Pin Restore pin" }),
    ).toBeEnabled();
    expect(screen.queryByText("Pinned")).not.toBeInTheDocument();
    expect(await screen.findByText("Pin failed.")).toBeInTheDocument();
  });

  it("unpins a row immediately without reloading the Inbox list", async () => {
    const user = userEvent.setup();
    const message = {
      ...inboxListMessage("message-unpin-now", "Unpin now", "suggestions"),
      fromEmail: "unpin@example.com",
      isPinned: true,
      pinnedAt: "2026-06-14T00:01:00.000Z",
    };
    let resolveCommand: (response: Response) => void = () => undefined;
    const commandResponse = new Promise<Response>((resolve) => {
      resolveCommand = resolve;
    });
    let activeListRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts"))
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        if (url === "/api/email/messages/message-unpin-now/commands")
          return commandResponse.then(response => response.clone());
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          if (url.includes("inbox=true")) activeListRequests += 1;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [message],
                counts: {
                  suggestions: 1,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
                unreadCounts: {
                  suggestions: 0,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(
      await screen.findByRole("button", { name: "Unpin Unpin now" }),
    );
    expect(screen.queryByText("Other messages")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Saving pin for Unpin now" }),
    ).toBeDisabled();
    resolveCommand(
      new Response(
        JSON.stringify({
          message: { ...message, isPinned: false, pinnedAt: undefined },
        }),
        { status: 200 },
      ),
    );

    expect(
      await screen.findByRole("button", { name: "Pin Unpin now" }),
    ).toBeEnabled();
    expect(activeListRequests).toBe(1);
  });

  it("optimistically removes a moved row before the command request resolves", async () => {
    const user = userEvent.setup();
    const movingMessage = {
      id: "message-move-now",
      provider: "gmail" as const,
      fromEmail: "move@example.com",
      sender: "Move <move@example.com>",
      recipients: ["route@example.com"],
      subject: "Move instantly",
      preview: "Move this.",
      cardPreview: "Move this.",
      cardContentFlags: [],
      triage: makeTriage({
        queue: "to_do",
        priority: "medium",
        summary: "Move instantly",
      }),
      verificationMatched: false,
      attachments: [],
      receivedAt: "2026-06-14T00:02:00.000Z",
      workflowState: "suggestions",
      recommendedAction: "create_work",
      urgencyReasons: [],
      managerSentence: "Move instantly",
      replyState: "none",
      workState: "none",
      linkedRecordCount: 0,
      updatedAt: "2026-06-14T00:02:30.000Z",
      isUnread: false,
    };
    const stayMessage = {
      ...movingMessage,
      id: "message-stay",
      fromEmail: "stay@example.com",
      sender: "Stay <stay@example.com>",
      subject: "Stays visible",
      preview: "Stay here.",
      cardPreview: "Stay here.",
      managerSentence: "Stays visible",
      updatedAt: "2026-06-14T00:01:30.000Z",
      receivedAt: "2026-06-14T00:01:00.000Z",
    };
    let resolveCommand: (response: Response) => void = () => undefined;
    let commandResolved = false;
    const commandResponse = new Promise<Response>((resolve) => {
      resolveCommand = resolve;
    });
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url === "/api/email/messages/message-move-now/commands") {
        return commandResponse.then(response => response.clone());
      }
      if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: commandResolved
                ? [stayMessage]
                : [movingMessage, stayMessage],
              counts: {
                suggestions: 1,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 1,
                spam: 0,
                trash: 0,
              },
              unreadCounts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.startsWith("/api/email/messages/")) {
        const message = url.includes("message-stay")
          ? stayMessage
          : movingMessage;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              message: {
                ...message,
                bodyText: message.preview,
                thread: [],
                hasBlockedRemoteImages: false,
                blockedRemoteImageCount: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [movingMessage, stayMessage],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await user.click(
      within(processingQueues()).getByRole(
        "button",
        { name: /^Needs action/ },
      ),
    );
    await user.click(
      await screen.findByRole("option", { name: /move@example.com/i }),
    );
    const moveMenu = await openMoreForSubject(user, "Move instantly");
    await user.click(menuItemByText(moveMenu as HTMLElement, "Archived"));

    expect(
      screen.queryByRole("option", { name: /move@example.com/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /stay@example.com/i }),
    ).toBeInTheDocument();
    expect(actionsForSubject("Stays visible")).toBeInTheDocument();

    commandResolved = true;
    resolveCommand(
      new Response(
        JSON.stringify({
          message: { ...movingMessage, workflowState: "done" },
        }),
        { status: 200 },
      ),
    );
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/email/messages?"),
        ),
      ).toBe(true);
    });
  });

  it("restores an optimistically removed row when a move command fails", async () => {
    const user = userEvent.setup();
    const message = {
      id: "message-restore",
      provider: "gmail" as const,
      fromEmail: "restore@example.com",
      sender: "Restore <restore@example.com>",
      recipients: ["route@example.com"],
      subject: "Restore on failure",
      preview: "Do not lose this.",
      cardPreview: "Do not lose this.",
      cardContentFlags: [],
      triage: makeTriage({
        queue: "to_do",
        priority: "medium",
        summary: "Restore on failure",
      }),
      verificationMatched: false,
      attachments: [],
      receivedAt: "2026-06-14T00:00:00.000Z",
      workflowState: "suggestions",
      recommendedAction: "create_work",
      urgencyReasons: [],
      managerSentence: "Restore on failure",
      replyState: "none",
      workState: "none",
      linkedRecordCount: 0,
      updatedAt: "2026-06-14T00:00:30.000Z",
      isUnread: false,
    };
    let resolveCommand: (response: Response) => void = () => undefined;
    const commandResponse = new Promise<Response>((resolve) => {
      resolveCommand = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (url === "/api/email/messages/message-restore/commands") {
          return commandResponse.then(response => response.clone());
        }
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [message],
                counts: {
                  suggestions: 1,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
                unreadCounts: {
                  suggestions: 0,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
              }),
              { status: 200 },
            ),
          );
        }
        if (url.startsWith("/api/email/messages/")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                message: {
                  ...message,
                  bodyText: message.preview,
                  thread: [],
                  hasBlockedRemoteImages: false,
                  blockedRemoteImageCount: 0,
                },
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [message],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await user.click(
      within(processingQueues()).getByRole(
        "button",
        { name: /^Needs action/ },
      ),
    );
    expect(
      await screen.findByRole("option", { name: /restore@example.com/i }),
    ).toBeInTheDocument();
    const moveMenu = await openMoreForSubject(user, "Restore on failure");
    await user.click(menuItemByText(moveMenu as HTMLElement, "Archived"));

    expect(
      screen.queryByRole("option", { name: /restore@example.com/i }),
    ).not.toBeInTheDocument();
    resolveCommand(
      new Response(JSON.stringify({ error: "Move failed." }), { status: 500 }),
    );

    expect(
      await screen.findByRole("option", { name: /restore@example.com/i }),
    ).toBeInTheDocument();
  });

  it("optimistically removes bulk-selected rows and clears selection before bulk move resolves", async () => {
    const user = userEvent.setup();
    const firstMessage = {
      id: "message-bulk-a",
      provider: "gmail" as const,
      fromEmail: "bulk-a@example.com",
      sender: "Bulk A <bulk-a@example.com>",
      recipients: ["route@example.com"],
      subject: "Bulk A",
      preview: "Move A.",
      cardPreview: "Move A.",
      cardContentFlags: [],
      triage: makeTriage({
        queue: "to_do",
        priority: "medium",
        summary: "Bulk A",
      }),
      verificationMatched: false,
      attachments: [],
      receivedAt: "2026-06-14T00:02:00.000Z",
      workflowState: "suggestions",
      recommendedAction: "create_work",
      urgencyReasons: [],
      managerSentence: "Bulk A",
      replyState: "none",
      workState: "none",
      linkedRecordCount: 0,
      updatedAt: "2026-06-14T00:02:30.000Z",
      isUnread: false,
    };
    const secondMessage = {
      ...firstMessage,
      id: "message-bulk-b",
      fromEmail: "bulk-b@example.com",
      sender: "Bulk B <bulk-b@example.com>",
      subject: "Bulk B",
      preview: "Move B.",
      cardPreview: "Move B.",
      managerSentence: "Bulk B",
      updatedAt: "2026-06-14T00:01:30.000Z",
      receivedAt: "2026-06-14T00:01:00.000Z",
    };
    const thirdMessage = {
      ...firstMessage,
      id: "message-bulk-c",
      fromEmail: "bulk-c@example.com",
      sender: "Bulk C <bulk-c@example.com>",
      subject: "Bulk C",
      preview: "Keep C.",
      cardPreview: "Keep C.",
      managerSentence: "Bulk C",
      updatedAt: "2026-06-14T00:00:30.000Z",
      receivedAt: "2026-06-14T00:00:00.000Z",
    };
    let resolveBulk: (response: Response) => void = () => undefined;
    let bulkResolved = false;
    const bulkResponse = new Promise<Response>((resolve) => {
      resolveBulk = resolve;
    });
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url === "/api/email/messages/bulk") {
        return bulkResponse.then(response => response.clone());
      }
      if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: bulkResolved
                ? [thirdMessage]
                : [firstMessage, secondMessage, thirdMessage],
              counts: {
                suggestions: 1,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 2,
                spam: 0,
                trash: 0,
              },
              unreadCounts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.startsWith("/api/email/messages/")) {
        const message = url.includes("message-bulk-b")
          ? secondMessage
          : url.includes("message-bulk-c")
            ? thirdMessage
            : firstMessage;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              message: {
                ...message,
                bodyText: message.preview,
                thread: [],
                hasBlockedRemoteImages: false,
                blockedRemoteImageCount: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [firstMessage, secondMessage, thirdMessage],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await user.click(
      within(processingQueues()).getByRole(
        "button",
        { name: /^Needs action/ },
      ),
    );
    expect(
      await screen.findByRole("option", { name: /bulk-a@example.com/i }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("option", { name: /bulk-c@example.com/i }),
    ).toBeInTheDocument();
    const toolbar = screen.getByRole("toolbar", { name: "Bulk email actions" });
    await user.click(screen.getByRole("option", { name: /Bulk A/ }));
    fireEvent.click(screen.getByRole("option", { name: /Bulk B/ }), { ctrlKey: true });
    expect(within(toolbar).getByText("2 selected")).toBeInTheDocument();
    const moveMenu = messageToolbar().querySelector(".om-bulk-menu");
    expect(moveMenu).toBeTruthy();
    await user.click(
      within(moveMenu as HTMLElement).getByRole("button", { name: "Adjust status" }),
    );
    await user.click(menuItemByText(moveMenu as HTMLElement, "Archived"));

    expect(
      screen.queryByRole("option", { name: /bulk-a@example.com/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /bulk-b@example.com/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /bulk-c@example.com/i }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("toolbar", { name: "Bulk email actions" }),
        ).getByLabelText("Select all 1 matching"),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText("2 selected")).not.toBeInTheDocument();

    bulkResolved = true;
    resolveBulk(
      new Response(
        JSON.stringify({ updated: ["message-bulk-a", "message-bulk-b"] }),
        { status: 200 },
      ),
    );
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/email/messages/bulk",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  it("shows reply-all controls for drafts with CC recipients", async () => {
    const user = userEvent.setup();
    const updateReplyMode = vi.fn();
    const draft: PendingEmailDraft = {
      id: "draft-cc",
      provider: "gmail",
      fromEmail: "sender@example.com",
      toEmail: "sender@example.com",
      ccEmails: ["research-office@hollin.jp", "lab-admin@hollin.jp"],
      bccEmails: [],
      replyMode: "reply_all",
      subject: "Hollin contract",
      summary: "Reply to the contract sender and copied office.",
      suggestedReply: "Thanks, I will review this.",
      actionItems: ["Review and send."],
      state: "draft",
      attachments: [],
      receivedAt: "2026-06-14T00:00:00.000Z",
      updatedAt: "2026-06-14T00:01:00.000Z",
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailDrafts: [draft],
      emailMessages: [
        {
          id: "message-cc",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          cc: draft.ccEmails,
          subject: "Hollin contract",
          preview: "Please review the contract.",
          cardPreview: "Please review the contract.",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "high",
            summary: "Reply needed",
            suggestedAction: "Reply to sender and CC.",
          }),
          verificationMatched: false,
          draft,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
        },
      ],
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      updatePendingEmailDraftReplyMode: updateReplyMode,
    });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(actionLabelsForSubject("Hollin contract")).not.toContain(
      "Draft reply",
    );
    expect(actionLabelsForSubject("Hollin contract")).not.toContain(
      "Draft with instructions",
    );
    expect(screen.getByRole("button", { name: "Reply all" })).toHaveClass(
      "active",
    );
    expect(
      screen.getByRole("combobox", { name: "Cc" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sender only" }));

    expect(updateReplyMode).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox", { name: "Cc" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sender only" })).toHaveClass("active");
  });

  it("keeps reply controls available on automated notices while suppressing work actions", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-amazon",
          provider: "gmail",
          fromEmail: "no-reply@amazon.co.jp",
          sender: "Amazon <no-reply@amazon.co.jp>",
          recipients: ["route@example.com"],
          subject: "価格の変更: 次回の配達をご確認ください",
          preview: "定期おトク便の自動配信が間近に迫っています。",
          cardPreview: "定期おトク便の自動配信が間近に迫っています。",
          cardContentFlags: ["links_hidden"],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "high",
            summary: "Amazon delivery notice.",
            suggestedAction: "Draft or send a reply.",
            labels: [
              {
                id: "label-update",
                slug: "update_automated",
                name: "Update / automated",
                kind: "system_topic",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "auto",
                status: "active",
                createdBy: "system",
                isPinned: false,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
              {
                id: "label-money",
                slug: "money_contracts",
                name: "Money & contracts",
                kind: "system_topic",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "auto",
                status: "active",
                createdBy: "system",
                isPinned: false,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
              {
                id: "label-operations",
                slug: "operations",
                name: "Operations",
                kind: "system_topic",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "auto",
                status: "active",
                createdBy: "system",
                isPinned: false,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
            ],
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-20T10:52:00.000Z",
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      screen.getByLabelText(
        "Triage summary for 価格の変更: 次回の配達をご確認ください",
      ),
    ).toHaveTextContent("Needs action");
    expect(
      actionLabelsForSubject("価格の変更: 次回の配達をご確認ください"),
    ).not.toContain("Open");
    expect(
      actionLabelsForSubject("価格の変更: 次回の配達をご確認ください"),
    ).not.toContain("Adjust status");
    expect(
      actionLabelsForSubject("価格の変更: 次回の配達をご確認ください"),
    ).not.toContain("Archived");
    expect(
      moveLabelsForSubject("価格の変更: 次回の配達をご確認ください"),
    ).toContain("Archived");
    expect(screen.getByRole("button", { name: "Reply" })).toBeInTheDocument();
    expect(
      document.querySelector('.om-card-more-menu [aria-label="Analyze for proposals"]'),
    ).not.toBeInTheDocument();
    const status = within(screen.getByLabelText(
      "Triage summary for 価格の変更: 次回の配達をご確認ください",
    )).getByLabelText("Conversation status");
    expect(within(status).getByText("High priority").parentElement).toContainElement(
      within(status).getByText("Needs action"),
    );
    expect(screen.queryByText("Update / automated")).not.toBeInTheDocument();
    expect(screen.queryByText("Money & contracts")).not.toBeInTheDocument();
    expect(screen.queryByText("Operations")).not.toBeInTheDocument();
    expect(screen.queryByText("Links hidden")).not.toBeInTheDocument();
  });

  it("uses Open in Proposals only for real Proposal packet navigation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/email/labels")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        if (url.includes("/api/email/messages?")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                counts: {
                  suggestions: 0,
                  important: 1,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
                messages: [
                  {
                    id: "message-review-packet",
                    provider: "gmail",
                    fromEmail: "brand@example.com",
                    sender: "Brand <brand@example.com>",
                    recipients: ["route@example.com"],
                    subject: "Packet navigation",
                    preview: "Review packet is ready.",
                    cardPreview: "Review packet is ready.",
                    cardContentFlags: [],
                    triage: makeTriage({
                      queue: "review",
                      priority: "medium",
                      summary: "Review packet is ready.",
                      suggestedAction: "Open the Review packet.",
                    }),
                    verificationMatched: false,
                    attachments: [],
                    receivedAt: "2026-06-14T00:00:00.000Z",
                    workflowState: "important",
                    recommendedAction: "review",
                    urgencyReasons: [],
                    managerSentence: "Review packet is ready.",
                    replyState: "none",
                    workState: "pending_review",
                    linkedRecordCount: 1,
                    updatedAt: "2026-06-14T00:01:00.000Z",
                  },
                ],
              }),
              {
                status: 200,
                headers: { "Content-Type": "application/json" },
              },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      (await screen.findAllByText("Packet navigation")).length,
    ).toBeGreaterThan(0);
    expect(actionLabelsForSubject("Packet navigation")).toEqual([
      "Open in Proposals",
      "Mark", "More",
    ]);
    expect(
      screen.getByRole("button", { name: "Open in Proposals" }),
    ).toBeInTheDocument();
    expect(
      within(actionsForSubject("Packet navigation")).queryByRole("button", {
        name: "Open message",
      }),
    ).not.toBeInTheDocument();
    expect(actionLabelsForSubject("Packet navigation")).not.toContain("Review");
  });

  it("shows Mail status, its reason, and custom categories in the organization dialog", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-1",
          provider: "gmail",
          fromEmail: "brand@example.com",
          sender: "Brand <brand@example.com>",
          recipients: ["route@example.com"],
          subject: "Collab proposal",
          preview: "Can we book a campaign?",
          cardPreview: "Can we book a campaign?",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "medium",
            flags: ["deadline"],
            dueAt: "2026-06-21T09:00:00.000Z",
            summary: "Collab proposal",
            suggestedAction: "Draft or send a reply.",
            labels: [
              {
                id: "label-opportunity",
                slug: "opportunity",
                name: "Opportunity",
                kind: "system_topic",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "auto",
                status: "active",
                createdBy: "system",
                isPinned: false,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
              {
                id: "label-custom",
                slug: "studio-client",
                name: "Studio client",
                kind: "custom",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "auto",
                status: "active",
                createdBy: "user",
                isPinned: false,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
            ],
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: true,
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const card = screen
      .getByLabelText("Triage summary for Collab proposal")
      .closest("article");
    expect(card).toBeTruthy();
    expect(
      within(card as HTMLElement).queryByLabelText("Queue"),
    ).not.toBeInTheDocument();
    const moreMenu = await openMoreForSubject(user, "Collab proposal");
    await user.click(menuItemByText(moreMenu, "Triage details"));

    const sheet = within(screen.getByRole("dialog", { name: "Mail status and categories" }));
    expect(sheet.getAllByRole("combobox")).toHaveLength(2);
    expect(sheet.getByRole("combobox", { name: "Mail status" })).toBeInTheDocument();
    expect(sheet.getByRole("combobox", { name: "Add category" })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: "Remove Studio client" })).toBeInTheDocument();
    expect(sheet.queryByText("Opportunity")).not.toBeInTheDocument();
  });

  it("uses cleaned card previews and hides draft controls for spam", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-spam",
          provider: "gmail",
          fromEmail: "info@mail.musescore.com",
          sender: "MuseScore <info@mail.musescore.com>",
          recipients: ["route@example.com"],
          subject: "Build your music library, the PRO way",
          preview: "https://cdn.eu1.exponea.com/musescore/e/long-tracking-url",
          cardPreview: "Build your music library, the PRO way [link hidden]",
          cardContentFlags: ["tracking_links_hidden"],
          triage: makeTriage({
            disposition: "spam",
            summary: "Build your music library, the PRO way",
            suggestedAction: "Archive or ignore.",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: true,
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await user.click(screen.getByRole("button", { name: "Mailbox view: Inbox" }));
    await user.click(screen.getByRole("button", { name: "Spam" }));
    await user.click(await screen.findByRole("option", { name: /Build your music library/ }));
    expect(
      await screen.findByText(
        "Build your music library, the PRO way [link hidden]",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Tracking links hidden")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Not spam" }),
    ).toBeInTheDocument();
    expect(
      actionLabelsForSubject("Build your music library, the PRO way"),
    ).toEqual(["Not spam", "Mark", "More"]);
    expect(
      markLabelsForSubject("Build your music library, the PRO way"),
    ).toEqual(expect.arrayContaining(["Flag"]));
    expect(
      moreLabelsForSubject("Build your music library, the PRO way"),
    ).toEqual(expect.arrayContaining(["Triage details", "Delete"]));
    expect(
      within(
        actionsForSubject("Build your music library, the PRO way"),
      ).queryByRole("button", { name: "Open message" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Adjust status")).not.toBeInTheDocument();
    expect(
      actionLabelsForSubject("Build your music library, the PRO way"),
    ).toContain("More");
    expect(
      screen.queryByRole("button", { name: /Draft reply/ }),
    ).not.toBeInTheDocument();
    const spamMoreMenu = await openMoreForSubject(
      user,
      "Build your music library, the PRO way",
    );
    await user.click(menuItemByText(spamMoreMenu, "Triage details"));
    expect(within(screen.getByRole("dialog", { name: "Mail status and categories" })).queryByText("Tracking links hidden")).not.toBeInTheDocument();
  });

  it("keeps Done and Trash recovery actions in exception order", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-archived",
          provider: "gmail",
          fromEmail: "billing@example.com",
          sender: "Billing <billing@example.com>",
          recipients: ["route@example.com"],
          subject: "Archived receipt",
          preview: "Receipt archived.",
          cardPreview: "Receipt archived.",
          cardContentFlags: [],
          triage: makeTriage({
            disposition: "archived",
            summary: "Archived receipt",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: true,
        },
        {
          id: "message-trash",
          provider: "gmail",
          fromEmail: "old@example.com",
          sender: "Old <old@example.com>",
          recipients: ["route@example.com"],
          subject: "Deleted receipt",
          preview: "Receipt deleted.",
          cardPreview: "Receipt deleted.",
          cardContentFlags: [],
          triage: makeTriage({
            disposition: "trash",
            summary: "Deleted receipt",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: true,
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await user.click(screen.getByRole("button", { name: "Archived" }));
    expect(actionLabelsForSubject("Archived receipt")).toEqual([
      "Return to review",
      "Mark",
      "More",
    ]);
    expect(markLabelsForSubject("Archived receipt")).toEqual([
      "Mark as read",
      "Flag",
    ]);
    expect(moreLabelsForSubject("Archived receipt")).toEqual([
      "Mute",
      "Start project from email",
      "Make a rule from this email",
      "Triage details",
      "Delete",
    ]);
    expect(screen.queryByText("Adjust status")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Mailbox view: Inbox" }));
    await user.click(screen.getByRole("button", { name: "Trash" }));
    await user.click(await screen.findByRole("option", { name: /Deleted receipt/ }));
    expect(actionLabelsForSubject("Deleted receipt")).toEqual([
      "Return to review",
      "Mark",
      "More",
    ]);
    expect(markLabelsForSubject("Deleted receipt")).toEqual([
      "Mark as read",
      "Flag",
    ]);
    expect(moreLabelsForSubject("Deleted receipt")).toEqual([
      "Start project from email",
      "Make a rule from this email",
      "Triage details",
      "Delete forever",
    ]);
  });

  it("updates available actions when the triage label changes", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/email/labels")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url.includes("/commands")) {
        return Promise.resolve(
          new Response(JSON.stringify({ message: {} }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url.includes("/api/email/messages?")) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: "offline" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-admin",
          provider: "gmail",
          fromEmail: "support@resend.com",
          sender: "Resend <support@resend.com>",
          recipients: ["route@example.com"],
          subject: "Domain verification failing",
          preview: "DNS looks ok.",
          cardPreview: "DNS looks ok.",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "review",
            summary: "Domain verification failing",
            suggestedAction: "Review when you have context.",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
          isUnread: true,
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await user.click(getQueueButton("For review"));
    const actions = screen.getByLabelText(
      "Actions for Domain verification failing",
    );
    expect(actionLabelsForSubject("Domain verification failing")).toEqual([
      "Mark", "More",
    ]);
    expect(
      within(actions).queryByRole("button", { name: "Open message" }),
    ).not.toBeInTheDocument();
    await expectDirectReplyComposer(user, "Domain verification failing");
    expect(moveLabelsForSubject("Domain verification failing")).toEqual([
      "FYI",
      "Archived",
    ]);
    expect(moreLabelsForSubject("Domain verification failing")).toEqual([
      "Mute",
      "Start project from email",
      "Make a rule from this email",
      "Don't mark mail like this as For review",
      "Triage details",
      "Mark as spam",
      "Delete",
    ]);
    await user.click(within(actions).getByRole("button", { name: "More" }));
    expect(within(actions).getByRole("menuitem", { name: "Mark as spam" })).toHaveClass("om-button-danger");
    const deleteAction = within(actions).getByRole("menuitem", { name: "Delete" });
    expect(deleteAction).toHaveClass("om-button-danger");
    expect(deleteAction).toHaveAttribute("title", "Moves this email to Trash.");
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Local only")).not.toBeInTheDocument();

    const moveMenu = within(actions).getByRole("button", { name: "More" });
    await user.click(moveMenu);
    await user.click(menuItemByText(actions, "FYI"));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/email/messages/message-admin/commands",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"command":"mark_fyi"'),
      }),
    );
    expect(
      await screen.findByText("Conversation status updated."),
    ).toBeInTheDocument();
  });

  it("removes a rejected off-page draft from the conversation preview without refresh", async () => {
    const user = userEvent.setup();
    const message = inboxListMessage("reader-draft-message", "Reader draft refresh", "suggestions");
    const draft: PendingEmailDraft = {
      id: "reader-draft", provider: "gmail", fromEmail: "sender@example.com",
      toEmail: "sender@example.com", subject: message.subject, summary: "Reply",
      suggestedReply: "Synthetic reader draft.", actionItems: [], state: "draft",
      attachments: [], receivedAt: message.receivedAt, updatedAt: message.receivedAt,
    };
    const inbound = { id: message.id, kind: "inbound" as const, fromLabel: message.sender,
      fromEmail: message.fromEmail, toEmails: message.recipients, subject: message.subject,
      bodyText: "Original inbound message.", occurredAt: message.receivedAt };
    const unsent = { ...inbound, id: draft.id, kind: "draft" as const,
      state: "draft" as const, bodyText: draft.suggestedReply };
    const sent = { ...inbound, id: "reader-sent-history", kind: "sent" as const,
      state: "sent" as const, bodyText: "Preserved sent history." };
    const detail: InboxMessageDetail = { ...message, drafts: [draft], bodyText: inbound.bodyText,
      hasBlockedRemoteImages: false, blockedRemoteImageCount: 0,
      thread: [inbound, sent, unsent], conversation: { messages: [
        { ...inbound, source: "stored" }, { ...sent, source: "stored" },
        { ...unsent, source: "draft" },
      ] } };
    navigationMocks.searchParams = new URLSearchParams(`message=${message.id}`);
    window.history.replaceState(null, "", `/inbox?message=${message.id}`);
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `/api/email/messages/${message.id}`) return Promise.resolve(Response.json({ message: detail }));
      if (url.includes("/api/email/labels")) return Promise.resolve(Response.json({ labels: [] }));
      return Promise.resolve(Response.json({ messages: [], counts: emptyInboxCounts(), unreadCounts: emptyInboxCounts() }));
    }));
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace,
      rejectPendingEmailDraft: vi.fn().mockResolvedValue(true),
    }), <InboxRouteSurface />);
    await screen.findByLabelText("Reply draft for Reader draft refresh");
    expect(screen.getAllByText(/Unsent draft/).length).toBeGreaterThan(0);
    await user.clear(screen.getByLabelText("Reply draft for Reader draft refresh"));
    await user.type(screen.getByLabelText("Reply draft for Reader draft refresh"), "Updated reader preview.");
    expect((await screen.findAllByRole("button", { name: /Unsent draft.*Updated reader preview\./ })).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: /^Reject$/ }));
    await waitFor(() => expect(screen.queryByLabelText("Reply draft for Reader draft refresh")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryAllByText(/Unsent draft/)).toHaveLength(0));
    const cached = readClientResource<InboxMessageDetail>("user-1", `email-message-detail:${message.id}`);
    expect(cached?.thread.map(item => item.id)).toEqual([message.id, sent.id]);
    expect(cached?.conversation?.messages.map(item => item.id)).toEqual([message.id, sent.id]);
  });
  it.each([false, true])("merges a saved manual draft into Inbox state immediately (off-page: %s)", async (offPage) => {
    const user = userEvent.setup();
    const updateWorkspaceState = vi.fn();
    const draft: PendingEmailDraft = {
      id: "draft-manual",
      provider: "gmail",
      fromEmail: "sender@example.com",
      toEmail: "sender@example.com",
      subject: "Manual reply needed",
      summary: "Manual reply",
      suggestedReply: "Manual reply text.",
      actionItems: ["Review and send the manual reply."],
      state: "draft",
      attachments: [],
      receivedAt: "2026-06-17T00:00:00.000Z",
      updatedAt: "2026-06-17T00:01:00.000Z",
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected", email: "owner@example.com" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailDraftingPreferences: {
        closingPhrase: "Best",
        signatureName: "Wen",
        tone: "professional",
        fontFamily: "system",
        fontSizePx: 14,
      },
      emailDrafts: [],
      emailMessages: [
        {
          id: "message-manual",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com", "owner@example.com"],
          cc: ["cc@example.com"],
          subject: "Manual reply needed",
          preview: "Can you answer?",
          cardPreview: "Can you answer?",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "high",
            summary: "Can you answer?",
            suggestedAction: "Draft or send a reply.",
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-17T00:00:00.000Z",
        },
      ],
    };
    const sourceMessage = workspace.emailMessages[0];
    if (offPage) {
      navigationMocks.searchParams = new URLSearchParams("message=message-manual");
      window.history.replaceState(null, "", "/inbox?message=message-manual");
      workspace.emailMessages = [];
    }
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (offPage && url === "/api/email/messages/message-manual") {
          return Promise.resolve(Response.json({ message: {
            ...inboxListMessage("message-manual", "Manual reply needed", "suggestions"),
            ...sourceMessage,
            bodyText: "Can you answer?",
            thread: [],
          } }));
        }
        if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
          return Promise.resolve(Response.json({ messages: offPage ? [] : [{ ...inboxListMessage("message-manual", "Manual reply needed", "suggestions"), ...sourceMessage }], counts: emptyInboxCounts(), unreadCounts: emptyInboxCounts() }));
        }
        if (url === "/api/email/drafts?mailbox=drafts") {
          return Promise.resolve(Response.json({ drafts: [draft] }));
        }
        if (url === "/api/email/drafts/draft-manual") {
          return Promise.resolve(Response.json({ draft: { ...draft, suggestedReply: "Mailbox edited reply." } }));
        }
        if (url.includes("/api/email/labels")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        if (url.startsWith("/api/email/compose-context")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                recipients: url.includes("q=known")
                  ? [
                      {
                        email: "known@example.com",
                        displayName: "Known Contact",
                      },
                    ]
                  : [],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, draft }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }),
    );
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      updateWorkspaceState,
      rejectPendingEmailDraft: vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true),
      savePendingEmailDraft: vi.fn().mockResolvedValue(false),
      generateDraftForEmailMessage: vi.fn().mockResolvedValue({
        ok: false,
        reason: "unavailable",
        message: "Drafting runtime failed.",
      }),
    });

    renderWithManagerValue(manager, <InboxRouteSurface />);

    await screen.findByLabelText("Actions for Manual reply needed");
    const replyActions = responseActions();
    await user.click(within(replyActions).getByRole("button", { name: "Reply" }));
    expect(screen.getByLabelText("Reply subject")).toHaveValue(
      "Re: Manual reply needed",
    );
    expect(
      screen.getByRole("radio", { name: "Reply all" }),
    ).not.toBeChecked();
    expect(screen.getByRole("radio", { name: "Reply" })).toBeChecked();
    const senderRecipient = screen
      .getByText("Sender")
      .closest(".om-recipient-chip");
    expect(senderRecipient).toHaveAttribute(
      "title",
      "Sender <sender@example.com>",
    );
    const toControl = senderRecipient?.closest(".om-recipient-control");
    expect(toControl).toBeTruthy();
    await user.click(toControl as HTMLElement);
    expect(senderRecipient).toBeInTheDocument();
    const toInput = screen.getByRole("combobox", { name: "To" });
    expect(toInput).toHaveFocus();
    await user.type(toInput, "known");
    await user.click(
      await screen.findByRole("option", { name: /Known Contact/i }),
    );
    const knownRecipient = screen
      .getByTitle("Known Contact <known@example.com>")
      .closest(".om-recipient-chip");
    expect(knownRecipient).toBeInTheDocument();
    await user.click(
      within(knownRecipient as HTMLElement).getByRole("button", {
        name: "Remove Known Contact",
      }),
    );
    expect(
      screen.queryByTitle("Known Contact <known@example.com>"),
    ).not.toBeInTheDocument();
    await user.type(toInput, "known{Enter}");
    expect(
      screen.getByTitle("Known Contact <known@example.com>"),
    ).toBeInTheDocument();
    await user.paste('other@example.com third@example.com\n"Last, First" <fourth@example.com>');
    expect(screen.getByRole("button", { name: "Remove other@example.com" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove third@example.com" })).toBeInTheDocument();
    expect(screen.getByTitle("Last, First <fourth@example.com>")).toHaveTextContent("Last, First");
    await user.click(screen.getByRole("button", { name: "Remove third@example.com" }));
    await user.click(screen.getByRole("button", { name: "Cc" }));
    expect(screen.getByRole("combobox", { name: "Cc" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cc" }));
    expect(screen.queryByRole("combobox", { name: "Cc" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cc" }));
    await user.type(
      screen.getByRole("combobox", { name: "Cc" }),
      "manual.cc@example.com{Enter}",
    );
    await user.click(screen.getByRole("button", { name: "Cc (1)" }));
    expect(screen.queryByRole("combobox", { name: "Cc" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cc (1)" }));
    expect(screen.getByText("manual.cc@example.com")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Bcc" }));
    await user.type(
      screen.getByRole("combobox", { name: "Bcc" }),
      "manual.bcc@example.com{Enter}",
    );
    await user.click(screen.getByRole("button", { name: "Bcc (1)" }));
    expect(screen.queryByRole("combobox", { name: "Bcc" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Bcc (1)" }));
    const bccChip = screen
      .getByText("manual.bcc@example.com")
      .closest(".om-recipient-chip");
    expect(bccChip).toHaveAttribute("title", "manual.bcc@example.com");
    await user.click(
      within(bccChip as HTMLElement).getByRole("button", {
        name: "Remove manual.bcc@example.com",
      }),
    );
    expect(
      screen.queryByText("manual.bcc@example.com"),
    ).not.toBeInTheDocument();
    await user.type(
      screen.getByRole("combobox", { name: "Bcc" }),
      "manual.bcc@example.com{Enter}",
    );
    // The composer mode switch replaced the Reply all checkbox; manual Cc/Bcc survive switching.
    await user.click(screen.getByRole("radio", { name: "Reply all" }));
    expect(screen.getByTitle("cc@example.com")).toBeInTheDocument();
    expect(screen.queryByText("owner@example.com")).not.toBeInTheDocument();
    expect(screen.getByText(/^Reply all goes to [0-9]+ (?:person|people)[.]$/)).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Reply" }));
    expect(screen.getByText("manual.cc@example.com")).toBeInTheDocument();
    expect(screen.getByText("manual.bcc@example.com")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Reply all" }));
    await user.click(screen.getByText("Signature", { selector: "summary" }));
    const replySignatureClosing = screen.getByLabelText(
      "Reply signature closing phrase",
    );
    const replySignatureName = screen.getByLabelText("Reply signature name");
    expect(replySignatureClosing).toHaveValue("Best");
    expect(replySignatureName).toHaveValue("Wen");
    await user.clear(replySignatureClosing);
    await user.type(replySignatureClosing, "Warmly");
    await user.clear(replySignatureName);
    await user.type(replySignatureName, "Wen");
    await user.type(
      screen.getByLabelText("Manual reply for Manual reply needed"),
      "Manual reply text.",
    );
    await user.click(screen.getByRole("button", { name: "Save draft" }));

    expect(fetch).toHaveBeenCalledWith(
      "/api/email/messages/message-manual/manual-draft",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          suggestedReply: "Manual reply text.",
          subject: "Re: Manual reply needed",
          toEmails: ["sender@example.com", "known@example.com", "other@example.com", "fourth@example.com"],
          ccEmails: ["cc@example.com", "manual.cc@example.com"],
          bccEmails: ["manual.bcc@example.com"],
          replyMode: "reply_all",
          composeSignature: { closingPhrase: "Warmly", signatureName: "Wen" },
        }),
      }),
    );
    expect(await screen.findByDisplayValue("Manual reply text.")).toBeInTheDocument();
    await waitFor(() => expect(updateWorkspaceState).toHaveBeenCalledTimes(1));
    const updater = updateWorkspaceState.mock.calls[0]?.[0] as (
      current: Workspace,
    ) => Workspace;
    const next = updater(workspace);
    expect(next.emailDrafts[0]).toMatchObject({
      id: "draft-manual",
      suggestedReply: "Manual reply text.",
    });
    expect(offPage ? next.emailDrafts : next.emailMessages[0].drafts).toEqual([
      expect.objectContaining({ id: "draft-manual" }),
    ]);
    // Saving in Drafts must also update the source email's inline preview.
    await user.click(screen.getByRole("button", { name: "Mailbox view: Inbox" }));
    await user.click(screen.getByRole("button", { name: "Drafts" }));
    await user.click(await screen.findByRole("button", { name: /sender@example.com.*Manual reply needed/ }));
    await user.clear(screen.getByLabelText("Message"));
    await user.type(screen.getByLabelText("Message"), "Mailbox edited reply.");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Edit draft" })).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Mailbox view: Drafts" }));
    await user.click(screen.getByRole("button", { name: "Inbox" }));
    if (offPage) {
      act(() => navigateClient("/inbox?message=message-manual"));
    } else {
      await user.click(await screen.findByRole("option", { name: /Manual reply needed/ }));
    }
    await screen.findByLabelText("Reply draft for Manual reply needed");
    expect(screen.getByLabelText("Reply draft for Manual reply needed")).toHaveValue("Mailbox edited reply.");
    const inlineDraft = screen.getByLabelText("Reply draft for Manual reply needed");
    await user.clear(inlineDraft);
    await user.type(inlineDraft, "Updated inline reply.");
    expect(inlineDraft).toHaveValue("Updated inline reply.");
    await user.click(screen.getByRole("button", { name: /^Save$/ }));
    expect(inlineDraft).toHaveValue("Updated inline reply.");
    await user.click(screen.getByRole("button", { name: /^Reject$/ }));
    expect(inlineDraft).toHaveValue("Updated inline reply.");
    if (offPage) {
      expect(readClientResource<InboxMessageDetail>(manager.userId, "email-message-detail:message-manual")?.drafts?.[0].suggestedReply).toBe("Updated inline reply.");
    }
    await user.click(screen.getByRole("button", { name: /^Reject$/ }));
    await waitFor(() => expect(screen.queryByLabelText("Reply draft for Manual reply needed")).not.toBeInTheDocument());
  }, 15_000);

  it("sends a forward immediately and leaves Forward available", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailDraftingPreferences: {
        closingPhrase: "Best",
        signatureName: "Wen",
        tone: "professional",
        fontFamily: "system",
        fontSizePx: 14,
      },
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-forward-now",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          subject: "Forward this now",
          preview: "Please send this on.",
          cardPreview: "Please send this on.",
          cardContentFlags: [],
          triage: makeTriage({ queue: "needs_reply", priority: "high" }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-08-10T00:00:00.000Z",
        },
      ],
    };
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels")) return Promise.resolve(Response.json({ labels: [] }));
      if (url === "/api/email/revise") return Promise.resolve(Response.json({ revision: "Please review this." }));
      if (url === "/api/email/messages/message-forward-now/forward") {
        const body = JSON.parse(String(init?.body));
        if (body.saveDraft) return Promise.resolve(Response.json({ draft: {
          id: "forward-now-draft", messageId: "message-forward-now", draftKind: "forward", provider: "gmail",
          state: "draft", fromEmail: "owner@example.com", toEmail: body.toEmails[0] ?? "",
          toEmails: body.toEmails, ccEmails: body.ccEmails, bccEmails: body.bccEmails,
          subject: "Fwd: Forward this now", summary: "Forward message", attachments: [], actionItems: [],
          suggestedReply: body.note + "\n\n---------- Forwarded message ---------\nFrom: Sender\n\nPlease send this on.",
          composeSignature: body.composeSignature, updatedAt: "2026-08-10T00:01:00.000Z",
        } }));
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const patchWorkspaceSettings = vi.fn().mockResolvedValue(undefined);
    const sendPendingEmailDraft = vi.fn().mockResolvedValue(true);
    renderWithManagerValue(
      makeManagerValue({
        workspace,
        loadedWorkspace: workspace,
        patchWorkspaceSettings,
        sendPendingEmailDraft,
      }),
      <InboxRouteSurface />,
    );

    await user.click(within(responseActions()).getByRole("button", { name: "Forward" }));
    expect(screen.getByLabelText("Forward subject")).toHaveValue(
      "Fwd: Forward this now",
    );
    expect(screen.getByLabelText("Forwarded email content")).toHaveTextContent(
      "Please send this on.",
    );
    await user.click(screen.getByText("Signature", { selector: "summary" }));
    const signatureClosing = screen.getByLabelText("Signature closing phrase");
    const signatureName = screen.getByLabelText("Signature name");
    expect(signatureClosing).toHaveValue("Best");
    expect(signatureName).toHaveValue("Wen");
    await user.clear(signatureClosing);
    await user.type(signatureClosing, "Warmly");
    await user.clear(signatureName);
    await user.type(signatureName, "Wen");
    await user.click(screen.getByRole("button", { name: "Save as default" }));
    expect(patchWorkspaceSettings).toHaveBeenCalledWith({
      emailDraftingPreferences: expect.objectContaining({
        closingPhrase: "Best",
        signatureName: "Wen",
        languageOverrides: expect.objectContaining({
          en: { closingPhrase: "Warmly", signatureName: "Wen" },
        }),
      }),
    });
    expect(
      await screen.findByText("Signature saved as default."),
    ).toBeInTheDocument();
    await user.type(
      screen.getByLabelText("Forward to"),
      "recipient@example.com,",
    );
    await user.type(
      screen.getByLabelText("Forward to"),
      "second@example.com,",
    );
    await user.click(screen.getByRole("button", { name: "Cc" }));
    await user.type(screen.getByLabelText("Cc"), "copy@example.com,");
    await user.click(screen.getByRole("button", { name: "Bcc" }));
    await user.type(screen.getByLabelText("Bcc"), "private@example.com,");
    await user.type(
      screen.getByLabelText("Message (optional)"),
      "Updatesr review.",
    );
    await user.click(screen.getByRole("button", { name: "Revise with Mina" }));
    await user.click(await screen.findByRole("button", { name: "Use revision" }));
    expect(screen.getByLabelText("Message (optional)")).toHaveValue("Please review this.");
    expect(fetchMock).toHaveBeenCalledWith("/api/email/revise", expect.objectContaining({
      body: JSON.stringify({ text: "Updatesr review." }),
    }));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByText("Draft saved.")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Forward composer" })).not.toBeInTheDocument();
    await user.click(within(responseActions()).getByRole("button", { name: "Open forward draft" }));
    expect(screen.getByLabelText("Message (optional)")).toHaveValue("Please review this.");
    await user.click(within(screen.getByRole("group", { name: "Forward composer" })).getByRole("button", { name: /^Send$/ }));

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/email/messages/message-forward-now/forward",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          toEmails: ["recipient@example.com", "second@example.com"],
          ccEmails: ["copy@example.com"],
          bccEmails: ["private@example.com"],
          note: "Please review this.",
          composeSignature: { closingPhrase: "Warmly", signatureName: "Wen" },
          expectedUpdatedAt: "2026-08-10T00:01:00.000Z",
          saveDraft: true,
        }),
      }),
    );
    expect(await screen.findByText("Forward sent.")).toBeInTheDocument();
    expect(sendPendingEmailDraft).toHaveBeenCalledWith("forward-now-draft", expect.objectContaining({
      expectedUpdatedAt: "2026-08-10T00:01:00.000Z",
      suggestedReply: expect.stringContaining("Please review this.\n\n---------- Forwarded message ---------"),
    }));
    expect(within(responseActions()).getByRole("button", { name: "Forward" })).toBeInTheDocument();
  });

  it("keeps a legacy unsent forward visible and recoverable on its source email", () => {
    const draft: PendingEmailDraft = {
      id: "draft-forward",
      provider: "gmail",
      draftKind: "forward",
      fromEmail: "creator@gmail.com",
      toEmail: "recipient@example.com",
      subject: "Fwd: Application procedure",
      summary: "Forward message",
      suggestedReply:
        "Updatesr review.\n\n---------- Forwarded message ---------",
      actionItems: [
        "Review recipients, optional note, and forwarded content before sending.",
      ],
      state: "draft",
      attachments: [],
      receivedAt: "2026-08-10T00:00:00.000Z",
      updatedAt: "2026-08-10T00:01:00.000Z",
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-legacy-forward",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          subject: "Application procedure",
          preview: "Please review.",
          cardPreview: "Please review.",
          cardContentFlags: [],
          triage: makeTriage({ queue: "needs_reply", priority: "high" }),
          verificationMatched: false,
          drafts: [
            draft,
            {
              ...draft,
              id: "draft-reply",
              draftKind: "reply",
              toEmail: "sender@example.com",
              subject: "Re: Application procedure",
              summary: "Reply draft",
              suggestedReply:
                "Thank you. I will review the application procedure.",
              actionItems: ["Review and send the reply."],
            },
          ],
          attachments: [],
          receivedAt: "2026-08-10T00:00:00.000Z",
        },
      ],
    };

    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect(screen.getByText("Forward draft.")).toBeInTheDocument();
    expect(actionLabelsForSubject("Application procedure")).toEqual(
      expect.arrayContaining(["Open reply draft", "Open forward draft"]),
    );
    expect(
      screen.getByLabelText("Forward message for Fwd: Application procedure"),
    ).toBeEnabled();
    expect(
      screen.getByLabelText("Reply draft for Re: Application procedure"),
    ).toBeEnabled();
    expect(screen.getByRole("button", { name: "Send now" })).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Approve & send" }),
    ).toBeEnabled();
    expect(screen.getByRole("button", { name: "Discard" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
  });

  it("regenerates a reply draft from revision feedback without sending it", async () => {
    const user = userEvent.setup();
    const generateDraftForEmailMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({
        ok: false,
        reason: "unavailable",
        message: "Drafting runtime failed.",
      });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ draft: { updatedAt: "revision-saved" } }), { status: 200 }));
    const sendPendingEmailDraft = vi.fn();
    const draft: PendingEmailDraft = {
      id: "draft-revision",
      provider: "gmail",
      draftKind: "reply",
      fromEmail: "creator@gmail.com",
      toEmail: "sender@example.com",
      subject: "Re: Application procedure",
      summary: "Reply draft",
      suggestedReply: "Hi Sender,\n\nThank you for the message.",
      actionItems: [],
      state: "draft",
      attachments: [],
      receivedAt: "2026-08-10T00:00:00.000Z",
      updatedAt: "2026-08-10T00:01:00.000Z",
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailMessages: [
        {
          id: "message-revision",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          subject: "Application procedure",
          preview: "Please review.",
          cardPreview: "Please review.",
          cardContentFlags: [],
          triage: makeTriage({ queue: "needs_reply", priority: "high" }),
          verificationMatched: false,
          drafts: [draft],
          attachments: [],
          receivedAt: "2026-08-10T00:00:00.000Z",
        },
      ],
    };

    renderWithManagerValue(
      makeManagerValue({
        workspace,
        loadedWorkspace: workspace,
        generateDraftForEmailMessage,
        sendPendingEmailDraft,
      }),
      <InboxRouteSurface />,
    );

    const card = screen
      .getByLabelText("Reply draft for Re: Application procedure")
      .closest(".email-draft-card");
    expect(card).toBeTruthy();
    expect(
      within((card as HTMLElement).querySelector(".mutation-actions") as HTMLElement).getAllByRole("button").map(
        (button) => button.textContent?.replace(/\s+/g, " ").trim(),
      ),
    ).toEqual(["Save", "Approve & send", "Request changes", "Reject"]);

    await user.click(
      within(card as HTMLElement).getByRole("button", {
        name: "Request changes",
      }),
    );
    await user.type(
      screen.getByLabelText("Revision feedback for Re: Application procedure"),
      "Make the tone warmer.",
    );
    await user.click(screen.getByRole("button", { name: "Regenerate draft" }));

    await waitFor(() =>
      expect(generateDraftForEmailMessage).toHaveBeenCalledWith(
        "message-revision",
        "",
        undefined,
        {
          currentDraft: "Hi Sender,\n\nThank you for the message.",
          feedback: "Make the tone warmer.",
          expectedUpdatedAt: "revision-saved",
        },
      ),
    );
    expect(screen.getByRole("button", { name: "Approve & send" })).toBeEnabled();

    await user.click(
      within(card as HTMLElement).getByRole("button", {
        name: "Request changes",
      }),
    );
    const retryFeedback = screen.getByLabelText(
      "Revision feedback for Re: Application procedure",
    );
    await user.type(retryFeedback, "Please try again.");
    await user.click(screen.getByRole("button", { name: "Regenerate draft" }));

    expect(await screen.findByText("Drafting runtime failed.")).toBeInTheDocument();
    expect(retryFeedback).toHaveValue("Please try again.");
    expect(sendPendingEmailDraft).not.toHaveBeenCalled();
  });

  it("renders terminal message drafts as non-editable if one reaches the Inbox card", async () => {
    const draft: PendingEmailDraft = {
      id: "draft-sent",
      provider: "gmail",
      fromEmail: "creator@gmail.com",
      toEmail: "sender@example.com",
      subject: "Already sent",
      summary: "Sent reply",
      suggestedReply: "Sent reply text.",
      actionItems: ["Already handled."],
      state: "sent",
      attachments: [],
      receivedAt: "2026-06-17T00:00:00.000Z",
      updatedAt: "2026-06-17T00:01:00.000Z",
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-sent",
          provider: "gmail",
          fromEmail: "sender@example.com",
          sender: "Sender <sender@example.com>",
          recipients: ["route@example.com"],
          subject: "Already sent",
          preview: "Thanks.",
          cardPreview: "Thanks.",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "high",
            summary: "Thanks.",
            suggestedAction: "Draft or send a reply.",
          }),
          verificationMatched: false,
          draft,
          attachments: [],
          receivedAt: "2026-06-17T00:00:00.000Z",
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(actionLabelsForSubject("Already sent")).toEqual([
      "Mark",
      "More",
    ]);
    // The compact layout keeps Snooze with the Mark items.
    expect(markLabelsForSubject("Already sent")).toEqual([
      "Mark as unread",
      "Flag",
      "Pin",
      "Snooze…",
    ]);
    expect(moreLabelsForSubject("Already sent")).toEqual([
      "Mute",
      "Start project from email",
      "Make a rule from this email",
      "Don't mark mail like this as Needs action",
      "Triage details",
    ]);
    expect(actionLabelsForSubject("Already sent")).not.toContain("Draft reply");
    expect(actionLabelsForSubject("Already sent")).not.toContain(
      "Draft with instructions",
    );
    expect(
      screen.getByLabelText("Reply draft for Already sent"),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Approve & send" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
  });

  it("opens the email wizard when the empty-state CTA is clicked", async () => {
    const user = userEvent.setup();
    const manager = makeManagerValue();
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await user.click(screen.getByRole("button", { name: "Connect a mail account" }));
    expect(manager.openEmailWizard).toHaveBeenCalled();
  });

  it("renders custom label chips and overflow count on inbox cards", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-labels",
          provider: "gmail",
          fromEmail: "brand@example.com",
          sender: "Brand <brand@example.com>",
          recipients: ["route@example.com"],
          subject: "Campaign proposal",
          preview: "Can we book a campaign?",
          cardPreview: "Can we book a campaign?",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "medium",
            summary: "Campaign proposal",
            labels: [
              {
                id: "label-brand",
                slug: "brand-deals",
                name: "Brand Deals",
                kind: "custom",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "auto",
                status: "active",
                createdBy: "user",
                isPinned: true,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
              {
                id: "label-clients",
                slug: "clients",
                name: "Clients",
                kind: "custom",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "auto",
                status: "active",
                createdBy: "user",
                isPinned: true,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
              {
                id: "label-press",
                slug: "press",
                name: "Press",
                kind: "custom",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "auto",
                status: "active",
                createdBy: "user",
                isPinned: false,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
              {
                id: "label-old",
                slug: "old",
                name: "Archived category",
                kind: "custom",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "auto",
                status: "archived",
                createdBy: "user",
                isPinned: true,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
            ],
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.getAllByText("Brand Deals").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Clients").length).toBeGreaterThan(0);
    expect(screen.getAllByText("+1 labels").length).toBeGreaterThan(0);
    expect(screen.queryByText("Archived category")).not.toBeInTheDocument();
  });

  it("selecting a pinned category updates browser history without a Next route request", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (
            url === "/api/email/labels/label-clients" &&
            init?.method === "PATCH"
          ) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  label: {
                    id: "label-clients",
                    slug: "clients",
                    name: "Clients",
                    kind: "custom",
                    description: "",
                    routingInstructions: "",
                    counterexamples: "",
                    applicationMode: "auto",
                    status: "active",
                    createdBy: "user",
                    isPinned: true,
                    isHidden: false,
                    showInUnfilteredInbox: true,
                  },
                }),
                { status: 200 },
              ),
            );
          }
          if (url.startsWith("/api/email/labels/counts")) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  labels: [
                    {
                      id: "label-brand",
                      slug: "brand-deals",
                      name: "Brand Deals",
                      kind: "custom",
                      description: "",
                      routingInstructions: "",
                      counterexamples: "",
                      applicationMode: "auto",
                      status: "active",
                      createdBy: "user",
                      isPinned: true,
                      isHidden: false,
                      showInUnfilteredInbox: true,
                      counts: labelCounts({
                        inbox: 5,
                        unread: 2,
                        actionableUnread: 2,
                        done: 1,
                        suggestions: 2,
                      }),
                    },
                  ],
                }),
                { status: 200 },
              ),
            );
          }
          if (url === "/api/email/labels/label-clients") {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  label: {
                    id: "label-clients",
                    slug: "clients",
                    name: "Clients",
                    kind: "custom",
                    description: "",
                    routingInstructions: "",
                    counterexamples: "",
                    applicationMode: "auto",
                    status: "active",
                    createdBy: "user",
                    isPinned: true,
                    isHidden: false,
                    showInUnfilteredInbox: true,
                  },
                }),
                { status: 200 },
              ),
            );
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [],
                counts: {
                  suggestions: 0,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
              }),
              { status: 200 },
            ),
          );
        }),
    );

    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Brand Deals/i }),
      ).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Brand Deals/i }));
    await waitFor(() => {
      expect(`${window.location.pathname}${window.location.search}`).toBe(
        "/inbox?category=brand-deals",
      );
    });
    expect(navigationMocks.replace).not.toHaveBeenCalled();
  });

  it("selects multiple mail statuses while retaining the customized-category union", async () => {
    const user = userEvent.setup();
    const counts = {
      suggestions: 2,
      important: 2,
      waiting: 2,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              labels: [
                {
                  id: "label-hollin",
                  slug: "hollin",
                  name: "Hollin",
                  kind: "custom",
                  description: "",
                  routingInstructions: "",
                  counterexamples: "",
                  applicationMode: "auto",
                  status: "active",
                  createdBy: "user",
                  isPinned: true,
                  isHidden: false,
                  showInUnfilteredInbox: true,
                  counts: labelCounts({
                    inbox: 3,
                    unread: 3,
                    actionableUnread: 3,
                    suggestions: 1,
                    important: 1,
                    waiting: 1,
                  }),
                },
                {
                  id: "label-urbanism",
                  slug: "urbanism",
                  name: "Urbanism",
                  kind: "custom",
                  description: "",
                  routingInstructions: "",
                  counterexamples: "",
                  applicationMode: "auto",
                  status: "active",
                  createdBy: "user",
                  isPinned: true,
                  isHidden: false,
                  showInUnfilteredInbox: true,
                  counts: labelCounts({
                    inbox: 3,
                    unread: 3,
                    actionableUnread: 3,
                    suggestions: 1,
                    important: 1,
                    waiting: 1,
                  }),
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            messages: [],
            counts,
            unreadCounts: counts,
            hasPinned: false,
            hasUnpinned: false,
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailMessages: [],
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    const workflowRail = processingQueues();
    const important = within(workflowRail).getByRole("button", {
      name: /^For review/,
    });
    const waiting = within(workflowRail).getByRole("button", {
      name: /^FYI/,
    });
    expect(important).toHaveAttribute("aria-pressed", "false");
    expect(waiting).toHaveAttribute("aria-pressed", "false");

    await user.click(important);
    await user.click(getQueueButton("FYI"));
    await user.click(await screen.findByRole("button", { name: /^Hollin/ }));
    await user.click(screen.getByRole("button", { name: /^Urbanism/ }));

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).getAll("workflow")).toEqual(["important", "fyi"]);
      expect(new URLSearchParams(window.location.search).getAll("category")).toEqual(["hollin","urbanism"]);
    });
    expect(important).toHaveAttribute("aria-pressed", "true");
    expect(waiting).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.queryByRole("button", { name: /Category:/ }),
    ).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([input]) => {
        const url = new URL(String(input), "http://localhost");
        return (
          url.pathname === "/api/email/messages" &&
          url.searchParams.get("inbox") === "true" &&
          url.searchParams.getAll("workflow").join(",") ===
            "important,fyi" &&
          url.searchParams.getAll("category").join(",") === "hollin,urbanism"
        );
      }),
    ).toBe(true);

    await user.click(getQueueButton("For review"));
    await waitFor(()=>expect(new URLSearchParams(window.location.search).getAll("workflow")).toEqual(["fyi"]));
    expect(getQueueButton("For review")).toHaveAttribute("aria-pressed","mixed");
  });

  it("keeps list Sort and advanced Priority separate and clears stale action URLs", async () => {
    const user = userEvent.setup();
    navigationMocks.searchParams = new URLSearchParams(
      "action=reply&q=contract&priority=high&flag=risk&category=brand-deals&sort=priority",
    );
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              labels: [
                {
                  id: "label-brand",
                  slug: "brand-deals",
                  name: "Brand Deals",
                  kind: "custom",
                  description: "",
                  routingInstructions: "",
                  counterexamples: "",
                  applicationMode: "auto",
                  status: "active",
                  createdBy: "user",
                  isPinned: true,
                  isHidden: false,
                  showInUnfilteredInbox: true,
                  counts: labelCounts({
                    inbox: 5,
                    unread: 2,
                    actionableUnread: 2,
                    done: 1,
                    suggestions: 2,
                  }),
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            messages: [],
            counts: {
              suggestions: 0,
              important: 0,
              waiting: 0,
              fyi: 0,
              done: 0,
              spam: 0,
              trash: 0,
            },
            unreadCounts: {
              suggestions: 0,
              important: 0,
              waiting: 0,
              fyi: 0,
              done: 0,
              spam: 0,
              trash: 0,
            },
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await waitFor(() => {
      expect(currentHref()).toBe(
        "/inbox?category=brand-deals&priority=high&flag=risk&q=contract&sort=priority",
      );
    });
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("sort=priority"),
        ),
      ).toBe(true);
    });
    expect(screen.getByRole("combobox", { name: "Sort" })).toHaveValue("priority");
    await user.click(filterTrigger());
    const advanced = screen.getByRole("dialog", { name: "Advanced search" });
    expect(within(advanced).getByLabelText("Priority")).toHaveValue("high");
    expect(within(advanced).queryByRole("combobox", { name: "Sort" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Filter")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Category: Brand Deals/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Sort: Priority first/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Priority: High/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Clear signal filter: Risk/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Clear search" }),
    ).toBeInTheDocument();

    const quickFilters = screen.getByLabelText("Quick Inbox filters");
    const flaggedFilter = within(quickFilters).getByRole("button", {
      name: "Flagged",
    });
    const unreadFilter = within(quickFilters).getByRole("button", {
      name: "Unread",
    });
    expect(flaggedFilter).toHaveAttribute("aria-pressed", "false");
    expect(unreadFilter).toHaveAttribute("aria-pressed", "false");

    await user.click(flaggedFilter);
    await waitFor(() => {
      expect(currentHref()).toContain("flagged=true");
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("flagged=true"),
        ),
      ).toBe(true);
    });
    expect(flaggedFilter).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    await waitFor(() => {
      expect(currentHref()).toBe("/inbox?category=brand-deals&priority=high&flag=risk&flagged=true&sort=priority");
    });
  });

  it("does not show Clear or active chips when only priority sort is active", async () => {
    navigationMocks.searchParams = new URLSearchParams("sort=priority");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            messages: [],
            counts: {
              suggestions: 0,
              important: 0,
              waiting: 0,
              fyi: 0,
              done: 0,
              spam: 0,
              trash: 0,
            },
            unreadCounts: {
              suggestions: 0,
              important: 0,
              waiting: 0,
              fyi: 0,
              done: 0,
              spam: 0,
              trash: 0,
            },
          }),
          { status: 200 },
        ),
      ),
    );

    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(await screen.findByRole("combobox", { name: "Sort" })).toHaveValue("priority");
    expect(
      screen.queryByRole("button", { name: "Clear" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Active filters")).not.toBeInTheDocument();
  });

  it("renders a shared cached Inbox page on remount without first-load loading text", async () => {
    navigationMocks.searchParams = new URLSearchParams("workflow=suggestions&workflow=important");
    window.history.replaceState(null, "", "/inbox?workflow=suggestions&workflow=important");
    const counts = {
      suggestions: 1,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    setCachedInboxPage(
      "user-1",
      {
        category: [],
        flag: "all",
        flagged: false,
        unread: false,
        priority: "all",
        q: "",
        sort: "newest", conversations: true, includeOutgoing: true,
        workflows: ["suggestions", "important"],
      },
      {
        messages: [
          inboxListMessage("cached-1", "Cached suggestion", "suggestions"),
        ],
        counts,
        unreadCounts: counts,
        hasPinned: false,
        hasUnpinned: true,
        countsExact: true,
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [
                inboxListMessage("fresh-1", "Fresh suggestion", "suggestions"),
              ],
              counts,
              unreadCounts: counts,
            }),
            { status: 200 },
          ),
        );
      }),
    );

    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.queryByText("Loading Inbox...")).not.toBeInTheDocument();
    expect(screen.getAllByText("Cached suggestion").length).toBeGreaterThan(0);
  });

  it("uses existing exact counts when switching workflow views", async () => {
    const user = userEvent.setup();
    clearClientResourceCacheForUser("user-1");
  clearMailboxCacheForUser("user-1");
  clearInboxCacheForUser("user-1");
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const counts = {
      suggestions: 16,
      important: 249,
      waiting: 0,
      fyi: 2,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const staleWorkflowResponseCounts = { ...counts, suggestions: 17 };
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url.includes("workflow=important") && !url.includes("workflow=suggestions")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [
                inboxListMessage("important-1", "Important user", "important"),
              ],
              // A mismatched server can still return counts despite includeCounts=false.
              // Those must not replace the stable workflow-count snapshot.
              counts: staleWorkflowResponseCounts,
              unreadCounts: staleWorkflowResponseCounts,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            messages: [
              inboxListMessage("suggestion-1", "Suggested user", "suggestions"),
            ],
            counts,
            unreadCounts: counts,
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      (await screen.findAllByText("Suggested user")).length,
    ).toBeGreaterThan(0);
    await user.click(
      within(processingQueues()).getByRole(
        "button",
        { name: /For review/i },
      ),
    );

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) =>
            String(input).includes("workflow=important") &&
            String(input).includes("includeCounts=false"),
        ),
      ).toBe(true);
    });
    expect(
      (await screen.findAllByText("Important user")).length,
    ).toBeGreaterThan(0);
    const mailStatuses = processingQueues();
    expect(
      getQueueCount('Needs action', 16),
    ).toBeInTheDocument();
    expect(
      getQueueCount('For review', 249),
    ).toBeInTheDocument();
    expect(
      getQueueCount('FYI', 2),
    ).toBeInTheDocument();
  });

  it("refreshes the Suggestions unread badge when the Unread filter has no current matches", async () => {
    const user = userEvent.setup();
    clearClientResourceCacheForUser("user-1");
  clearMailboxCacheForUser("user-1");
  clearInboxCacheForUser("user-1");
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const staleUnreadCounts = {
      suggestions: 1,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const currentUnreadCounts = {
      suggestions: 0,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const readSuggestion = {
      ...inboxListMessage("suggestion-read", "Read suggestion", "suggestions"),
      isUnread: false,
    };
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url.includes("workflow=suggestions") && url.includes("unread=true")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [],
              counts: currentUnreadCounts,
              unreadCounts: currentUnreadCounts,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            messages: [readSuggestion],
            counts: staleUnreadCounts,
            unreadCounts: staleUnreadCounts,
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    const mailStatuses = processingQueues();
    await findQueueCount('Needs action', 1);
    await user.click(
      getQueueCount('Needs action', 1),
    );
    await user.click(
      within(screen.getByLabelText("Quick Inbox filters")).getByRole("button", {
        name: "Unread",
      }),
    );

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) =>
            String(input).includes("workflow=suggestions") &&
            String(input).includes("unread=true"),
        ),
      ).toBe(true);
    });
    expect(
      await findQueueCount('Needs action', 0),
    ).toBeInTheDocument();
    expect(screen.queryByText("Read suggestion")).not.toBeInTheDocument();
  });
  it("keeps workflow badges on one snapshot when cached workflow pages disagree", async () => {
    const user = userEvent.setup();
    const canonicalCounts = {
      suggestions: 86,
      important: 363,
      waiting: 0,
      fyi: 763,
      done: 0,
      spam: 177,
      trash: 0,
    };
    const staleFyiCounts = { ...canonicalCounts, fyi: 764 };
    const allQuery: InboxQuery = {
      category: [],
      flag: "all",
      flagged: false,
      unread: false,
      priority: "all",
      q: "",
      sort: "newest", conversations: true, includeOutgoing: true,
      workflows: ["suggestions", "important"],
    };
    const fyiQuery: InboxQuery = { ...allQuery, workflows: ["fyi"] };
    setCachedInboxPage("user-1", allQuery, {
      messages: [inboxListMessage("all-1", "All mail", "suggestions")],
      counts: canonicalCounts,
      unreadCounts: canonicalCounts,
      hasPinned: false,
      hasUnpinned: true,
      countsExact: true,
    });
    setCachedInboxPage("user-1", fyiQuery, {
      messages: [inboxListMessage("fyi-1", "Cached Updates", "fyi")],
      counts: staleFyiCounts,
      unreadCounts: staleFyiCounts,
      hasPinned: false,
      hasUnpinned: true,
      countsExact: true,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts"))
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        if (new URL(url, "http://localhost").searchParams.getAll("workflow").join(",") === "fyi")
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [inboxListMessage("fyi-1", "Cached Updates", "fyi")],
              }),
              { status: 200 },
            ),
          );
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [inboxListMessage("all-1", "All mail", "suggestions")],
              counts: canonicalCounts,
              unreadCounts: canonicalCounts,
            }),
            { status: 200 },
          ),
        );
      }),
    );
    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );
    const mailStatuses = processingQueues();
    await waitFor(() =>
      expect(
        getQueueCount('FYI', 763),
      ).toBeInTheDocument(),
    );
    await user.click(
      getQueueCount('FYI', 763),
    );
    await waitFor(() =>
      expect(screen.getAllByText("Cached Updates").length).toBeGreaterThan(0),
    );
    expect(
      getQueueCount('FYI', 763),
    ).toBeInTheDocument();
    await user.click(
      getQueueCount('FYI', 763),
    );
    const workflowBadges: Array<[string, number]> = [
      ["Needs action", canonicalCounts.suggestions],
      ["For review", canonicalCounts.important],
      ["FYI", canonicalCounts.fyi + canonicalCounts.waiting],
      ["Archived", canonicalCounts.done],
    ];
    await user.click(screen.getByRole("button", { name: "Reset mail status" }));
    for (const [label, count] of workflowBadges) {
      const button = getQueueCount(label,count);
      await user.click(button);
      await waitFor(() =>
        expect(button).toHaveAttribute("aria-pressed", "true"),
      );
      for (const [expectedLabel, expectedCount] of workflowBadges) {
        expect(
          getQueueCount(expectedLabel,expectedCount),
        ).toBeInTheDocument();
      }
      await user.click(screen.getByRole("button", { name: "Reset mail status" }));
      expect(getQueueButton(label)).toHaveAttribute("aria-pressed","false");
    }
  });

  it("requires exact counts when an exact cached workflow page has no canonical snapshot", async () => {
    navigationMocks.searchParams = new URLSearchParams("workflow=fyi");
    const staleCounts = {
      suggestions: 86,
      important: 363,
      waiting: 0,
      fyi: 764,
      done: 0,
      spam: 177,
      trash: 0,
    };
    const canonicalCounts = { ...staleCounts, fyi: 763 };
    const fyiQuery: InboxQuery = {
      category: [],
      flag: "all",
      flagged: false,
      unread: false,
      priority: "all",
      q: "",
      sort: "newest", conversations: true, includeOutgoing: true,
      workflows: ["fyi"],
    };
    setCachedInboxPage("user-1", fyiQuery, {
      messages: [inboxListMessage("fyi-1", "Cached Updates", "fyi")],
      counts: staleCounts,
      unreadCounts: staleCounts,
      hasPinned: false,
      hasUnpinned: true,
      countsExact: true,
    });
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts"))
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      return Promise.resolve(
        new Response(
          JSON.stringify({
            messages: [inboxListMessage("fyi-1", "Fresh Updates", "fyi")],
            counts: canonicalCounts,
            unreadCounts: canonicalCounts,
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await waitFor(() =>
      expect(
        within(processingQueues()).getByRole(
          "button",
          { name: "FYI" },
        ),
      ).toBeInTheDocument(),
    );
    expect(
      fetchMock.mock.calls.some(([input]) => {
        const url = String(input);
        return (
          new URL(url, "http://localhost").searchParams.getAll("workflow").join(",") === "fyi" && !url.includes("includeCounts=false")
        );
      }),
    ).toBe(true);
  });

  it("preserves exact counts when switching to a warmed workflow view with provisional counts", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const exactCounts = {
      suggestions: 0,
      important: 49,
      waiting: 0,
      fyi: 193,
      done: 3,
      spam: 0,
      trash: 0,
    };
    const provisionalCounts = {
      suggestions: 0,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    let resolveImportant: (response: Response) => void = () => undefined;
    const importantResponse = new Promise<Response>((resolve) => {
      resolveImportant = resolve;
    });
    setCachedInboxPage(
      "user-1",
      {
        category: [],
        flag: "all",
        flagged: false,
        unread: false,
        priority: "all",
        q: "",
        sort: "newest", conversations: true, includeOutgoing: true,
        workflows: ["important"],
      },
      {
        messages: [
          inboxListMessage("important-1", "Important warmed", "important"),
        ],
        counts: provisionalCounts,
        unreadCounts: provisionalCounts,
        hasPinned: false,
        hasUnpinned: true,
        countsExact: false,
      },
    );
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url.includes("workflow=important") && !url.includes("workflow=suggestions")) {
        return importantResponse.then(response => response.clone());
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            messages: [],
            counts: exactCounts,
            unreadCounts: exactCounts,
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const mailStatuses = processingQueues();
    await waitFor(() => {
      expect(
        getQueueCount('For review', 49),
      ).toBeInTheDocument();
    });
    expect(screen.getByRole("heading", { name: "Inbox" })).toBeInTheDocument();
    expect(screen.queryByText(/Focus total:/)).not.toBeInTheDocument();
    await user.click(
      getQueueCount('For review', 49),
    );

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) =>
            String(input).includes("workflow=important") &&
            String(input).includes("includeCounts=false"),
        ),
      ).toBe(true);
    });
    expect(screen.queryByText("Updating Inbox...")).not.toBeInTheDocument();
    expect(
      screen.getByRole("listbox", { name: "Inbox messages" }),
    ).toHaveAttribute("aria-busy", "true");
    expect(
      getQueueCount('For review', 49),
    ).toBeInTheDocument();
    expect(
      getQueueCount('FYI', 193),
    ).toBeInTheDocument();
    expect(
      getQueueCount('Archived', 3),
    ).toBeInTheDocument();

    resolveImportant(
      new Response(
        JSON.stringify({
          messages: [
            inboxListMessage("important-1", "Important fresh", "important"),
          ],
        }),
        { status: 200 },
      ),
    );
    expect(
      (await screen.findAllByText("Important fresh")).length,
    ).toBeGreaterThan(0);
    expect(
      getQueueCount('For review', 49),
    ).toBeInTheDocument();
    expect(
      getQueueCount('FYI', 193),
    ).toBeInTheDocument();
    expect(
      getQueueCount('Archived', 3),
    ).toBeInTheDocument();
  });

  it("releases the Inbox busy state when a background refresh supersedes a search", async () => {
    navigationMocks.searchParams = new URLSearchParams("workflow=suggestions&workflow=important");
    window.history.replaceState(null, "", "/inbox?workflow=suggestions&workflow=important");
    const user = userEvent.setup();
    vi.stubGlobal("requestIdleCallback", vi.fn(() => 1));
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const counts = {
      suggestions: 1,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    let resolveSearch: ((response: Response) => void) | undefined;
    let resolveBackground: ((response: Response) => void) | undefined;
    const searchResponse = new Promise<Response>((resolve) => {
      resolveSearch = resolve;
    });
    const backgroundResponse = new Promise<Response>((resolve) => {
      resolveBackground = resolve;
    });
    let searchRequestCount = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (url.startsWith("/api/email/inbox/counts?")) {
          return Promise.resolve(Response.json({counts, unreadCounts: counts}));
        }
        if (url.includes("q=handoff")) {
          searchRequestCount += 1;
          return searchRequestCount === 1 ? searchResponse : backgroundResponse;
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [inboxListMessage("initial-1", "Initial message", "suggestions")],
              counts,
              unreadCounts: counts,
            }),
            { status: 200 },
          ),
        );
      }),
    );

    const workspace = {
      ...verifiedInboxWorkspace(),
      connectors: verifiedInboxWorkspace().connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, emailAuthMethod: "smtp" as const }
          : connector,
      ),
    };
    setCachedInboxPage(
      "user-1",
      {
        workflows: ["suggestions", "important"],
        category: [],
        flag: "all",
        flagged: false,
        unread: false,
        priority: "all",
        q: "handoff",
        sort: "newest", conversations: true, includeOutgoing: true,
      },
      {
        messages: [inboxListMessage("cached-handoff", "Cached handoff", "suggestions")],
        counts,
        unreadCounts: counts,
        hasPinned: false,
        hasUnpinned: true,
        countsExact: true,
      },
    );
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await screen.findAllByText("Initial message");
    await user.type(screen.getByRole("searchbox", { name: "Search mail" }), "handoff{Enter}");
    await waitFor(() => expect(searchRequestCount).toBe(1));
    await waitFor(() =>
      expect(screen.getByRole("listbox", { name: "Inbox messages" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );

    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(searchRequestCount).toBe(1);

    await act(async () => {
      resolveSearch?.(
        new Response(JSON.stringify({ messages: [], counts, unreadCounts: counts }), {
          status: 200,
        }),
      );
    });
    await waitFor(() => expect(searchRequestCount).toBe(2));

    await act(async () => {
      resolveBackground?.(
        new Response(
          JSON.stringify({
            messages: [inboxListMessage("handoff-1", "Background result", "suggestions")],
            counts,
            unreadCounts: counts,
          }),
          { status: 200 },
        ),
      );
    });

    expect((await screen.findAllByText("Background result")).length).toBeGreaterThan(0);
    expect(screen.getByRole("listbox", { name: "Inbox messages" })).toHaveAttribute(
      "aria-busy",
      "false",
    );
  });
  it("canonicalizes a retired workflow URL to the unfiltered Inbox", async () => {
    navigationMocks.searchParams = new URLSearchParams("view=retired");
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    let resolveMessages: ((response: Response) => void) | undefined;
    const messagesResponse = new Promise<Response>((resolve) => {
      resolveMessages = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        return messagesResponse.then(response => response.clone());
      }),
    );

    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        inboxListMessage(
          "suggestion-fallback-1",
          "Suggestion fallback",
          "suggestions",
        ),
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.getAllByText("Suggestion fallback").length).toBeGreaterThan(
      0,
    );
    expect(currentHref()).toBe("/inbox");
    const counts = {
      suggestions: 1,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    resolveMessages?.(
      new Response(
        JSON.stringify({
          messages: [
            inboxListMessage(
              "suggestion-fallback-1",
              "Suggestion fallback",
              "suggestions",
            ),
          ],
          counts,
          unreadCounts: counts,
        }),
        { status: 200 },
      ),
    );
  });

  it("requests exact counts when count-scoped Inbox filters change", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "requestIdleCallback",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const counts = {
      suggestions: 1,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            messages: [
              inboxListMessage("suggestion-1", "Suggested user", "suggestions"),
            ],
            counts,
            unreadCounts: counts,
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      (await screen.findAllByText("Suggested user")).length,
    ).toBeGreaterThan(0);
    await user.click(filterTrigger());
    const advanced = screen.getByRole("dialog", { name: "Advanced search" });
    await user.selectOptions(within(advanced).getByLabelText("Priority"), "high");

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) =>
            String(input).includes("priority=high") &&
            !String(input).includes("includeCounts=false"),
        ),
      ).toBe(true);
    });
  });

  it("hides unflagged Inbox rows while Flagged results are loading", async () => {
    const user = userEvent.setup();
    const counts = {
      suggestions: 23,
      important: 208,
      waiting: 0,
      fyi: 539,
      done: 785,
      spam: 13,
      trash: 2,
    };
    const unreadCounts = {
      suggestions: 0,
      important: 25,
      waiting: 0,
      fyi: 243,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const flaggedCounts = {
      suggestions: 2,
      important: 1,
      waiting: 0,
      fyi: 3,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const flaggedUnreadCounts = {
      suggestions: 0,
      important: 1,
      waiting: 0,
      fyi: 2,
      done: 0,
      spam: 0,
      trash: 0,
    };
    let resolveFlagged: (response: Response) => void = () => undefined;
    const flaggedResponse = new Promise<Response>((resolve) => {
      resolveFlagged = resolve;
    });
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url.includes("flagged=true")) return flaggedResponse.then(response => response.clone());
      return Promise.resolve(
        new Response(
          JSON.stringify({
            messages: [
              inboxListMessage(
                "unflagged-1",
                "Unflagged suggestion",
                "suggestions",
              ),
            ],
            counts,
            unreadCounts,
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      (await screen.findAllByText("Unflagged suggestion")).length,
    ).toBeGreaterThan(0);
    const flaggedFilter = within(
      screen.getByLabelText("Quick Inbox filters"),
    ).getByRole("button", { name: "Flagged" });
    await user.click(flaggedFilter);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) =>
            String(input).includes("flagged=true") &&
            String(input).includes("includeCounts=false"),
        ),
      ).toBe(true);
    });
    expect(screen.getByText("Loading flagged messages…")).toHaveAttribute("role","status");
    expect(screen.queryByText("Unflagged suggestion")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("listbox", { name: "Inbox messages" }),
    ).not.toBeInTheDocument();

    resolveFlagged(
      new Response(
        JSON.stringify({
          messages: [
            {
              ...inboxListMessage(
                "flagged-1",
                "Flagged suggestion",
                "suggestions",
              ),
              isFlagged: true,
            },
          ],
          counts: flaggedCounts,
          unreadCounts: flaggedUnreadCounts,
        }),
        { status: 200 },
      ),
    );

    expect(
      (await screen.findAllByText("Flagged suggestion")).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("Unflagged suggestion")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Inbox" })).toBeInTheDocument();
    expect(
      screen.queryByText(/Focus total:|Flagged focus:/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Flagged", pressed: true }),
    ).toBeInTheDocument();
    expect(
      getChipUnread(getQueueButton("Needs action"), 0),
    ).toBeInTheDocument();
    expect(
      getChipUnread(getQueueButton("For review"), 1),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Unflag Flagged suggestion" }),
    ).toBeInTheDocument();

    await user.click(flaggedFilter);
    expect(
      (await screen.findAllByText("Unflagged suggestion")).length,
    ).toBeGreaterThan(0);
    expect(
      await waitFor(() => getChipUnread(getQueueButton("For review"), 25)),
    ).toBeInTheDocument();
  });

  it("renders a prefetched Inbox view from cache without the old loading line", async () => {
    navigationMocks.searchParams = new URLSearchParams("workflow=suggestions&workflow=important");
    window.history.replaceState(null, "", "/inbox?workflow=suggestions&workflow=important");
    const user = userEvent.setup();
    vi.stubGlobal("requestIdleCallback", (callback: () => void) => {
      callback();
      return 1;
    });
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const counts = {
      suggestions: 1,
      important: 0,
      waiting: 1,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const messageFor = (
      id: string,
      subject: string,
      workflowState: "suggestions" | "waiting",
    ) => ({
      id,
      provider: "gmail",
      fromEmail: "sender@example.com",
      sender: "Sender <sender@example.com>",
      recipients: ["route@example.com"],
      subject,
      preview: subject,
      cardPreview: subject,
      cardContentFlags: [],
      triage: makeTriage({
        queue: workflowState === "waiting" ? "waiting" : "to_do",
        priority: "medium",
        summary: subject,
      }),
      verificationMatched: false,
      attachments: [],
      receivedAt: "2026-06-14T00:00:00.000Z",
      workflowState,
      recommendedAction: "none",
      urgencyReasons: [],
      managerSentence: subject,
      replyState: "none",
      workState: "none",
      linkedRecordCount: 0,
      updatedAt: "2026-06-14T00:01:00.000Z",
    });
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url.includes("workflow=fyi")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [messageFor("waiting-1", "Waiting cached", "waiting")],
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            messages: [
              messageFor("suggestion-1", "Suggestion fresh", "suggestions"),
            ],
            counts,
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(
      (await screen.findAllByText("Suggestion fresh")).length,
    ).toBeGreaterThan(0);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("includeCounts=false"),
        ),
      ).toBe(true);
    });
    await user.click(
      within(processingQueues()).getByRole(
        "button",
        { name: /FYI/i },
      ),
    );

    expect(screen.queryByText("Loading Inbox...")).not.toBeInTheDocument();
    expect(screen.getAllByText("Waiting cached").length).toBeGreaterThan(0);
  });

  it("ignores stale Inbox responses after rapid view switches", async () => {
    navigationMocks.searchParams = new URLSearchParams("workflow=suggestions");
    window.history.replaceState(null, "", "/inbox?workflow=suggestions");
    const user = userEvent.setup();
    let resolveSuggestions: (response: Response) => void = () => undefined;
    const suggestionsResponse = new Promise<Response>((resolve) => {
      resolveSuggestions = resolve;
    });
    const counts = {
      suggestions: 1,
      important: 0,
      waiting: 0,
      fyi: 1,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const messageFor = (
      id: string,
      subject: string,
      workflowState: "suggestions" | "fyi",
    ) => ({
      id,
      provider: "gmail",
      fromEmail: "sender@example.com",
      sender: "Sender <sender@example.com>",
      recipients: ["route@example.com"],
      subject,
      preview: subject,
      cardPreview: subject,
      cardContentFlags: [],
      triage: makeTriage({
        queue: workflowState === "fyi" ? "fyi" : "to_do",
        priority: "medium",
        summary: subject,
      }),
      verificationMatched: false,
      attachments: [],
      receivedAt: "2026-06-14T00:00:00.000Z",
      workflowState,
      recommendedAction: "none",
      urgencyReasons: [],
      managerSentence: subject,
      replyState: "none",
      workState: "none",
      linkedRecordCount: 0,
      updatedAt: "2026-06-14T00:01:00.000Z",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (new URL(url, "http://localhost").searchParams.getAll("workflow").join(",") === "fyi") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [messageFor("fyi-1", "Updates current", "fyi")],
                counts,
              }),
              { status: 200 },
            ),
          );
        }
        return suggestionsResponse.then(response => response.clone());
      }),
    );

    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await user.click(screen.getByRole("button", { name: "Reset mail status" }));
    await user.click(
      within(processingQueues()).getByRole(
        "button",
        { name: /FYI/i },
      ),
    );
    expect((await screen.findAllByText("Updates current")).length).toBeGreaterThan(
      0,
    );
    resolveSuggestions(
      new Response(
        JSON.stringify({
          messages: [
            messageFor("suggestion-1", "Suggestion stale", "suggestions"),
          ],
          counts,
        }),
        { status: 200 },
      ),
    );

    await waitFor(() => {
      expect(screen.getAllByText("Updates current").length).toBeGreaterThan(0);
    });
    expect(screen.queryByText("Suggestion stale")).not.toBeInTheDocument();
  });

  it("reads legacy label param as initial category filter", async () => {
    navigationMocks.searchParams = new URLSearchParams("label=brand-deals");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                labels: [
                  {
                    id: "label-brand",
                    slug: "brand-deals",
                    name: "Brand Deals",
                    kind: "custom",
                    description: "",
                    routingInstructions: "",
                    counterexamples: "",
                    applicationMode: "auto",
                    status: "active",
                    createdBy: "user",
                    isPinned: true,
                    isHidden: false,
                    showInUnfilteredInbox: true,
                    counts: labelCounts({
                      inbox: 5,
                      unread: 2,
                      actionableUnread: 2,
                      done: 1,
                      suggestions: 2,
                    }),
                  },
                ],
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [],
              counts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }),
    );

    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await waitFor(() => {
      expect(currentHref()).toBe("/inbox?category=brand-deals");
    });
  });

  it("keeps pinned Hollin categories selectable outside Advanced search on compact Inbox", async () => {
    stubCompactViewport();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                labels: [
                  {
                    id: "label-hollin",
                    slug: "hollin",
                    name: "Hollin",
                    kind: "custom",
                    description: "",
                    routingInstructions: "",
                    counterexamples: "",
                    applicationMode: "auto",
                    status: "active",
                    createdBy: "user",
                    isPinned: true,
                    isHidden: false,
                    showInUnfilteredInbox: true,
                    counts: labelCounts({
                      inbox: 14,
                      unread: 14,
                      actionableUnread: 14,
                      suggestions: 14,
                    }),
                  },
                  {
                    id: "label-research",
                    slug: "research",
                    name: "Research",
                    kind: "custom",
                    description: "",
                    routingInstructions: "",
                    counterexamples: "",
                    applicationMode: "auto",
                    status: "active",
                    createdBy: "user",
                    isPinned: false,
                    isHidden: false,
                    showInUnfilteredInbox: true,
                    counts: labelCounts({
                      inbox: 3,
                      unread: 1,
                      actionableUnread: 1,
                      suggestions: 3,
                    }),
                  },
                ],
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [],
              counts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }),
    );
    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const user = userEvent.setup();
    renderWithManagerValue(
      makeManagerValue({
        userId: "user-hollin",
        workspace,
        loadedWorkspace: workspace,
      }),
      <InboxRouteSurface />,
    );

    await user.click(filterTrigger());
    const hollin = await screen.findByRole("button", { name: "Hollin" });
    expect(hollin.closest(".om-inbox-refine-shell")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Advanced search" })).toBeInTheDocument();

    await user.click(hollin);
    await waitFor(() => expect(currentHref()).toBe("/inbox?category=hollin&refine=filters"));

    await user.click(screen.getByRole("button", { name: "All categories" }));
    expect(
      within(screen.getByRole("group", { name: "All categories" })).getByRole(
        "button",
        { name: "Research" },
      ),
    ).toBeInTheDocument();
  });

  it("renders pinned category rail with counts from /api/email/labels/counts", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                labels: [
                  {
                    id: "label-brand",
                    slug: "brand-deals",
                    name: "Brand Deals",
                    kind: "custom",
                    description: "",
                    routingInstructions: "",
                    counterexamples: "",
                    applicationMode: "auto",
                    status: "active",
                    createdBy: "user",
                    isPinned: true,
                    isHidden: false,
                    showInUnfilteredInbox: true,
                    counts: labelCounts({
                      inbox: 5,
                      unread: 2,
                      actionableUnread: 2,
                      done: 1,
                      suggestions: 2,
                    }),
                  },
                  {
                    id: "label-clients",
                    slug: "clients",
                    name: "Clients",
                    kind: "custom",
                    description: "",
                    routingInstructions: "",
                    counterexamples: "",
                    applicationMode: "auto",
                    status: "active",
                    createdBy: "user",
                    isPinned: false,
                    isHidden: false,
                    showInUnfilteredInbox: true,
                    counts: labelCounts({
                      inbox: 2,
                      unread: 1,
                      actionableUnread: 1,
                      suggested: 1,
                      suggestions: 1,
                    }),
                  },
                ],
              }),
              { status: 200 },
            ),
          );
        }
        if (url === "/api/email/labels/label-clients") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                label: {
                  id: "label-clients",
                  slug: "clients",
                  name: "Clients",
                  kind: "custom",
                  description: "",
                  routingInstructions: "",
                  counterexamples: "",
                  applicationMode: "auto",
                  status: "active",
                  createdBy: "user",
                  isPinned: true,
                  isHidden: false,
                  showInUnfilteredInbox: true,
                },
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [],
              counts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }),
    );

    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Brand Deals/i }),
      ).toBeInTheDocument();
    });
    expect(
      getChipUnread(screen.getByRole("button", { name: /Brand Deals/i }), 2),
    ).toBeInTheDocument();
    const categoryRail = screen.getByRole("group", { name: "Categories" });
    expect(
      within(categoryRail).getByRole("button", { name: "All categories" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("More categories")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "All categories" }));
    const categoriesMenu = screen.getByRole("group", { name: "All categories" });
    expect(categoriesMenu.closest(".om-inbox-selection")).not.toBeNull();
    expect(categoriesMenu.closest(".om-inbox-primary-rails")).toBeNull();
    expect(
      within(categoriesMenu).getByRole("button", { name: "Clients" }),
    ).toBeInTheDocument();

    await user.click(
      within(categoriesMenu).getByRole("button", { name: "Clients" }),
    );
    await waitFor(() => {
      expect(currentHref()).toBe("/inbox?category=clients");
    });
    expect(
      within(categoryRail).getAllByRole("button", { name: "Clients" })[0],
    ).toHaveClass("active");
    await user.click(
      screen.getByRole("button", { name: "Pin Clients" }),
    );
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/email/labels/label-clients",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ isPinned: true }),
        }),
      ),
    );
  });

  it("rolls back an optimistic category pin when saving fails", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.startsWith("/api/email/labels/counts")) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  labels: [
                    {
                      id: "label-clients",
                      slug: "clients",
                      name: "Clients",
                      kind: "custom",
                      description: "",
                      routingInstructions: "",
                      counterexamples: "",
                      applicationMode: "auto",
                      status: "active",
                      createdBy: "user",
                      isPinned: false,
                      isHidden: false,
                      showInUnfilteredInbox: true,
                      counts: labelCounts({
                        inbox: 2,
                        unread: 1,
                        actionableUnread: 1,
                        suggestions: 1,
                      }),
                    },
                  ],
                }),
                { status: 200 },
              ),
            );
          }
          if (
            url === "/api/email/labels/label-clients" &&
            init?.method === "PATCH"
          ) {
            return Promise.resolve(
              new Response(JSON.stringify({ error: "Could not save pin." }), {
                status: 500,
              }),
            );
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages: [],
                counts: {
                  suggestions: 0,
                  important: 0,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
              }),
              { status: 200 },
            ),
          );
        }),
    );
    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(await screen.findByRole("button", { name: "All categories" }));
    const pin = screen.getByRole("button", {
      name: "Pin Clients",
    });
    await user.click(pin);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Pin Clients" }),
      ).toBeEnabled(),
    );
    expect(
      screen.queryByRole("button", { name: /Clients \(/i }),
    ).not.toBeInTheDocument();
  });

  it("converts a legacy hidden category to a visible exclusion that the Categories label resets independently", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/email/labels" || url.pathname === "/api/email/labels/counts") {
        return Promise.resolve(Response.json({
          labels: [{
            id: "label-clients", slug: "clients", name: "Clients", kind: "custom",
            status: "active", isPinned: false, showInUnfilteredInbox: false,
            counts: labelCounts({ inbox: 1, unread: 1 }),
          }],
        }));
      }
      if (url.pathname === "/api/email/inbox-preferences") {
        return Promise.resolve(Response.json({ filters: ["q:suggestions"] }));
      }
      return Promise.resolve(Response.json({
        messages: url.searchParams.getAll("category").includes("!clients")
          ? [] : [inboxListMessage("client-message", "Client message", "suggestions")],
        counts: labelCounts({ suggestions: 1 }),
      }));
    }));
    const workspace = verifiedInboxWorkspace();
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    const firstVisit = renderWithManagerValue(manager, <InboxRouteSurface />);
    const categories = within(screen.getByRole("group", { name: "Categories" }));
    const exclusion = await categories.findByRole("button", { name: "Clients" });
    expect(exclusion).toHaveAttribute("data-selection", "exclude");
    expect(exclusion).toHaveTextContent(/−\s*Clients/);
    expect(within(screen.getByRole("group", { name: "Mail status" }))
      .getByRole("button", { name: "Needs action" })).toHaveAttribute("data-selection", "include");
    await waitFor(() => expect(currentHref()).toContain("category=%21clients"));

    await user.click(screen.getByRole("button", { name: "Reset mail status" }));
    expect(exclusion).toHaveAttribute("data-selection", "exclude");
    expect(within(screen.getByRole("group", { name: "Mail status" }))
      .getByRole("button", { name: "Needs action" })).toHaveAttribute("data-selection", "neutral");
    await user.click(screen.getByRole("button", { name: "Needs action" }));
    await user.click(screen.getByRole("button", { name: "Reset categories" }));
    expect(categories.queryByRole("button", { name: "Clients" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Needs action" })).toHaveAttribute("data-selection", "include");
    expect(await screen.findByRole("option", { name: /Client message/ })).toBeInTheDocument();

    firstVisit.unmount();
    navigationMocks.searchParams = new URLSearchParams();
    renderWithManagerValue(manager, <InboxRouteSurface />);
    expect(await screen.findByRole("option", { name: /Client message/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset categories" })).toBeDisabled();
  });

  it("shows legacy opted-out mail in the fallback after the category filters are cleared", async () => {
    let resolveMessages: ((response: Response) => void) | undefined;
    const messagesResponse = new Promise<Response>((resolve) => {
      resolveMessages = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        return messagesResponse.then(response => response.clone());
      }),
    );
    const categoryLabel = (
      overrides: Partial<EmailLabelSummary>,
    ): EmailLabelSummary => ({
      id: "label-x",
      slug: "x",
      name: "X",
      kind: "custom",
      description: "",
      routingInstructions: "",
      counterexamples: "",
      applicationMode: "auto",
      status: "active",
      createdBy: "user",
      isPinned: false,
      isHidden: false,
      showInUnfilteredInbox: true,
      assignmentState: "applied",
      ...overrides,
    });
    const hiddenCategory = categoryLabel({
      id: "label-hidden",
      slug: "hidden",
      name: "Hidden",
      showInUnfilteredInbox: false,
    });
    const visibleCategory = categoryLabel({
      id: "label-visible",
      slug: "visible",
      name: "Visible",
    });
    const withLabels = (
      id: string,
      subject: string,
      labels: EmailLabelSummary[],
    ) => ({
      ...inboxListMessage(id, subject, "suggestions"),
      triage: makeTriage({
        queue: "to_do",
        priority: "medium",
        summary: subject,
        labels,
      }),
    });
    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        withLabels("hidden-only", "Hidden only", [hiddenCategory]),
        withLabels("mixed-visible", "Mixed visible", [
          hiddenCategory,
          visibleCategory,
        ]),
        withLabels("uncategorized", "Uncategorized", []),
      ],
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect(screen.getAllByText("Hidden only").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Mixed visible").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Uncategorized").length).toBeGreaterThan(0);
    await act(async () => {
      resolveMessages?.(
        new Response(
          JSON.stringify({
            messages: [],
            counts: {
              suggestions: 0,
              important: 0,
              waiting: 0,
              fyi: 0,
              done: 0,
              spam: 0,
              trash: 0,
            },
          }),
          { status: 200 },
        ),
      );
    });
  });

  it("keeps a hidden category visible when it is explicitly selected", async () => {
    let resolveMessages: ((response: Response) => void) | undefined;
    const messagesResponse = new Promise<Response>((resolve) => {
      resolveMessages = resolve;
    });
    navigationMocks.searchParams = new URLSearchParams("category=hidden");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        if (String(input).startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        return messagesResponse.then(response => response.clone());
      }),
    );
    const hiddenCategory: EmailLabelSummary = {
      id: "label-hidden",
      slug: "hidden",
      name: "Hidden",
      kind: "custom",
      description: "",
      routingInstructions: "",
      counterexamples: "",
      applicationMode: "auto",
      status: "active",
      createdBy: "user",
      isPinned: false,
      isHidden: false,
      showInUnfilteredInbox: false,
      assignmentState: "applied",
    };
    const selectedHiddenMessage = {
      ...inboxListMessage("hidden-selected", "Hidden selected", "suggestions"),
      triage: makeTriage({
        queue: "to_do",
        priority: "medium",
        summary: "Hidden selected",
        labels: [hiddenCategory],
      }),
    };
    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailMessages: [selectedHiddenMessage],
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect(screen.getAllByText("Hidden selected").length).toBeGreaterThan(0);
    await act(async () => {
      resolveMessages?.(
        new Response(
          JSON.stringify({
            messages: [],
            counts: {
              suggestions: 0,
              important: 0,
              waiting: 0,
              fyi: 0,
              done: 0,
              spam: 0,
              trash: 0,
            },
          }),
          { status: 200 },
        ),
      );
    });
  });
  it("keeps Customize available when there are no custom categories", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [],
              counts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
              unreadCounts: {
                suggestions: 0,
                important: 0,
                waiting: 0,
                fyi: 0,
                done: 0,
                spam: 0,
                trash: 0,
              },
            }),
            { status: 200 },
          ),
        );
      }),
    );
    const workspace: Workspace = {
      ...verifiedInboxWorkspace(),
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const customize = await screen.findByRole("button", { name: "All categories" });
    expect(customize.closest(".om-inbox-selection")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Categories" })).toBeInTheDocument();

    await user.click(customize);
    expect(screen.queryByRole("menuitem", { name: "Manage categories & workflows" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Categories & Rules" }));
    expect(currentHref()).toBe("/inbox?manage=categories");
  });

  it("shows category suggestion indicator on inbox cards", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-suggestions",
          provider: "gmail",
          fromEmail: "brand@example.com",
          sender: "Brand <brand@example.com>",
          recipients: ["route@example.com"],
          subject: "Campaign proposal",
          preview: "Can we book a campaign?",
          cardPreview: "Can we book a campaign?",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "medium",
            summary: "Campaign proposal",
            suggestedLabels: [
              {
                id: "label-brand",
                slug: "brand-deals",
                name: "Brand Deals",
                kind: "custom",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "suggest",
                status: "active",
                createdBy: "user",
                isPinned: false,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
            ],
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
        },
      ],
    };
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    expect(screen.getByText("1 category suggestion")).toBeInTheDocument();
  });

  it("shows Accept/Dismiss buttons for suggested labels in triage sheet", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-suggest-sheet",
          provider: "gmail",
          fromEmail: "brand@example.com",
          sender: "Brand <brand@example.com>",
          recipients: ["route@example.com"],
          subject: "Campaign proposal",
          preview: "Can we book a campaign?",
          cardPreview: "Can we book a campaign?",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "medium",
            summary: "Campaign proposal",
            suggestedLabels: [
              {
                id: "label-brand",
                slug: "brand-deals",
                name: "Brand Deals",
                kind: "custom",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "suggest",
                status: "active",
                createdBy: "user",
                isPinned: false,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
            ],
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
        },
      ],
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      handleInlineMessageAction: vi.fn(),
    });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const moreMenu = await openMoreForSubject(user, "Campaign proposal");
    await user.click(menuItemByText(moreMenu, "Triage details"));
    const sheet = within(screen.getByRole("dialog", { name: "Mail status and categories" }));
    expect(sheet.getByRole("option", { name: "Brand Deals" })).toBeInTheDocument();
    expect(sheet.queryByRole("button", { name: "Accept Brand Deals" })).not.toBeInTheDocument();
  });

  it("allows a previously removed custom category to be added directly", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [
        {
          id: "message-dismissed-sheet",
          provider: "gmail",
          fromEmail: "brand@example.com",
          sender: "Brand <brand@example.com>",
          recipients: ["route@example.com"],
          subject: "Campaign proposal",
          preview: "Can we book a campaign?",
          cardPreview: "Can we book a campaign?",
          cardContentFlags: [],
          triage: makeTriage({
            queue: "needs_reply",
            priority: "medium",
            summary: "Campaign proposal",
            dismissedLabels: [
              {
                id: "label-brand",
                slug: "brand-deals",
                name: "Brand Deals",
                kind: "custom",
                description: "",
                routingInstructions: "",
                counterexamples: "",
                applicationMode: "suggest",
                status: "active",
                createdBy: "user",
                isPinned: false,
                isHidden: false,
                showInUnfilteredInbox: true,
              },
            ],
          }),
          verificationMatched: false,
          attachments: [],
          receivedAt: "2026-06-14T00:00:00.000Z",
        },
      ],
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      handleInlineMessageAction: vi.fn(),
    });
    renderWithManagerValue(manager, <InboxRouteSurface />);

    const moreMenu = await openMoreForSubject(user, "Campaign proposal");
    await user.click(menuItemByText(moreMenu, "Triage details"));
    const sheet = within(screen.getByRole("dialog", { name: "Mail status and categories" }));
    expect(sheet.getByRole("option", { name: "Brand Deals" })).toBeInTheDocument();
    expect(sheet.queryByRole("button", { name: "Clear override for Brand Deals" })).not.toBeInTheDocument();
  });

  it("shows a newly received message immediately from Supabase Realtime", async () => {
    let messageRequests = 0;
    let messages: InboxMessageListItem[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/messages") || url.startsWith("/api/email/inbox/counts?")) {
          messageRequests += 1;
          return Promise.resolve(
            new Response(
              JSON.stringify({
                messages,
                counts: {
                  suggestions: 0,
                  important: messages.length,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
                unreadCounts: {
                  suggestions: 0,
                  important: messages.length,
                  waiting: 0,
                  fyi: 0,
                  done: 0,
                  spam: 0,
                  trash: 0,
                },
                countsExact: true,
              }),
              { status: 200 },
            ),
          );
        }
        if (url.startsWith("/api/email/labels/counts"))
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        if (url.startsWith("/api/email/inbox-preferences"))
          return Promise.resolve(
            new Response(JSON.stringify({ filters: [] }), { status: 200 }),
          );
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );

    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );
    await waitFor(() =>
      expect(realtimeMocks.emailMessagesCallback).toBeTypeOf("function"),
    );
    await waitFor(() => expect(messageRequests).toBeGreaterThan(0));
    const initialRequests = messageRequests;

    await act(async () => {
      messages = [
        inboxListMessage("new-message", "New realtime message", "important"),
      ];
      realtimeMocks.emailMessagesCallback?.({
        eventType: "INSERT",
        table: "email_messages",
        new: { id: "new-message" },
      });
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(
        screen.getAllByText("New realtime message").length,
      ).toBeGreaterThan(0),
    );
    expect(messageRequests).toBeGreaterThan(initialRequests);
    expect(
      getQueueCount('For review', 1),
    ).toBeInTheDocument();
  });

  it("explains live unread-count changes when a realtime insert arrives during workflow navigation", async () => {
    const user = userEvent.setup();
    const initialCounts = {
      suggestions: 108,
      important: 372,
      waiting: 0,
      fyi: 766,
      done: 0,
      spam: 178,
      trash: 0,
    };
    const refreshedCounts = {
      ...initialCounts,
      important: 374,
      fyi: 772,
      spam: 181,
    };
    let initialLoad = true;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts"))
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        if (url.startsWith("/api/email/inbox-preferences"))
          return Promise.resolve(
            new Response(JSON.stringify({ filters: [] }), { status: 200 }),
          );
        if (!url.startsWith("/api/email/messages") && !url.startsWith("/api/email/inbox/counts?"))
          return Promise.resolve(
            new Response(JSON.stringify({}), { status: 200 }),
          );
        const counts = initialLoad ? initialCounts : refreshedCounts;
        if (url.startsWith("/api/email/inbox/counts?")) initialLoad = false;
        return Promise.resolve(
          new Response(
            JSON.stringify({ messages: [], counts, unreadCounts: counts }),
            { status: 200 },
          ),
        );
      }),
    );

    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );
    const mailStatuses = processingQueues();
    await waitFor(() =>
      expect(
        getQueueCount('For review', 372),
      ).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(realtimeMocks.emailMessagesCallback).toBeTypeOf("function"),
    );
    await user.click(
      getQueueCount('For review', 372),
    );
    await act(async () => {
      realtimeMocks.emailMessagesCallback?.({
        eventType: "INSERT",
        table: "email_messages",
        new: { id: "new-message" },
      });
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(
        getQueueCount('For review', 374),
      ).toBeInTheDocument(),
    );
    expect(screen.getByText("Inbox updated.")).toHaveAttribute("role","status");
    expect(
      getQueueCount('For review', 374),
    ).toBeInTheDocument();
  });

  it("explains a realtime triage update with one new canonical count snapshot", async () => {
    const initialCounts = {
      suggestions: 86,
      important: 363,
      waiting: 0,
      fyi: 763,
      done: 0,
      spam: 177,
      trash: 0,
    };
    const refreshedCounts = { ...initialCounts, fyi: 764 };
    let initialLoad = true;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith("/api/email/labels/counts"))
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        if (url.startsWith("/api/email/inbox-preferences"))
          return Promise.resolve(
            new Response(JSON.stringify({ filters: [] }), { status: 200 }),
          );
        if (!url.startsWith("/api/email/messages") && !url.startsWith("/api/email/inbox/counts?"))
          return Promise.resolve(
            new Response(JSON.stringify({}), { status: 200 }),
          );
        const counts = initialLoad ? initialCounts : refreshedCounts;
        if (url.startsWith("/api/email/inbox/counts?")) initialLoad = false;
        return Promise.resolve(
          new Response(
            JSON.stringify({ messages: [], counts, unreadCounts: counts }),
            { status: 200 },
          ),
        );
      }),
    );

    const workspace = verifiedInboxWorkspace();
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );
    const mailStatuses = processingQueues();
    await waitFor(() =>
      expect(
        getQueueCount('FYI', 763),
      ).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(realtimeMocks.emailMessagesCallback).toBeTypeOf("function"),
    );

    await act(async () => {
      realtimeMocks.emailMessagesCallback?.({
        eventType: "UPDATE",
        table: "email_messages",
        new: { id: "triaged-message" },
      });
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(
        getQueueCount('FYI', 764),
      ).toBeInTheDocument(),
    );
    expect(screen.getByText("Inbox updated.")).toHaveAttribute("role","status");
  });

  it("revalidates Inbox messages and category counts every 60s while the Inbox tab is visible", async () => {
    vi.useFakeTimers();
    try {
      let labelsRequests = 0;
      let messageRequests = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation((input: RequestInfo | URL) => {
          const url = String(input);
          if (url.startsWith("/api/email/labels/counts")) {
            labelsRequests += 1;
            return Promise.resolve(
              new Response(JSON.stringify({ labels: [] }), { status: 200 }),
            );
          }
          if (url.startsWith("/api/email/messages") || url.startsWith("/api/email/inbox/counts?")) {
            messageRequests += 1;
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  messages: [],
                  counts: {
                    suggestions: 0,
                    important: 0,
                    waiting: 0,
                    fyi: 0,
                    done: 0,
                    spam: 0,
                    trash: 0,
                  },
                  unreadCounts: {
                    suggestions: 0,
                    important: 0,
                    waiting: 0,
                    fyi: 0,
                    done: 0,
                    spam: 0,
                    trash: 0,
                  },
                }),
                { status: 200 },
              ),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify({}), { status: 200 }),
          );
        }),
      );
      const workspace: Workspace = {
        ...initialWorkspace,
        onboardingComplete: true,
        emailRoute: {
          agentEmail: "route@example.com",
          routeKey: "route-key",
          forwardingVerified: true,
          verificationToken: "token",
        },
      };
      await act(async () => {
        renderWithManagerValue(
          makeManagerValue({ workspace, loadedWorkspace: workspace }),
          <InboxRouteSurface />,
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      const initialRequests = labelsRequests;
      const initialMessageRequests = messageRequests;
      expect(initialRequests).toBeGreaterThanOrEqual(1);
      expect(initialMessageRequests).toBeGreaterThanOrEqual(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      expect(labelsRequests).toBe(initialRequests);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(65_000);
      });
      expect(labelsRequests).toBeGreaterThan(initialRequests);
      expect(messageRequests).toBeGreaterThan(initialMessageRequests);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { mode: "push preferred", preferPush: true, retry: false, initial: 0, shortTick: 0, later: 0 },
    { mode: "push degraded", preferPush: false, retry: false, initial: 1, shortTick: 2, later: 3 },
    { mode: "retry deadline", preferPush: false, retry: true, initial: 0, shortTick: 0, later: 1 },
  ])("uses the correct Gmail polling for $mode", async ({ preferPush, retry, initial, shortTick, later }) => {
    vi.useFakeTimers();
    try {
      let gmailSyncRequests = 0;
      let healthRequests = 0;
      let pushHealthy = preferPush;
      const retryAt = retry ? new Date(Date.now() + 30_000).toISOString() : undefined;
      let messageRequests = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation((input: RequestInfo | URL) => {
          const url = String(input);
          if (url === "/api/email/gmail-sync?health=true") {
            healthRequests += 1;
            return Promise.resolve(new Response(JSON.stringify({
              status: retry ? "retrying" : pushHealthy ? "healthy" : "delayed",
              preferPush: pushHealthy,
              retryAt,
            }), { status: 200 }));
          }
          if (url === "/api/email/gmail-sync") {
            gmailSyncRequests += 1;
            return Promise.resolve(
              new Response(JSON.stringify({ imported: 0 }), { status: 200 }),
            );
          }
          if (url.startsWith("/api/email/labels/counts")) {
            return Promise.resolve(
              new Response(JSON.stringify({ labels: [] }), { status: 200 }),
            );
          }
          if (url.startsWith("/api/email/messages") || url.startsWith("/api/email/inbox/counts?")) {
            messageRequests += 1;
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  messages: [],
                  counts: {
                    suggestions: 0,
                    important: 0,
                    waiting: 0,
                    fyi: 0,
                    done: 0,
                    spam: 0,
                    trash: 0,
                  },
                  unreadCounts: {
                    suggestions: 0,
                    important: 0,
                    waiting: 0,
                    fyi: 0,
                    done: 0,
                    spam: 0,
                    trash: 0,
                  },
                }),
                { status: 200 },
              ),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify({}), { status: 200 }),
          );
        }),
      );
      const workspace: Workspace = {
        ...initialWorkspace,
        onboardingComplete: true,
        connectors: initialWorkspace.connectors.map((connector) =>
          connector.kind === "gmail"
            ? { ...connector, status: "connected", emailAuthMethod: "oauth" }
            : connector,
        ),
      };
      await act(async () => {
        renderWithManagerValue(
          makeManagerValue({ workspace, loadedWorkspace: workspace }),
          <InboxRouteSurface />,
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      const initialMessageRequests = messageRequests;
      expect(gmailSyncRequests).toBe(initial);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(14_000);
      });
      expect(gmailSyncRequests).toBe(initial);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(gmailSyncRequests).toBe(shortTick);
      expect(healthRequests).toBe(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(gmailSyncRequests).toBe(later);

      if (preferPush) {
        pushHealthy = false;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(31_000);
        });
        expect(healthRequests).toBe(2);
        expect(gmailSyncRequests).toBe(1);
      }
      expect(messageRequests).toBeGreaterThan(initialMessageRequests);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the short automatic refresh when Supabase Realtime disconnects", async () => {
    vi.useFakeTimers();
    try {
      let messageRequests = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation((input: RequestInfo | URL) => {
          const url = String(input);
          if (url.startsWith("/api/email/labels/counts"))
            return Promise.resolve(
              new Response(JSON.stringify({ labels: [] }), { status: 200 }),
            );
          if (url.startsWith("/api/email/messages") || url.startsWith("/api/email/inbox/counts?")) {
            messageRequests += 1;
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  messages: [],
                  counts: {
                    suggestions: 0,
                    important: 0,
                    waiting: 0,
                    fyi: 0,
                    done: 0,
                    spam: 0,
                    trash: 0,
                  },
                  unreadCounts: {
                    suggestions: 0,
                    important: 0,
                    waiting: 0,
                    fyi: 0,
                    done: 0,
                    spam: 0,
                    trash: 0,
                  },
                }),
                { status: 200 },
              ),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify({}), { status: 200 }),
          );
        }),
      );
      const workspace = verifiedInboxWorkspace();
      await act(async () => {
        renderWithManagerValue(
          makeManagerValue({ workspace, loadedWorkspace: workspace }),
          <InboxRouteSurface />,
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      const initialRequests = messageRequests;

      await act(async () => {
        realtimeMocks.subscriptionCallback?.("CHANNEL_ERROR");
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });

      expect(messageRequests).toBeGreaterThan(initialRequests);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refetches label counts immediately when the tab becomes visible again", async () => {
    vi.useFakeTimers();
    const originalVisibilityState = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );
    const setVisibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => state,
      });
    };
    try {
      setVisibility("hidden");
      let labelsRequests = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation((input: RequestInfo | URL) => {
          const url = String(input);
          if (url.startsWith("/api/email/labels/counts")) {
            labelsRequests += 1;
            return Promise.resolve(
              new Response(JSON.stringify({ labels: [] }), { status: 200 }),
            );
          }
          if (url.startsWith("/api/email/messages") || url.startsWith("/api/email/inbox/counts?")) {
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  messages: [],
                  counts: {
                    suggestions: 0,
                    important: 0,
                    waiting: 0,
                    fyi: 0,
                    done: 0,
                    spam: 0,
                    trash: 0,
                  },
                  unreadCounts: {
                    suggestions: 0,
                    important: 0,
                    waiting: 0,
                    fyi: 0,
                    done: 0,
                    spam: 0,
                    trash: 0,
                  },
                }),
                { status: 200 },
              ),
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify({}), { status: 200 }),
          );
        }),
      );
      const workspace: Workspace = {
        ...initialWorkspace,
        onboardingComplete: true,
        emailRoute: {
          agentEmail: "route@example.com",
          routeKey: "route-key",
          forwardingVerified: true,
          verificationToken: "token",
        },
      };
      await act(async () => {
        renderWithManagerValue(
          makeManagerValue({ workspace, loadedWorkspace: workspace }),
          <InboxRouteSurface />,
        );
        await vi.advanceTimersByTimeAsync(0);
      });
      const initialRequests = labelsRequests;
      expect(initialRequests).toBeGreaterThanOrEqual(1);

      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(labelsRequests).toBe(initialRequests);

      await act(async () => {
        setVisibility("visible");
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(labelsRequests).toBeGreaterThan(initialRequests);
    } finally {
      if (originalVisibilityState) {
        Object.defineProperty(
          document,
          "visibilityState",
          originalVisibilityState,
        );
      } else {
        delete (document as { visibilityState?: DocumentVisibilityState })
          .visibilityState;
      }
      vi.useRealTimers();
    }
  });

  it("hides retired proposal analysis for messages with prior work state", async () => {
    const user = userEvent.setup();
    const message = {
      ...inboxListMessage(
        "message-already-queued",
        "Already queued",
        "suggestions",
      ),
      workQueueStatus: "active" as const,
      workQueueAddedAt: "2026-07-18T00:00:00.000Z",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/email/labels")) {
          return Promise.resolve(
            new Response(JSON.stringify({ labels: [] }), { status: 200 }),
          );
        }
        if (url.includes("/api/email/messages?")) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: "offline" }), { status: 500 }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({}), { status: 200 }),
        );
      }),
    );
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      connectors: initialWorkspace.connectors.map((connector) =>
        connector.kind === "gmail"
          ? { ...connector, status: "connected" }
          : connector,
      ),
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
      emailMessages: [message],
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    expect(
      document.querySelector('.om-card-more-menu [aria-label="Analyze for proposals"]'),
    ).not.toBeInTheDocument();
  });

  it("does not expose retired Work queue actions in the bulk menu", async () => {
    const user = userEvent.setup();
    const first = inboxListMessage(
      "bulk-work-1",
      "Bulk work one",
      "suggestions",
    );
    const second = inboxListMessage(
      "bulk-work-2",
      "Bulk work two",
      "suggestions",
    );
    const counts = {
      suggestions: 2,
      important: 0,
      waiting: 0,
      fyi: 0,
      done: 0,
      spam: 0,
      trash: 0,
    };
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(
          new Response(JSON.stringify({ labels: [] }), { status: 200 }),
        );
      }
      if (url === "/api/email/messages/bulk") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              updatedCount: 2,
              updated: ["bulk-work-1", "bulk-work-2"],
              skipped: [],
              errors: [],
            }),
            { status: 200 },
          ),
        );
      }
      if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              messages: [first, second],
              counts,
              unreadCounts: counts,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      emailRoute: {
        agentEmail: "route@example.com",
        routeKey: "route-key",
        forwardingVerified: true,
        verificationToken: "token",
      },
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface />,
    );

    await user.click(await screen.findByRole("option", { name: /Bulk work one/ }));
    fireEvent.click(screen.getByRole("option", { name: /Bulk work two/ }), { ctrlKey: true });
    const toolbar = screen.getByRole("toolbar", { name: "Bulk email actions" });
    expect(
      within(messageToolbar()).queryByRole("button", { name: "Add to Work" }),
    ).not.toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(
        ([input]) => String(input) === "/api/email/messages/bulk",
      ),
    ).toBe(false);
  });
});

// Approval route behavior is covered by ApprovalInbox.test.tsx; proposal detail behavior
// remains covered by ProposalReviewBoard tests.

describe("RelationshipsRouteSurface", () => {
  const person: Workspace["contacts"][number] = {
    id: "person-1",
    label: "Manual contact",
    kind: "other",
    entityType: "person",
    status: "active",
    email: "person@example.com",
    relationshipSummary: "Saved relationship context.",
    notes: "Saved relationship context.",
    updatedAt: "2026-10-17T00:00:00Z",
  };
  const organization: Workspace["contacts"][number] = {
    id: "organization-1",
    label: "Example organization",
    kind: "other",
    entityType: "organization",
    status: "active",
    notes: "Organization fixture.",
    updatedAt: "2026-10-17T00:00:00Z",
  };

  it("uses singular counts, controlled search, and a header add-person action", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      contacts: [person, organization],
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <RelationshipsRouteSurface />,
    );

    expect(screen.getByText("1 person · 1 organization")).toBeInTheDocument();
    expect(screen.queryByText("1 organizations")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "People 1" })).toHaveAttribute("aria-selected", "true");

    const search = screen.getByRole("searchbox", { name: "Search people" });
    await user.type(search, "no matching person");
    expect(screen.getByText("No matching contacts")).toBeInTheDocument();
    await user.clear(search);
    expect(screen.getByRole("article", { name: "Manual contact" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add person" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add person" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Add person" })).toBeInTheDocument();
  });

  it("uses organization-specific controls and preserves singular organization copy", async () => {
    const user = userEvent.setup();
    navigationMocks.searchParams = new URLSearchParams("view=organizations");
    const workspace: Workspace = {
      ...initialWorkspace,
      contacts: [organization],
    };
    const setContactForm = vi.fn();
    const manager = makeManagerValue({ workspace, loadedWorkspace: workspace, setContactForm });
    renderWithManagerValue(manager, <RelationshipsRouteSurface />);

    expect(screen.getByText("0 people · 1 organization")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Organizations 1" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("searchbox", { name: "Search organizations" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add organization" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toBeInTheDocument();
    const updateContactForm = setContactForm.mock.calls[0][0] as (
      current: typeof manager.contactForm,
    ) => typeof manager.contactForm;
    expect(updateContactForm(manager.contactForm).entityType).toBe("organization");
  });

  it("filters the directory to follow-ups due today or earlier", async () => {
    const user = userEvent.setup();
    const future = { ...person, id: "future-person", label: "Future contact", nextFollowUpAt: "2999-12-31T12:00:00.000Z" };
    const unscheduled = { ...person, id: "unscheduled-person", label: "Unscheduled contact" };
    const workspace: Workspace = {
      ...initialWorkspace,
      contacts: [{ ...person, nextFollowUpAt: "2026-11-01T12:00:00.000Z" }, future, unscheduled],
    };
    renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }), <RelationshipsRouteSurface />);
    const filter = screen.getByRole("button", { name: "Follow-up due" });
    await user.click(filter);
    expect(filter).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("article", { name: "Manual contact" })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Future contact" })).not.toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Unscheduled contact" })).not.toBeInTheDocument();
  });

  it("localizes the polished directory controls", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      contacts: [person, organization],
    };
    renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <RelationshipsRouteSurface />,
      "zh-CN",
    );

    expect(screen.getByText("1 位联系人 · 1 个机构")).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "搜索联系人" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "添加联系人" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "联系人 1" })).toHaveAttribute("aria-selected", "true");
  });
});

describe("ObjectRouteSurface", () => {
  it("opens the saved relationship profile from a directory row", async () => {
    const user = userEvent.setup();
    const workspace: Workspace = {
      ...initialWorkspace,
      contacts: [{ id: "manual-contact", label: "Manual contact", kind: "other", status: "active", notes: "Saved manually", updatedAt: "2026-10-17T00:00:00Z" }],
    };
    renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }), <ObjectRouteSurface surface="people" />);
    await user.click(screen.getByRole("button", { name: "Open Manual contact" }));
    expect(window.location.pathname).toBe("/relationships/manual-contact");
  });

  it.each(["person", "organization"] as const)("closes the %s editor and returns to the list", async (entityType) => {
    const user = userEvent.setup();
    const contactId = `${entityType}-1`;
    const workspace: Workspace = {
      ...initialWorkspace,
      contacts: [{
        id: contactId,
        label: entityType === "person" ? "Manual person" : "Manual organization",
        kind: "other",
        entityType,
        status: "active",
        notes: "",
        updatedAt: "2026-10-17T00:00:00Z",
      }],
    };

    function Harness() {
      const [editing, setEditing] = React.useState(true);
      const manager = makeManagerValue({
        workspace,
        loadedWorkspace: workspace,
        editingContactId: editing ? contactId : undefined,
        contactForm: {
          localizedLabels: {},
          label: workspace.contacts[0].label,
          email: "",
          organization: "",
          relationshipToUser: "",
          phone: "",
          location: "",
          entityType,
          status: "active",
          notes: "",
        },
        cancelContactEdit: () => setEditing(false),
      });
      return (
        <ManagerWorkspaceContext.Provider value={manager}>
          <ObjectRouteSurface
            embedded
            surface="people"
            relationshipEntityType={entityType}
            formExpanded={false}
            onFormExpandedChange={() => {}}
            formButtonHidden
          />
        </ManagerWorkspaceContext.Provider>
      );
    }

    renderWithIntl(<ToastProvider><Harness /></ToastProvider>);
    expect(screen.getByRole("textbox", { name: "Name" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
  });

  it("renders status option labels in Chinese while preserving enum values", async () => {
    const user = userEvent.setup();
    const manager = makeManagerValue();
    renderWithManagerValue(
      manager,
      <ObjectRouteSurface surface="people" />,
      "zh-CN",
    );

    await user.click(screen.getByRole("button", { name: "Add relationship" }));

    const statusSelect = screen.getByRole("combobox", { name: "Status" });
    expect(
      within(statusSelect).getByRole("option", { name: "线索" }),
    ).toHaveValue("lead");
    expect(
      within(statusSelect).getByRole("option", { name: "活跃" }),
    ).toHaveValue("active");
    expect(
      screen.queryByRole("option", { name: "lead" }),
    ).not.toBeInTheDocument();
  });

  it("collapses the add-relationship form behind a button by default and reveals it on click", async () => {
    const user = userEvent.setup();
    const manager = makeManagerValue();
    renderWithManagerValue(
      manager,
      <ObjectRouteSurface surface="people" />,
    );

    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add relationship" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
  });
});

describe("ChatRouteSurface", () => {
  it("forwards the long-chat start-new-session action to rotateChatSession", async () => {
    const user = userEvent.setup();
    const rotateChatSession = vi.fn();
    const continuousSession: AgentSession = {
      id: "c1",
      kind: "continuous_chat",
      title: "Continuous conversation",
      description: "",
      status: "monitoring",
      items: [],
      updatedAt: "2026-06-01T00:00:00Z",
      messageCount: 1500,
      lastRotatedAt: "2026-05-01T00:00:00Z",
      doctorWarnings: [],
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      sessions: [continuousSession],
      chatMessages: [],
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      rotateChatSession,
    });
    renderWithManagerValue(manager, <ChatRouteSurface />);

    await user.click(
      await screen.findByRole("button", { name: "Start new session" }),
    );
    expect(rotateChatSession).toHaveBeenCalledTimes(1);
  });

  it("does not show the start-new-session action for a fresh chat", () => {
    const continuousSession: AgentSession = {
      id: "c1",
      kind: "continuous_chat",
      title: "Continuous conversation",
      description: "",
      status: "monitoring",
      items: [],
      updatedAt: "2026-06-30T00:00:00Z",
      messageCount: 12,
      lastRotatedAt: new Date().toISOString(),
      doctorWarnings: [],
    };
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      sessions: [continuousSession],
      chatMessages: [],
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
    });
    renderWithManagerValue(manager, <ChatRouteSurface />);

    expect(
      screen.queryByRole("button", { name: "Start new session" }),
    ).not.toBeInTheDocument();
  });

  it("forwards a setup-guide item click to handleChecklistItemClick", async () => {
    const user = userEvent.setup();
    const handleChecklistItemClick = vi.fn();
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
      chatMessages: [],
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      effectiveOnboardingTodos: [baseTodo],
      handleChecklistItemClick,
    });
    renderWithManagerValue(manager, <ChatRouteSurface />);

    await user.click(
      screen.getByRole("button", { name: /Connect your email/ }),
    );
    expect(handleChecklistItemClick).toHaveBeenCalledWith(baseTodo);
  });

  it("renders the inbox empty state in Chinese when locale is zh-CN", () => {
    const workspace: Workspace = {
      ...initialWorkspace,
      onboardingComplete: true,
    };
    const manager = makeManagerValue({
      workspace,
      loadedWorkspace: workspace,
      effectiveOnboardingTodos: [],
    });
    renderWithManagerValue(manager, <InboxRouteSurface />, "zh-CN");
    expect(screen.getByText("还没有邮件")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "连接邮件账户" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("No mail yet")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Connect a mail account" }),
    ).not.toBeInTheDocument();
  });
});

describe("route.work.tabs i18n keys", () => {
  const expectedTabs = [
    "focus",
    "tasks",
    "projects",
    "opportunities",
    "calendar",
  ] as const;

  it("en.json defines every WorkView tab label", () => {
    const tabs =
      (enMessages as { route?: { work?: { tabs?: Record<string, string> } } })
        .route?.work?.tabs ?? {};
    for (const key of expectedTabs) {
      expect(tabs[key], `route.work.tabs.${key} missing in en.json`).toBeTypeOf(
        "string",
      );
      expect(
        tabs[key].length,
        `route.work.tabs.${key} is empty in en.json`,
      ).toBeGreaterThan(0);
      expect(tabs[key]).not.toContain(".");
    }
  });

  it("zh-CN.json defines every WorkView tab label", () => {
    const tabs =
      (zhMessages as { route?: { work?: { tabs?: Record<string, string> } } })
        .route?.work?.tabs ?? {};
    for (const key of expectedTabs) {
      expect(
        tabs[key],
        `route.work.tabs.${key} missing in zh-CN.json`,
      ).toBeTypeOf("string");
      expect(
        tabs[key].length,
        `route.work.tabs.${key} is empty in zh-CN.json`,
      ).toBeGreaterThan(0);
      expect(tabs[key]).not.toContain(".");
    }
  });

  it("keeps the relationship card and form labels in both locales", () => {
    type RelationshipMessages = {
      route?: {
        relationships?: {
          card?: Record<string, unknown>;
          form?: Record<string, unknown>;
        };
      };
    };
    const en = (enMessages as RelationshipMessages).route?.relationships ?? {};
    const zh = (zhMessages as RelationshipMessages).route?.relationships ?? {};
    for (const section of ["card", "form"] as const) {
      const enKeys = Object.keys(en[section] ?? {});
      const zhKeys = Object.keys(zh[section] ?? {});
      expect(zhKeys, `route.relationships.${section} missing in zh-CN.json`).toEqual(enKeys);
      for (const key of enKeys) {
        const enValue = (en[section] ?? {})[key];
        const zhValue = (zh[section] ?? {})[key];
        if (typeof enValue === "object" || typeof zhValue === "object") continue;
        expect(
          enValue,
          `route.relationships.${section}.${key} missing in en.json`,
        ).toBeTypeOf("string");
        expect(
          zhValue,
          `route.relationships.${section}.${key} missing in zh-CN.json`,
        ).toBeTypeOf("string");
      }
    }
  });
});


describe("mailbox account scope and sender integration", () => {
  it("restores the URL scope, uses primary for multiple mailboxes, and follows a single mailbox for compose", async () => {
    const a="11111111-1111-4111-8111-111111111111", b="22222222-2222-4222-8222-222222222222", c="33333333-3333-4333-8333-333333333333";
    navigationMocks.searchParams=new URLSearchParams(`accountId=${a}&accountId=${b}`);
    window.history.replaceState(null,"",`/inbox?${navigationMocks.searchParams}`);
    const accounts=[{id:a,email:"personal@example.com"},{id:b,email:"work@example.com"},{id:c,email:"primary@example.com"}].map(account=>({...account,provider:"gmail",status:"connected",enabled:true}));
    const counts={suggestions:226,important:0,waiting:0,fyi:0,done:0,spam:0,trash:0};
    const fetchMock=vi.fn(async (input:RequestInfo|URL, init?:RequestInit)=>{
      const url=String(input);
      if(url==="/api/email/accounts")return Response.json({enabled:true,accounts,primaryAccountId:c});
      if(url.startsWith("/api/email/compose-context"))return Response.json({signature:{closingPhrase:"Best",signatureName:"Owner"},recipients:[]});
      if(url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?"))return Response.json({messages:[{...inboxListMessage("scoped-message","Mailbox scoped message","suggestions"),accountEmail:"personal@example.com",isUnread:true}],counts,unreadCounts:counts});
      if(url==="/api/email/messages/bulk")return Response.json({updatedCount:226,updated:[],skipped:[],errors:[]});
      return Response.json({labels:[]});
    });
    vi.stubGlobal("fetch",fetchMock);
    renderWithManagerValue(makeManagerValue(),<InboxRouteSurface/>);
    await screen.findByRole("button",{name:"2 accounts"});
    await screen.findByRole("option",{name:/Mailbox scoped message/});
    expect(screen.getAllByLabelText("Received by personal@example.com")).toHaveLength(2);
    const requests=()=>fetchMock.mock.calls.map(([url])=>String(url)).filter(url=>url.startsWith("/api/email/messages?"));
    expect(new URL(requests()[0],"https://example.com").searchParams.getAll("accountId")).toEqual([a,b]);
    const toolbar=screen.getByRole("toolbar",{name:"Bulk email actions"});
    fireEvent.click(within(toolbar).getByRole("checkbox"));
    fireEvent.click(within(messageToolbar()).getByRole("button",{name:"Mark"}));
    fireEvent.click(within(messageToolbar()).getByRole("menuitem",{name:"Read"}));
    await waitFor(()=>expect(fetchMock.mock.calls.some(([url])=>String(url)==="/api/email/messages/bulk")).toBe(true));
    const bulk=fetchMock.mock.calls.find(([url])=>String(url)==="/api/email/messages/bulk")!;
    expect(JSON.parse(String(bulk[1]?.body)).selection.query.accountIds).toEqual([a,b]);
    fireEvent.click(screen.getByRole("button",{name:"Compose"}));
    await waitFor(()=>expect(screen.getByRole("button", { name: "From primary@example.com Account address" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button",{name:"Close mail"}));
    fireEvent.click(screen.getByRole("button",{name:"2 accounts"}));
    fireEvent.click(screen.getByRole("button",{name:"Show only work@example.com"}));
    expect(screen.queryByRole("button",{name:"Apply"})).not.toBeInTheDocument();
    await screen.findByRole("button",{name:"work@example.com"});
    expect(new URL(window.location.href).searchParams.getAll("accountId")).toEqual([b]);
    await waitFor(()=>expect(new URL(requests().at(-1)!,"https://example.com").searchParams.getAll("accountId")).toEqual([b]));
    expect(screen.queryByLabelText("Received by personal@example.com")).not.toBeInTheDocument();
    await waitFor(()=>expect(screen.getByRole("checkbox",{name:"All accounts"})).toBeEnabled());
    fireEvent.click(screen.getByRole("checkbox",{name:"All accounts"}));
    await screen.findByRole("button",{name:"All accounts"});
    expect(new URL(window.location.href).searchParams.getAll("accountId")).toEqual([]);
    await waitFor(()=>expect(screen.getByRole("button",{name:"Show only work@example.com"})).toBeEnabled());
    fireEvent.click(screen.getByRole("button",{name:"Show only work@example.com"}));
    await screen.findByRole("button",{name:"work@example.com"});
    expect(fetchMock.mock.calls.some(([url])=>String(url)==="/api/email/accounts/primary")).toBe(false);
    fireEvent.click(screen.getByRole("button",{name:"Compose"}));
    await waitFor(()=>expect(screen.getByRole("button", { name: "From work@example.com Account address" })).toBeInTheDocument());
  });
});

describe("calendar deletion confirmation", () => {
  it("opens an in-app confirmation and Cancel preserves the selected event", async () => {
    const nativeConfirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const persistWorkspaceMutation = vi.fn().mockResolvedValue({});
    const value = makeManagerValue({ editingCalendarItemId: "temporary-calendar", persistWorkspaceMutation });
    value.calendarForm.title = "[TEMP TEST DELETE] confirmation";
    value.workspace.calendarItems.push({ id: "temporary-calendar", title: value.calendarForm.title, kind: "other", startsAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    renderWithManagerValue(value, <ObjectRouteSurface surface="calendar" />);
    fireEvent.click(screen.getByRole("button", { name: "[TEMP TEST DELETE] confirmation" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete event" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete calendar event?" });
    expect(within(dialog).getByText("[TEMP TEST DELETE] confirmation")).toBeVisible();
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(persistWorkspaceMutation).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete calendar event?" })).not.toBeInTheDocument();
    expect(persistWorkspaceMutation).not.toHaveBeenCalled();
    nativeConfirm.mockRestore();
  });
});

it("opens and reopens Inbox Drafts from a chat review URL while already mounted", async () => {
  vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({drafts:[],accounts:[],enabled:false,labels:[],items:[],messages:[],capabilities:{ai:{permitted:true}}}),{headers:{"Content-Type":"application/json"}})));
  renderWithManagerValue(makeManagerValue(),<InboxRouteSurface/>);
  act(()=>navigateClient("/inbox?mailbox=drafts"));
  const picker = await screen.findByRole("button", { name: "Mailbox view: Drafts" });
  expect(screen.queryByRole("dialog", { name: "Mail compose and mailbox" })).not.toBeInTheDocument();
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole("button", { name: "Inbox" }));
  await waitFor(() => expect(window.location.search).not.toContain("mailbox"));
  act(() => navigateClient("/inbox?mailbox=drafts"));
  await screen.findByRole("button", { name: "Mailbox view: Drafts" });
});

describe("Inbox first row and count settling", () => {
  const repeat = process.env.OM_BENCHMARK_INBOX === "1" ? 5 : 1;
  const mailboxId = "11111111-1111-4111-8111-111111111111";
  const account = { id: mailboxId, email: "work@example.com", provider: "gmail", status: "connected", enabled: true };
  const category = { id: "latency-category", slug: "latency-category", name: "Latency category", kind: "custom", status: "active", isPinned: true, isHidden: false, showInUnfilteredInbox: true };
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  it.each(Array.from({ length: repeat }, () => ["initial", "uncached filter", "mailbox switch"] as const).flat())("%s", async (scenario) => {
    if (scenario !== "initial") {
      navigationMocks.searchParams = new URLSearchParams("workflow=important");
      window.history.replaceState(null, "", "/inbox?workflow=important");
    }
    const baselineTitle = "Baseline Inbox row";
    const targetTitle = "Target Inbox row";
    let categoryCountsFinished = false;
    let targetRowsFinished = false;
    let workflowCountsStartedBeforeRows = false;
    let releaseCategoryCounts!: () => void;
    const holdCategoryCounts = new Promise<void>(resolve => { releaseCategoryCounts = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "https://inbox.test");
      const query = url.searchParams;
      const target = scenario === "initial" || (scenario === "mailbox switch" ? query.has("accountId") : query.get("flagged") === "true");
      if (url.pathname === "/api/email/accounts") return Response.json({ enabled: true, accounts: [account, { ...account, id: "22222222-2222-4222-8222-222222222222", email: "personal@example.com" }] });
      if (url.pathname === "/api/email/inbox-preferences") {
        await delay(45);
        return Response.json({ filters: ["q:important"] });
      }
      if (url.pathname === "/api/email/labels") {
        await delay(35);
        return Response.json({ labels: [category] });
      }
      if (url.pathname === "/api/email/labels/counts") {
        if (repeat > 1) await delay(350);
        else await holdCategoryCounts;
        categoryCountsFinished = true;
        return Response.json({ labels: [{ ...category, counts: labelCounts({ inbox: 4, unread: 4, important: 4 }) }] });
      }
      if (url.pathname === "/api/email/messages") {
        await delay(100);
        if (target) targetRowsFinished = true;
        const row = inboxListMessage(target ? "latency-target" : "latency-baseline", target ? targetTitle : baselineTitle, "important");
        return Response.json({ messages: [{ ...row, isFlagged: true }], hasPinned: false, hasUnpinned: true });
      }
      if (url.pathname === "/api/email/inbox/counts") {
        if (target) workflowCountsStartedBeforeRows = !targetRowsFinished;
        await delay(120);
        const counts = { ...emptyInboxCounts(), important: target ? 7 : 2 };
        return Response.json({ counts, unreadCounts: counts });
      }
      return Response.json({ labels: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const workspace = verifiedInboxWorkspace();
    let start = performance.now();
    renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }), <InboxRouteSurface />);

    if (scenario !== "initial") {
      await screen.findByRole("option", { name: new RegExp(baselineTitle) });
      if (scenario === "mailbox switch") {
        fireEvent.click(await screen.findByRole("button", { name: "All accounts" }));
        start = performance.now();
        fireEvent.click(screen.getByRole("checkbox", { name: /work@example.com/ }));
      } else {
        start = performance.now();
        fireEvent.click(screen.getByRole("button", { name: "Flagged" }));
      }
    }

    await screen.findByRole("option", { name: new RegExp(targetTitle) });
    const firstRow = Math.round(performance.now() - start);
    const rowBeatCategoryCounts = !categoryCountsFinished;
    releaseCategoryCounts();
    await findQueueCount("For review", 7);
    const workflowCounts = Math.round(performance.now() - start);
    await waitFor(() => expect(getChipUnread(screen.getByRole("button", { name: "Latency category" }), 4)).toBeInTheDocument());
    const countsSettled = Math.round(performance.now() - start);
    if (process.env.OM_BENCHMARK_INBOX === "1") {
      console.info(JSON.stringify({ scenario, firstRow, workflowCounts, countsSettled, rowBeatCategoryCounts }));
    }
    if (scenario !== "uncached filter") expect(rowBeatCategoryCounts).toBe(true);
    // Uncached rows always go first; exact counts start once those rows have loaded.
    expect(workflowCountsStartedBeforeRows).toBe(false);
  });
});

it.each(["opening", "context read", "context unread", "bulk read"])("updates every verified delivery copy when %s", async action => {
 const initiallyUnread = action !== "context unread";
 const copies = ["copy-a", "copy-b"].map((id, index) => ({ id, accountId: `account-${index}`, accountEmail: `mail${index}@example.com`, isUnread: initiallyUnread && index === 1, workflowState: "important" as const }));
 const source = { ...inboxListMessage("copy-a", "Grouped unread regression", "important"), accountId: "account-0", isUnread: false, deliveryKey: "verified-delivery", deliveryCopies: copies };
 const counts = { ...emptyInboxCounts(), important: 2 };
 const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith("/open")) { const id = url.split("/").at(-2); copies.find(copy => copy.id === id)!.isUnread = false; return Response.json({ openedAt: "2026-11-08T00:00:00Z" }); }
  if (url.endsWith("/bulk")) { const body = JSON.parse(String(init?.body)); for (const copy of copies) if (body.messageIds.includes(copy.id)) copy.isUnread = body.action === "mark_unread"; return Response.json({ updated: body.messageIds, updatedCount: body.messageIds.length, errors: [], skipped: [] }); }
  if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) return Response.json({ messages: [{ ...source, isUnread: copies[0].isUnread, deliveryCopies: copies.map(copy => ({ ...copy })) }], counts, unreadCounts: { ...counts, important: copies.filter(copy => copy.isUnread).length } });
  return Response.json({ labels: [] });
 });
 vi.stubGlobal("fetch", fetchMock);
 renderWithManagerValue(makeManagerValue(), <InboxRouteSurface />);
 const row = await screen.findByRole("option", { name: /Grouped unread regression/ });
 if (action === "bulk read") {
  fireEvent.click(row, { shiftKey: true });
  fireEvent.click(within(messageToolbar()).getByRole("button", { name: "Mark" }));
  fireEvent.click(within(messageToolbar()).getByRole("menuitem", { name: "Read" }));
 } else if (action === "opening") fireEvent.click(row);
 else {
  fireEvent.contextMenu(row, { clientX: 100, clientY: 100 });
  const menu = screen.getByRole("dialog", { name: "Email actions for Grouped unread regression" });
  fireEvent.click(within(menu).getByRole("menuitem", { name: initiallyUnread ? "Mark as read" : "Mark as unread" }));
 }
 const expectedUnread = action === "context unread";
 await waitFor(() => expect(copies.every(copy => copy.isUnread === expectedUnread)).toBe(true));
 await waitFor(() => expect(screen.getByRole("option", { name: /Grouped unread regression/ })).toHaveAccessibleName(expectedUnread ? /^Unread / : /^Read /));
 if (action !== "opening") expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith("/bulk") && JSON.parse(String(init?.body)).messageIds.length === 2)).toBe(true);
});

it("serializes Inbox background changes and publishes the fresh follow-up with current unread counts",async()=>{
 const original={...inboxListMessage("refresh-owner","Original refresh row","important"),isUnread:true};
 const fresh={...original,subject:"Fresh action result"};
 let hold=false,changed=false;const pending:Array<()=>void>=[];
 const payload=()=>({messages:[changed?fresh:original],counts:{...emptyInboxCounts(),important:changed?2:1},unreadCounts:{...emptyInboxCounts(),important:changed?2:1},labels:[],accounts:[],enabled:false});
 const fetcher=vi.fn(async(input:RequestInfo|URL)=>{
  if(String(input).startsWith("/api/email/messages?")&&new URL(String(input),"https://fixture.invalid").searchParams.get("conversations")==="true"&&hold){const snapshot=changed?payload():{...payload(),messages:[{...original,subject:"Stale pre-action result"}]};return new Promise<Response>(resolve=>pending.push(()=>resolve(Response.json(snapshot))));}
  return Response.json(payload());
 });vi.stubGlobal("fetch",fetcher);
 const workspace=verifiedInboxWorkspace();const view=renderWithManagerValue(makeManagerValue({workspace,loadedWorkspace:workspace}),<InboxRouteSurface/>);
 const calls=()=>fetcher.mock.calls.filter(call=>String(call[0]).startsWith("/api/email/messages?")&&new URL(String(call[0]),"https://fixture.invalid").searchParams.get("conversations")==="true").length;
 try{
  expect((await screen.findAllByText("Original refresh row")).length).toBeGreaterThan(0);await act(async()=>{});
  const before=calls();hold=true;
  await act(async()=>window.dispatchEvent(new Event("email-follow-ups-changed")));
  expect(calls()).toBe(before+1);
  await act(async()=>{window.dispatchEvent(new Event("email-follow-ups-changed"));window.dispatchEvent(new Event("email-follow-ups-changed"));});
  expect(calls()).toBe(before+1);
  changed=true;await act(async()=>pending[0]());
  await waitFor(()=>expect(calls()).toBe(before+2));
  expect(screen.queryByText("Stale pre-action result")).not.toBeInTheDocument();
  hold=false;await act(async()=>pending.slice(1).forEach(resolve=>resolve()));
  expect((await screen.findAllByText("Fresh action result")).length).toBeGreaterThan(0);
  await waitFor(()=>expect(getCachedInboxUnreadCounts("user-1")?.important).toBe(2));
 }finally{hold=false;pending.forEach(resolve=>resolve());view.unmount();}
});
it("backs off healthy idle Inbox polling and still publishes unread counts after realtime changes", async () => {
  vi.useFakeTimers();
  const row = { ...inboxListMessage("idle-inbox", "Idle Inbox message", "important"), isUnread: true };
  let unread = 1;
  const fetcher = vi.fn(async (_input: RequestInfo | URL) => Response.json({
    messages: [{ ...row, subject: unread === 1 ? row.subject : "New mail while idle" }],
    counts: { ...emptyInboxCounts(), important: unread },
    unreadCounts: { ...emptyInboxCounts(), important: unread },
    labels: [], accounts: [], enabled: false,
  }));
  vi.stubGlobal("fetch", fetcher);
  const workspace = verifiedInboxWorkspace();
  const view = renderWithManagerValue(makeManagerValue({ workspace, loadedWorkspace: workspace }), <InboxRouteSurface />);
  const reads = () => fetcher.mock.calls.filter(([url]) => String(url).startsWith("/api/email/messages?")).length;
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  try {
    await advance(0);
    for (let tick = 0; tick < 4; tick++) await advance(60_000);
    expect(realtimeMocks.emailMessagesCallback).toBeTypeOf("function");
    const beforeIdle = reads();
    expect(beforeIdle).toBeGreaterThan(1);
    await advance(60_000);
    expect(reads()).toBe(beforeIdle);
    unread = 2;
    await act(async () => realtimeMocks.emailMessagesCallback?.({
      eventType: "INSERT", table: "email_messages", new: { id: "new-idle-mail" },
    }));
    expect(reads()).toBeGreaterThan(beforeIdle);
    expect(screen.getByRole("option", { name: /New mail while idle/ })).toBeVisible();
    expect(getCachedInboxUnreadCounts("user-1")?.important).toBe(2);
  } finally { view.unmount(); vi.useRealTimers(); }
});

it("shares a pending Inbox read with passive polling without queuing an unnecessary follow-up",async()=>{
 const callbacks=new Map<number,()=>void>();let nextTimer=0;
 const originalSet=window.setInterval.bind(window),originalClear=window.clearInterval.bind(window);
 const interval=vi.spyOn(window,"setInterval").mockImplementation(((fn:()=>void,delay:number,...args:unknown[])=>{if(delay===15000||delay===60000){const id=++nextTimer;callbacks.set(id,fn);return id;}return originalSet(fn,delay,...args);}) as typeof window.setInterval);
 const clear=vi.spyOn(window,"clearInterval").mockImplementation(id=>{if(!callbacks.delete(Number(id)))originalClear(id);});
 const message={...inboxListMessage("passive-share","Stable poll row","important"),isUnread:true};
 let hold=false;const pending:Array<()=>void>=[];
 const payload={messages:[message],counts:{...emptyInboxCounts(),important:1},unreadCounts:{...emptyInboxCounts(),important:1},labels:[],accounts:[],enabled:false};
 const fetcher=vi.fn(async(input:RequestInfo|URL)=>String(input).startsWith("/api/email/messages?")&&hold?new Promise<Response>(resolve=>pending.push(()=>resolve(Response.json(payload)))):Response.json(payload));
 vi.stubGlobal("fetch",fetcher);const workspace=verifiedInboxWorkspace();
 // Hold the idle filter-chip prefetches so only reads of the open Inbox query are counted.
 vi.stubGlobal("requestIdleCallback",()=>0);vi.stubGlobal("cancelIdleCallback",()=>undefined);
 const view=renderWithManagerValue(makeManagerValue({workspace,loadedWorkspace:workspace}),<InboxRouteSurface/>);
 const calls=()=>fetcher.mock.calls.filter(call=>String(call[0]).startsWith("/api/email/messages?")&&new URL(String(call[0]),"https://fixture.invalid").searchParams.get("conversations")==="true").length;
 try{
  expect((await screen.findAllByText("Stable poll row")).length).toBeGreaterThan(0);await act(async()=>{});const before=calls();hold=true;
  await act(async()=>window.dispatchEvent(new Event("email-follow-ups-changed")));expect(calls()).toBe(before+1);
  await act(async()=>{for(const callback of callbacks.values())callback();});expect(calls()).toBe(before+1);
  hold=false;await act(async()=>pending.forEach(resolve=>resolve()));await act(async()=>{});
  expect(calls()).toBe(before+1);await waitFor(()=>expect(getCachedInboxUnreadCounts("user-1")?.important).toBe(1));
 }finally{hold=false;pending.forEach(resolve=>resolve());view.unmount();interval.mockRestore();clear.mockRestore();}
});
it("does not prefetch an unused raw-message contract when the Inbox is already unfiltered",async()=>{
 const idle=new Map<number,()=>void>();let next=0;
 vi.stubGlobal("requestIdleCallback",(fn:()=>void)=>{const id=++next;idle.set(id,fn);return id;});vi.stubGlobal("cancelIdleCallback",(id:number)=>idle.delete(id));
 const message=inboxListMessage("prefetch-contract","Canonical conversation row","important");
 const fetcher=vi.fn(async(_input:RequestInfo|URL)=>Response.json({messages:[message],counts:{...emptyInboxCounts(),important:1},unreadCounts:{...emptyInboxCounts(),important:1},labels:[],accounts:[],enabled:false}));
 vi.stubGlobal("fetch",fetcher);const workspace=verifiedInboxWorkspace();
 const view=renderWithManagerValue(makeManagerValue({workspace,loadedWorkspace:workspace}),<InboxRouteSurface/>);
 const listReads=()=>fetcher.mock.calls.map(call=>String(call[0])).filter(url=>url.startsWith("/api/email/messages?"));
 const flushIdle=async()=>{await act(async()=>{for(const [id,fn] of [...idle]){idle.delete(id);fn();}});};
 const workflowsOf=(url:string)=>new URL(url,"https://fixture.invalid").searchParams.getAll("workflow");
 const openReads=()=>listReads().filter(url=>workflowsOf(url).length===5);
 try{
  expect((await screen.findAllByText("Canonical conversation row")).length).toBeGreaterThan(0);await act(async()=>{});await flushIdle();
  // Idle time warms the five single-status views one chip click away; none uses the raw-message contract.
  expect(openReads()).toHaveLength(1);expect(listReads().slice(1).map(url=>workflowsOf(url).join(","))).toEqual(["suggestions","important","fyi","done"]);
  expect(listReads().every(url=>new URL(url,"https://fixture.invalid").searchParams.get("conversations")==="true")).toBe(true);
  await act(async()=>window.dispatchEvent(new Event("email-follow-ups-changed")));await flushIdle();
  expect(openReads()).toHaveLength(2);expect(listReads()).toHaveLength(10);expect(listReads().every(url=>new URL(url,"https://fixture.invalid").searchParams.get("conversations")==="true")).toBe(true);
  expect(getCachedInboxUnreadCounts("user-1")?.important).toBe(1);
 }finally{view.unmount();}
});
it.each([['accountId','10000000-0000-4000-8000-000000009801'],['accountId','10000000-0000-4000-8000-000000009802&accountId=10000000-0000-4000-8000-000000009803']])("retains mode and account scope in unfiltered Inbox prefetch (%s %s)",async(key,accounts)=>{
 navigationMocks.searchParams=new URLSearchParams(`workflow=important&category=work&${key}=${accounts}`);window.history.replaceState(null,"","/inbox?"+navigationMocks.searchParams.toString());
 const idle=new Map<number,()=>void>();let next=0;
 vi.stubGlobal("requestIdleCallback",(fn:()=>void)=>{const id=++next;idle.set(id,fn);return id;});vi.stubGlobal("cancelIdleCallback",(id:number)=>idle.delete(id));
 const message=inboxListMessage("scoped-prefetch","Scoped conversation row","important");
 const fetcher=vi.fn(async(_input:RequestInfo|URL)=>Response.json({messages:[message],counts:{...emptyInboxCounts(),important:1},unreadCounts:emptyInboxCounts(),labels:[],accounts:[],enabled:false}));vi.stubGlobal("fetch",fetcher);
 const workspace=verifiedInboxWorkspace();const view=renderWithManagerValue(makeManagerValue({workspace,loadedWorkspace:workspace}),<InboxRouteSurface/>);
 try{
  expect((await screen.findAllByText("Scoped conversation row")).length).toBeGreaterThan(0);await act(async()=>{});
  await act(async()=>{for(const [id,fn] of [...idle]){idle.delete(id);fn();}});
  const reads=fetcher.mock.calls.map(call=>new URL(String(call[0]),"https://fixture.invalid")).filter(url=>url.pathname==="/api/email/messages");
  // The open view plus its six filter-chip neighbours, all in the same mailbox scope and list contract.
  expect(reads).toHaveLength(7);
  for(const read of reads){expect(read.searchParams.getAll("accountId")).toEqual(navigationMocks.searchParams.getAll("accountId"));expect(read.searchParams.get("conversations")).toBe("true");expect(read.searchParams.get("includeOutgoing")).toBe("true");}
  const target=reads.find(url=>!url.searchParams.has("category"))!;expect(target).toBeTruthy();
  expect(target.searchParams.getAll("accountId")).toEqual(navigationMocks.searchParams.getAll("accountId"));
  expect(target.searchParams.get("conversations")).toBe("true");expect(target.searchParams.get("includeOutgoing")).toBe("true");
 }finally{view.unmount();}
});

describe("Email reader", () => {
  const sourceEmail = (overrides: Partial<InboxMessageListItem> = {}) => ({
    ...inboxListMessage("reader-message", "Source email under review", "suggestions"), isUnread: true, ...overrides,
  });
  const emptyCounts = { suggestions: 0, important: 0, waiting: 0, fyi: 0, done: 0, spam: 0, trash: 0 };

  function stubReaderFetch(options: { detail?: "ok" | "fail" | "pending"; message?: InboxMessageListItem } = {}) {
    const opened: string[] = [];
    const detailRequests: string[] = [];
    const fetcher = vi.fn().mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/email/messages/reader-message/open") {
        opened.push(url);
        return Promise.resolve(new Response(JSON.stringify({ openedAt: "2026-11-21T00:00:00.000Z" }), { status: 200 }));
      }
      if (url.startsWith("/api/email/messages/reader-message")) {
        detailRequests.push(url);
        if (options.detail === "pending") return new Promise<Response>(() => undefined);
        if (options.detail === "fail") return Promise.resolve(new Response(JSON.stringify({ error: "nope" }), { status: 500 }));
        return Promise.resolve(new Response(JSON.stringify({ message: options.message ?? sourceEmail() }), { status: 200 }));
      }
      if (url.startsWith("/api/email/labels/counts")) {
        return Promise.resolve(new Response(JSON.stringify({ labels: [] }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ messages: [], counts: emptyCounts, unreadCounts: emptyCounts }), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetcher);
    return { fetcher, opened, detailRequests };
  }

  function renderReader(readerMessage?: InboxMessageListItem) {
    const workspace = verifiedInboxWorkspace();
    return renderWithManagerValue(
      makeManagerValue({ workspace, loadedWorkspace: workspace }),
      <InboxRouteSurface readerMessageId="reader-message" readerMessage={readerMessage} />,
    );
  }

  it("shows the email it loads for a source that is in no cached page, with no Inbox around it", async () => {
    stubReaderFetch();
    renderReader();

    expect((await screen.findAllByText("Source email under review")).length).toBeGreaterThan(0);
    expect(document.querySelector(".om-today-inbox-reader")).toBeInTheDocument();
    expect(screen.queryByRole("listbox", { name: "Inbox messages" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Mail status" })).not.toBeInTheDocument();
  });

  it("says it is loading while the email loads", async () => {
    stubReaderFetch({ detail: "pending" });
    renderReader();

    expect(await screen.findByRole("status")).toHaveTextContent("Loading email");
  });

  it("shows the message the caller already had straight away, without waiting for the load", async () => {
    stubReaderFetch({ detail: "pending" });
    renderReader(sourceEmail({ subject: "Known beforehand" }));

    expect((await screen.findAllByText("Known beforehand")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Loading email…")).not.toBeInTheDocument();
  });

  it("offers a retry when the email cannot be loaded, and loads it on retry", async () => {
    const user = userEvent.setup();
    const control = stubReaderFetch({ detail: "fail" });
    renderReader();

    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load this email.");
    const failedAttempts = control.detailRequests.length;

    vi.stubGlobal("fetch", stubReaderFetch({ detail: "ok" }).fetcher);
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect((await screen.findAllByText("Source email under review")).length).toBeGreaterThan(0);
    expect(failedAttempts).toBeGreaterThan(0);
  });

  it("marks an unread source email read once when it opens", async () => {
    const control = stubReaderFetch();
    renderReader();

    await screen.findAllByText("Source email under review");
    await waitFor(() => expect(control.opened).toHaveLength(1));
    await act(async () => undefined);
    expect(control.opened).toHaveLength(1);
  });

  it("leaves a source email that is already read as it is", async () => {
    const control = stubReaderFetch({ message: sourceEmail({ isUnread: false }) });
    renderReader();

    await screen.findAllByText("Source email under review");
    await act(async () => undefined);
    expect(control.opened).toEqual([]);
  });
});

it.each([
 ["spam", "Not spam"],
 ["archived", "Return to Important"],
 ["trash", "Return to Important"],
] as const)("offers the way back for %s mail first in the right-click menu", async (disposition, label) => {
 const message = { ...inboxListMessage("way-back", "Way back regression", "done"), triage: makeTriage({ disposition, summary: "Way back regression" }) };
 const counts = { ...emptyInboxCounts(), done: 1 };
 vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.startsWith("/api/email/messages?") || url.startsWith("/api/email/inbox/counts?")) return Response.json({ messages: [message], counts, unreadCounts: emptyInboxCounts() });
  return Response.json({ labels: [] });
 }));
 renderWithManagerValue(makeManagerValue(), <InboxRouteSurface />);
 const row = await screen.findByRole("option", { name: /Way back regression/ });
 fireEvent.contextMenu(row, { clientX: 100, clientY: 100 });
 const menu = screen.getByRole("dialog", { name: "Email actions for Way back regression" });
 const items = within(menu).getAllByRole("menuitem").map(item => item.textContent?.trim());
 expect(items[0]).toBe(label);
 expect(items).not.toContain("Snooze…");
});
