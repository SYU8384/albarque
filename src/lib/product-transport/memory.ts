import { ApiError } from "@/lib/api/client";
import type { ProjectsTransport } from "@/lib/projects-client";
import type { ManagerRoutine } from "@/lib/manager-routines";
import type { AppTransport } from "@/lib/app-client";
import type { ApiResponse, DeskTransport } from "@/lib/desk-client";
import type { WorkspaceTask } from "@/lib/types";
import type { TodayReviewConversation } from "@/lib/today-review-conversation";
import type { RelationshipTag, RelationshipTagSuggestion } from "@/lib/types";
import type { RelationshipDetailResponse, RelationshipUpdate } from "@/lib/relationships-client";
import type { PersonSuggestion } from "@/lib/relationship-people-suggestions";
import type { NoteBackup, RestoredNote } from "@/lib/workspace-ops-client";
import type { SavedCalendarScheme, SchemeReview } from "@/lib/calendar-scheme";
import type { CalendarIntakeResult } from "@/lib/calendar-intake";
import type { AiCapabilities } from "@/lib/ai-capabilities";
import type { AgentTask } from "@/lib/agent-execution";
import type { AccountPlan } from "@/lib/account-plan";
import type { MemoryContactLinks, MemoryPreview } from "@/lib/memory-client";
import type { ReviewPacket } from "@/lib/server/review-store";
import type { RelationshipReview } from "@/lib/relationship-review";
import type { SharedUpdateAction } from "@/lib/shared-update-actions";
import type { ProactiveDraftJob, ProactiveDraftResult } from "@/lib/proactive-draft-jobs";
import type { ProactiveActionState } from "@/lib/proactive-actions";
import type { Prepared, FindingSource } from "@/lib/update-actions-client";
import type { MailingListActivity, MailingListsResponse } from "@/lib/mailing-lists";
import type { LabelApplyResult, RecentLabelPreview, SavedSearch } from "@/lib/email-tools-client";
import type { SavedReply } from "@/lib/email-saved-replies";
import type { QueuedEmailSend } from "@/lib/email-send-queue";
import type { EmailLabelRefinementProposalResult, EmailTriageFeedback, EmailTriageV2 } from "@/lib/email-types";
import type { MailSenderGroup } from "@/lib/email-senders";
import type { RecentTriageStatus } from "@/lib/email-recent-triage";
import type { MailAccount } from "@/lib/email-accounts";
import type { MailAccountsPayload, MailboxSearchPayload } from "@/lib/mail-accounts-client";
import type { Outcome } from "@/lib/api/outcome";
import type { AgentChatRequest, UpdateHistoryPage } from "@/lib/api/manager";
import { CalendarReviewError, type CalendarReview, type ColorStatus, type PreparedMerge } from "@/lib/calendar-review-client";
import type { ManagerChatRun } from "@/lib/manager-chat-runs";
import type { ManagerConversation } from "@/lib/manager-routines";
import type { ProjectChatState } from "@/lib/project-chat";
import type { ScheduleDeletionProposal } from "@/lib/schedule-deletion-proposals";
import type { UpdatesState } from "@/lib/server/manager-updates";
import type { TodayGoogleCalendarEvent, TodayProject } from "@/lib/today-model";
import type { ChatMessage, InboxMessageDetail, InboxMessageListItem, ReviewPacketSummary } from "@/lib/types";
import type { ProductTransport } from "./types";

/**
 * The in-memory product transport: the one adapter Guidance's example workspace and tests share.
 *
 * It answers every operation from the seed it is given, as the product would, but from disposable
 * state: nothing here reaches an account, a provider or the network. Decisions change that state
 * (a decided review stays decided, a patched Updates feed stays patched, an admitted chat run stays
 * admitted under its request ID) so a walkthrough behaves consistently. Everything is cloned on the
 * way out, as a response would be. Seed values may be functions, read on every call, for state owned
 * elsewhere (the Guidance review sample).
 *
 * For tests it also records every call (`calls`, `callsOf`), can make an operation fail (`fail`),
 * answer differently (`respond`) or wait (`hold`) so ordering and in-flight states can be driven
 * without stubbing anything.
 *
 * Because it implements the same `ProductTransport` as the HTTP adapter, a change to a real shape
 * that the seed does not follow fails type checking instead of drifting.
 */

type Live<T> = T | (() => T);
const read = <T>(value: Live<T>): T => structuredClone(typeof value === "function" ? (value as () => T)() : value);

/** The operation families that are only wrappers of the existing API modules, which nothing seeds in memory yet. */
export type DelegatedFamily = "mailMessages" | "mailDrafts" | "mailLabels" | "mailTriageRules" | "mailActionJobs" | "mailGmail" | "mailInbox" | "approvalsApi" | "workApi" | "calendarApi" | "desk" | "app";

export type MemoryTransportSeed = {
  /**
   * Answer an unseeded family with another implementation (Guidance sends it to its sample routes);
   * without one, every call of that family is recorded and fails as unavailable.
   */
  delegate?: Pick<ProductTransport, DelegatedFamily>;
  today?: {
    proposals?: Live<ReviewPacketSummary[]>;
    projects?: Live<TodayProject[]>;
    /** `undefined` means the calendar cannot be read. */
    calendar?: Live<TodayGoogleCalendarEvent[] | undefined>;
    inbox?: Live<InboxMessageListItem[]>;
  };
  updates?: {
    state?: Live<UpdatesState>;
    history?: Live<UpdateHistoryPage>;
    /** The messages of one Update thread. */
    messageHistory?: (messageId: string) => ChatMessage[];
  };
  conversations?: { list?: Live<ManagerConversation[]>; messages?: Record<string, Live<ChatMessage[]>>; routines?: Live<ManagerRoutine[]> };
  chat?: {
    runs?: Live<ManagerChatRun[]>;
    /** Decide a submission. Throw to refuse it. Without it every request is admitted and finishes at once. */
    submit?: (payload: AgentChatRequest) => ManagerChatRun;
  };
  /** Emails the product can open, by id. */
  email?: { messages?: Live<InboxMessageDetail[]> };
  /** Connected mailboxes and what the account screens read about them. */
  mailAccounts?: MailAccountsPayload & { senders?: MailSenderGroup[]; oauthAddressPending?: boolean; recentTriage?: Record<string, RecentTriageStatus>; searchResults?: Record<string, InboxMessageListItem[]> };
  /** What the email tool screens read: label previews and refinements, saved searches, the send queue, mailing lists. */
  emailTools?: {
    labelPreviews?: Record<string, RecentLabelPreview>;
    labelRefinements?: Record<string, EmailLabelRefinementProposalResult[]>;
    triageFeedback?: EmailTriageFeedback;
    searches?: SavedSearch[];
    savedReplies?: SavedReply[];
    sendQueue?: { enabled?: boolean; sends?: QueuedEmailSend[] };
    mailingLists?: MailingListsResponse;
    mailingListActivity?: Record<string, MailingListActivity>;
    /** Reply sending addresses and project links by message id, the revision the assistant returns, the inbound diagnostics log. */
    replySenders?: Record<string, { fromEmail: string | null; senders?: string[]; warning?: string }>;
    projectLinks?: Record<string, unknown[]>;
    revision?: string;
    inboundLog?: { messages: Array<{ id: string; sender: string; subject: string; received_at: string }>; routeKey: string | null };
    sentTriage?: Record<string, EmailTriageV2>;
  };
  /** What each Update proposes to do: its state, the actions prepared for review, background draft jobs, finding sources. */
  updateActions?: {
    states?: Record<string, ProactiveActionState>;
    /** Prepared actions by `eventId:actionId`. */
    prepared?: Record<string, Prepared>;
    draftJobs?: ProactiveDraftJob[];
    findingSources?: Record<string, FindingSource>;
    /** Shared actions by source id, and the messages hidden from the feed. */
    sharedActions?: Live<SharedUpdateAction[]>;
    hiddenMessageIds?: string[];
    /** What adding an email, finding or event to the calendar would read, by `kind:id`. */
    ticketCalendar?: Record<string, Record<string, unknown>>;
  };
  /** Proposals the review screens open, and relationship reviews by proposal id. */
  proposals?: { packets?: Record<string, ReviewPacket>; relationshipReviews?: Record<string, RelationshipReview> };
  /** The memory dashboard the memory screens read, notebook revision, conflict previews by entry and contact links. */
  memory?: { dashboard?: unknown; previews?: Record<string, MemoryPreview>; contactLinks?: MemoryContactLinks };
  /** Account capabilities and plan, agent tasks, the calendar color scheme and intake, note backups. */
  workspaceOps?: {
    capabilities?: { ai?: AiCapabilities; plan?: AccountPlan };
    /** The workspace the product loads and saves. */
    workspace?: unknown;
    agentTasks?: AgentTask[];
    colorScheme?: SavedCalendarScheme;
    schemeReview?: SchemeReview;
    intake?: CalendarIntakeResult;
    noteAssist?: string;
    noteBackups?: NoteBackup[];
    restoredNote?: RestoredNote;
  };
  /** People and organizations: details by contact id, update history, the graph, directory activity and tags. */
  relationships?: {
    details?: Record<string, RelationshipDetailResponse>;
    history?: Record<string, RelationshipUpdate[]>;
    graph?: Record<string, unknown>;
    activity?: Record<string, unknown[]>;
    tags?: RelationshipTag[];
    tagSuggestions?: RelationshipTagSuggestion[];
    peopleSuggestions?: PersonSuggestion[];
  };
  /** Today items: conversations by `kind:id`, archived email sources by key, task notes, the focus assessment, chat note text. */
  todayActions?: {
    /** The conversation of a Today item, or nothing for an item the example does not have. */
    conversation?: (target: { kind: string; id: string }) => TodayReviewConversation | undefined;
    archivedSources?: Record<string, string>;
    taskNotes?: Record<string, string>;
    focus?: Record<string, unknown>;
    chatNotes?: { filename: string; text: string };
    /** The suggested email of a Today item. */
    emailDraft?: (body: { target: unknown; subjectOnly?: boolean }) => Record<string, unknown> | undefined;
  };
  /**
   * What the manager desk's workflows read, by operation path (for example `"emailSetup.connectors.list"`):
   * a body, or a function of the call's arguments returning a body or a `Response`. Anything unseeded
   * answers 404 `{ error }`. The same applies to the `app` (settings, sign-in) family, whose keys are prefixed with `app.`.
   */
  desk?: Record<string, unknown>;
  /** Projects: the list, each project with its activity, each project's correspondence. */
  projectsApi?: { list?: unknown; details?: Record<string, unknown>; correspondence?: Record<string, unknown> };
  projectChats?: Record<string, ProjectChatState>;
  calendarReviews?: {
    /** Color findings by id, each with its own revision. */
    color?: Record<string, CalendarReview>;
    /** Duplicate-entry findings by id: already resolved, or a preview to review. */
    merge?: Record<string, { resolution: string } | PreparedMerge>;
  };
  /** Dated-occurrence removal proposals by finding id. */
  scheduleReviews?: Record<string, ScheduleDeletionProposal[]>;
};

/** One operation the transport served, for assertions. */
export type MemoryTransportCall = { op: string; args: unknown[] };

/** Calls waiting at a `hold`. */
export type MemoryTransportHold = {
  /** How many matching calls are waiting. */
  readonly waiting: number;
  /** Let the oldest waiting call go on to be answered. */
  release(): void;
  /** Let every waiting call go, and stop holding. */
  releaseAll(): void;
};

export type MemoryTransport = ProductTransport & {
  /** Every operation served, in order. */
  readonly calls: readonly MemoryTransportCall[];
  /** The calls of one operation, for example `"updates.state"`. */
  callsOf(op: string): readonly MemoryTransportCall[];
  /** What was decided so far: color and merge statuses and removed dates, by finding id. */
  readonly decisions: { color: ReadonlyMap<string, ColorStatus>; merge: ReadonlyMap<string, string>; removed: ReadonlySet<string> };
  /** Make the next call of `op` reject with `error`. */
  fail(op: string, error: unknown): void;
  /** Answer `op` with `answer` instead of the seed: the next call only (`once`), or until replaced. It may return a promise or throw. */
  respond(op: string, answer: (...args: any[]) => unknown, options?: { once?: boolean }): void;
  /** Hold calls of `op` (those `when` accepts, if given) until released, to drive in-flight and ordering states. */
  hold(op: string, when?: (...args: any[]) => boolean): MemoryTransportHold;
};

const fileText = (file: File) => typeof file.text === "function" ? file.text() : new Promise<string>((done, fail) => { const reader = new FileReader(); reader.onload = () => done(String(reader.result)); reader.onerror = () => fail(reader.error); reader.readAsText(file); });
const ok = <T,>(value: T): Outcome<T> => ({ ok: true, status: 200, value });
const failed = (status: number, code?: string): Outcome<never> => ({ ok: false, status, body: code ? { code } : {}, ...(code ? { code } : {}) });
const isResolution = (value: { resolution: string } | PreparedMerge): value is { resolution: string } => !("preview" in value);
const emptyProjectChat: ProjectChatState = { messages: [], run: null, updates: [], context: null };

export function createMemoryTransport(seed: MemoryTransportSeed = {}): MemoryTransport {
  const calls: MemoryTransportCall[] = [];
  const failures = new Map<string, unknown[]>();
  const answers = new Map<string, Array<{ answer: (...args: any[]) => unknown; once: boolean }>>();
  const holds = new Map<string, Array<{ when?: (...args: any[]) => boolean; waiting: Array<() => void> }>>();
  const colorDecisions = new Map<string, ColorStatus>();
  const mergeDecisions = new Map<string, string>();
  const removedDates = new Set<string>();
  const runs = new Map<string, ManagerChatRun>();
  const projectChats = new Map<string, ProjectChatState>();

  /** Records the call, waits at a hold, then answers: a queued failure, a replacement, or the seed. */
  const serve = async <T>(op: string, args: unknown[], answer: () => T | Promise<T>): Promise<T> => {
    calls.push({ op, args });
    const queued = failures.get(op);
    if (queued?.length) throw queued.shift();
    for (const held of holds.get(op) ?? []) {
      if (held.when && !held.when(...args)) continue;
      await new Promise<void>(release => held.waiting.push(release));
      break;
    }
    const replacements = answers.get(op);
    if (replacements?.length) {
      const next = replacements[0];
      if (next.once) replacements.shift();
      return next.answer(...args) as T;
    }
    return answer();
  };

  const emptyUpdates: UpdatesState = { conversationId: "memory-updates", paused: false, readAt: new Date(0).toISOString(), unread: 0, dismissedEventIds: [], available: true };
  let updatesState: UpdatesState | undefined;
  const currentUpdates = () => updatesState ??= read(seed.updates?.state ?? emptyUpdates);
  const history = (): UpdateHistoryPage => read(seed.updates?.history ?? { conversationId: currentUpdates().conversationId, messages: [], nextCursor: null, readAt: currentUpdates().readAt });

  const inbox = () => read(seed.today?.inbox ?? []);
  const findEmail = (id: string, fallbacks: { request: string; missingMessage: string }): InboxMessageDetail => {
    const message = read(seed.email?.messages ?? []).find(item => item.id === id);
    if (!message) throw new ApiError(404, fallbacks.missingMessage);
    return message;
  };
  let accountState: { accounts: MailAccount[]; primaryAccountId: string | null } | undefined;
  const accounts = () => accountState ??= { accounts: structuredClone(seed.mailAccounts?.accounts ?? []), primaryAccountId: seed.mailAccounts?.primaryAccountId ?? null };
  let oauthPending = seed.mailAccounts?.oauthAddressPending ?? false;
  const findAccount = (id: string) => accounts().accounts.find(item => item.id === id);
  const tools = seed.emailTools;
  const followUpDates = new Map<string, string>();
  let searches: SavedSearch[] | undefined;
  const savedSearches = () => searches ??= structuredClone(tools?.searches ?? []);
  let replies: SavedReply[] | undefined;
  let replyCount = 0;
  const savedReplies = () => replies ??= structuredClone(tools?.savedReplies ?? []);
  let sends: QueuedEmailSend[] | undefined;
  const queued = () => sends ??= structuredClone(tools?.sendQueue?.sends ?? []);
  const proposals = (labelId: string) => structuredClone(tools?.labelRefinements?.[labelId] ?? []);
  const actionsSeed = seed.updateActions;
  const confirmed = new Set<string>();
  const ticketSaved = new Set<string>();
  const dismissedFindings = new Set<string>();
  const hiddenNews = new Set<string>();
  let jobs: ProactiveDraftJob[] | undefined;
  const draftJobs = () => jobs ??= structuredClone(actionsSeed?.draftJobs ?? []);
  let tasks: AgentTask[] | undefined;
  const agentTasks = () => tasks ??= structuredClone(seed.workspaceOps?.agentTasks ?? []);
  let scheme: SavedCalendarScheme | undefined;
  /**
   * A family of operations nothing has seeded yet: every call is recorded and fails like an
   * unavailable route, unless the test answers it with `respond`.
   */
  const unseeded = <Family extends object>(family: DelegatedFamily): Family => seed.delegate?.[family] as Family | undefined ?? new Proxy({}, {
    get: (_target, name) => typeof name === "symbol" ? undefined : (...args: unknown[]) => serve(family + "." + name, args, () => { throw new ApiError(501, family + "." + name + " is not seeded in the in-memory transport."); }),
  }) as Family;
  /** Operations that answer with a response: seeded by path, 404 otherwise. */
  const responseOps = (path: string[]): unknown => new Proxy(() => undefined, {
    get: (_target, name) => typeof name === "symbol" ? undefined : responseOps([...path, name]),
    apply: (_target, _this, args: unknown[]) => serve(path.join("."), args, (): ApiResponse => {
      const entry = seed.desk?.[(path[0] === "desk" ? "" : path[0] + ".") + path.slice(1).join(".")];
      if (entry === undefined) return Response.json({ error: path.slice(1).join(".") + " is not seeded in the in-memory transport." }, { status: 404 });
      const value = typeof entry === "function" ? (entry as (...a: unknown[]) => unknown)(...args) : entry instanceof Response ? entry.clone() : structuredClone(entry);
      return value instanceof Response ? value : Response.json(value);
    }),
  });
  const created: ManagerConversation[] = [];
  const conversations = () => read(seed.conversations?.list ?? []);
  const allRuns = (): ManagerChatRun[] => seed.chat?.runs ? read(seed.chat.runs) : structuredClone([...runs.values()]);
  const chatState = (projectId: string) => {
    if (!projectChats.has(projectId)) projectChats.set(projectId, structuredClone(seed.projectChats?.[projectId] ?? emptyProjectChat));
    return projectChats.get(projectId)!;
  };
  const admit = (payload: AgentChatRequest): ManagerChatRun => {
    const previous = runs.get(payload.clientTurnId);
    if (previous) return structuredClone(previous);
    const run: ManagerChatRun = { id: "memory-run-" + payload.clientTurnId, conversationId: payload.conversationId, clientTurnId: payload.clientTurnId, status: "succeeded", updatedAt: new Date().toISOString(), retryable: false };
    runs.set(payload.clientTurnId, run);
    return structuredClone(run);
  };
  const liveSchedule = (id: string, eventIds?: string[]) => (seed.scheduleReviews?.[id] ?? [])
    .filter(item => !eventIds || eventIds.includes(item.occurrence.id))
    .map(item => ({ ...structuredClone(item), revision: "memory-" + item.occurrence.id, available: !removedDates.has(id + ":" + item.occurrence.id) }));

  return {
    get calls() { return calls; },
    callsOf: op => calls.filter(call => call.op === op),
    decisions: { color: colorDecisions, merge: mergeDecisions, removed: removedDates },
    fail(op, error) { failures.set(op, [...(failures.get(op) ?? []), error]); },
    respond(op, answer, options) {
      const list = answers.get(op) ?? [];
      const once = options?.once === true;
      answers.set(op, once ? [...list, { answer, once }] : [{ answer, once }, ...list.filter(item => item.once)]);
    },
    hold(op, when) {
      const held = { when, waiting: [] as Array<() => void> };
      holds.set(op, [...(holds.get(op) ?? []), held]);
      return {
        get waiting() { return held.waiting.length; },
        release() { held.waiting.shift()?.(); },
        releaseAll() { holds.set(op, (holds.get(op) ?? []).filter(item => item !== held)); for (const release of held.waiting.splice(0)) release(); },
      };
    },
    today: {
      proposals: signal => serve("today.proposals", [signal], () => read(seed.today?.proposals ?? [])),
      projects: signal => serve("today.projects", [signal], () => read(seed.today?.projects ?? [])),
      calendar: (start, end, signal) => serve("today.calendar", [start, end, signal], () => read(seed.today?.calendar ?? [])),
      inboxFirstPage: signal => serve("today.inboxFirstPage", [signal], () => ({ messages: inbox(), nextCursor: null })),
      inboxAll: (signal, onPage) => serve("today.inboxAll", [signal, onPage], () => {
        const messages = inbox();
        if (messages.length) onPage(messages);
        return messages;
      }),
      emailDetail: (id, signal) => serve("today.emailDetail", [id, signal], () => {
        const message = inbox().find(item => item.id === id);
        if (!message) throw new ApiError(404, "No such email in the in-memory transport.");
        return message;
      }),
      updatesState: signal => serve("today.updatesState", [signal], () => {
        const { conversationId, readAt, dismissedEventIds } = structuredClone(currentUpdates());
        return { conversationId, readAt, dismissedEventIds };
      }),
      updatesHistory: (before, signal) => serve("today.updatesHistory", [before, signal], history),
    },
    updates: {
      unread: () => serve("updates.unread", [], () => ({ unread: currentUpdates().unread })),
      state: () => serve("updates.state", [], () => structuredClone(currentUpdates())),
      history: (before, signal) => serve("updates.history", [before, signal], history),
      messageHistory: (messageId, signal) => serve("updates.messageHistory", [messageId, signal], () => ({ messages: structuredClone(seed.updates?.messageHistory?.(messageId) ?? []) })),
      patch: body => serve("updates.patch", [body], () => {
        const state = currentUpdates();
        if (body.action === "pause") state.paused = true;
        if (body.action === "resume") state.paused = false;
        if (body.action === "read") { state.readAt = new Date().toISOString(); state.unread = 0; }
        if (body.action === "dismiss" && body.eventId && !state.dismissedEventIds.includes(body.eventId)) state.dismissedEventIds.push(body.eventId);
        return structuredClone(state);
      }),
    },
    conversations: {
      list: (fallbackMessage, archived = false) => serve("conversations.list", [fallbackMessage, archived], () => archived ? [] : conversations()),
      get: (id, fallbackMessage, signal) => serve("conversations.get", [id, fallbackMessage, signal], () => {
        const conversation = conversations().find(item => item.id === id);
        if (!conversation) throw new ApiError(404, fallbackMessage ?? "Conversation not found.");
        return { conversation, messages: read(seed.conversations?.messages?.[id] ?? []) };
      }),
      create: fallbackMessage => serve("conversations.create", [fallbackMessage], () => {
        const conversation = { id: "memory-conversation-" + (created.length + 1), title: "", kind: "ordinary", titleSource: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as ManagerConversation;
        created.push(conversation);
        return { conversation: structuredClone(conversation) };
      }),
      patch: (id, patch, fallbackMessage) => serve("conversations.patch", [id, patch, fallbackMessage], () => {
        const conversation = [...conversations(), ...created].find(item => item.id === id);
        if (!conversation) throw new ApiError(404, fallbackMessage ?? "Conversation not found.");
        return { conversation: { ...conversation, ...patch } as ManagerConversation };
      }),
      remove: (id, fallbackMessage) => serve("conversations.remove", [id, fallbackMessage], () => undefined),
      routines: (fallbackMessage, includeDeleted) => serve("conversations.routines", [fallbackMessage, includeDeleted], () => read(seed.conversations?.routines ?? [])),
    },
    chat: {
      runs: () => serve("chat.runs", [], allRuns),
      submit: payload => serve("chat.submit", [payload], () => {
        if (!seed.chat?.submit) return admit(payload);
        const run = structuredClone(seed.chat.submit(payload));
        runs.set(payload.clientTurnId, run);
        return run;
      }),
      retry: runId => serve("chat.retry", [runId], () => {
        const run = [...runs.values()].find(item => item.id === runId) ?? allRuns().find(item => item.id === runId);
        if (!run) throw new ApiError(404, "Run not found.");
        return { ...structuredClone(run), status: "queued" as const, error: undefined, retryable: false };
      }),
    },
    email: {
      message: (id, fallbacks, init) => serve("email.message", [id, fallbacks, init], () => findEmail(id, fallbacks)),
      threadPage: (id, query, fallbacks, init) => serve("email.threadPage", [id, query, fallbacks, init], () => findEmail(id, fallbacks)),
      body: (id, fallbacks, init) => serve("email.body", [id, fallbacks, init], () => {
        const { bodyText, bodyHtml, hasBlockedRemoteImages, blockedRemoteImageCount } = findEmail(id, fallbacks);
        return { bodyText, ...(bodyHtml === undefined ? {} : { bodyHtml }), hasBlockedRemoteImages, blockedRemoteImageCount };
      }),
    },
    mailAccounts: {
      outgoing: {
        read: signal => serve("mailAccounts.outgoing.read", [signal], () => ok({ profiles: [], identities: [] })),
        change: () => Promise.resolve(failed(400)),
      },
      list: signal => serve("mailAccounts.list", [signal], () => ok<MailAccountsPayload>({
        providers: structuredClone(seed.mailAccounts?.providers ?? {}), accounts: structuredClone(accounts().accounts), primaryAccountId: accounts().primaryAccountId,
        enabled: seed.mailAccounts?.enabled ?? true, additionalProviders: seed.mailAccounts?.additionalProviders ?? false })),
      setPrimary: accountId => serve("mailAccounts.setPrimary", [accountId], () => {
        if (!findAccount(accountId)) return failed(404);
        accounts().primaryAccountId = accountId;
        return ok({ primaryAccountId: accountId });
      }),
      connect: request => serve("mailAccounts.connect", [request], () => ok<Record<string, unknown>>({})),
      update: (accountId, patch) => serve("mailAccounts.update", [accountId, patch], () => {
        const account = findAccount(accountId);
        if (!account) return failed(404);
        Object.assign(account, patch);
        return ok<Record<string, unknown>>({});
      }),
      disconnect: (accountId, options) => serve("mailAccounts.disconnect", [accountId, options], () => {
        const account = findAccount(accountId);
        if (!account) return failed(404);
        Object.assign(account, { status: "disconnected" });
        return ok<Record<string, unknown>>({ purged: options?.purge === true });
      }),
      sync: (accountId, signal) => serve("mailAccounts.sync", [accountId, signal], () => findAccount(accountId) ? ok<Record<string, unknown>>({}) : failed(404)),
      search: (accountId, query, signal) => serve("mailAccounts.search", [accountId, query, signal], () => findAccount(accountId)
        ? ok<MailboxSearchPayload>({ messages: structuredClone(seed.mailAccounts?.searchResults?.[accountId] ?? []), imported: 0 })
        : failed(404)),
      oauthAddress: {
        status: signal => serve("mailAccounts.oauthAddress.status", [signal], () => ok({ pending: oauthPending })),
        submit: email => serve("mailAccounts.oauthAddress.submit", [email], () => { oauthPending = false; return ok<Record<string, unknown>>({}); }),
        cancel: () => serve("mailAccounts.oauthAddress.cancel", [], () => { oauthPending = false; return ok<Record<string, unknown>>({}); }),
      },
      recentTriage: {
        status: (accountId, signal) => serve("mailAccounts.recentTriage.status", [accountId, signal], () => ok({ recentTriage: structuredClone(seed.mailAccounts?.recentTriage?.[accountId] ?? null) })),
        cancel: accountId => serve("mailAccounts.recentTriage.cancel", [accountId], () => {
          const current = seed.mailAccounts?.recentTriage?.[accountId];
          if (current) current.status = "cancelled";
          return ok({ recentTriage: structuredClone(current ?? null) });
        }),
      },
      senders: signal => serve("mailAccounts.senders", [signal], () => ok({ groups: structuredClone(seed.mailAccounts?.senders ?? []) })),
      recoverGmailSenders: (request, signal) => serve("mailAccounts.recoverGmailSenders", [request, signal], () => ok({ scanned: 0, updated: 0, unavailable: 0, done: true })),
    },
    emailTools: {
      labels: {
        previewRecent: labelId => serve("emailTools.labels.previewRecent", [labelId], () => tools?.labelPreviews?.[labelId] ? ok({ preview: structuredClone(tools.labelPreviews[labelId]) }) : failed(404)),
        applyPreview: (labelId, body) => serve("emailTools.labels.applyPreview", [labelId, body], () => ok<{ result?: LabelApplyResult }>({ result: { applied: body.messageIds.length, appliedMessageIds: [...body.messageIds], skipped: 0 } })),
        refinements: {
          pending: labelId => serve("emailTools.labels.refinements.pending", [labelId], () => ok({ proposals: proposals(labelId) })),
          propose: (labelId, body) => serve("emailTools.labels.refinements.propose", [labelId, body], () => proposals(labelId)[0] ? ok({ proposal: proposals(labelId)[0] }) : failed(422)),
          decide: (labelId, proposalId, action) => serve("emailTools.labels.refinements.decide", [labelId, proposalId, action], () => proposals(labelId)[0] ? ok({ proposal: proposals(labelId)[0] }) : failed(404)),
        },
      },
      triageFeedback: {
        submit: (messageId, body) => serve("emailTools.triageFeedback.submit", [messageId, body], () => tools?.triageFeedback ? ok({ feedback: structuredClone(tools.triageFeedback) }) : failed(422)),
        decide: (messageId, feedbackId, action) => serve("emailTools.triageFeedback.decide", [messageId, feedbackId, action], () => tools?.triageFeedback ? ok({ feedback: structuredClone(tools.triageFeedback) }) : failed(404)),
      },
      searches: {
        list: signal => serve("emailTools.searches.list", [signal], () => ok({ enabled: true, searches: structuredClone(savedSearches()) })),
        save: body => serve("emailTools.searches.save", [body], () => {
          const entry = { id: "memory-search-" + (savedSearches().length + 1), name: body.name, query: body.query };
          savedSearches().push(entry);
          return ok({ search: { id: entry.id, name: entry.name } });
        }),
        remove: (searchId, owner) => serve("emailTools.searches.remove", [searchId, owner], () => {
          const before = savedSearches().length;
          searches = savedSearches().filter(entry => entry.id !== searchId);
          return searches.length < before ? ok<Record<string, unknown>>({}) : failed(404);
        }),
      },
      savedReplies: {
        list: signal => serve("emailTools.savedReplies.list", [signal], () => ok({ enabled: true, replies: structuredClone(savedReplies()) })),
        create: body => serve("emailTools.savedReplies.create", [body], () => {
          if (savedReplies().length >= 50) return failed(409, "limit");
          const { name, body: text, accountId, language, position } = body;
          const reply: SavedReply = { id: "memory-reply-" + (++replyCount), name, body: text, accountId, language, position: position ?? 0, updatedAt: new Date(0).toISOString() };
          savedReplies().push(reply);
          return ok({ reply: structuredClone(reply) });
        }),
        update: (replyId, body) => serve("emailTools.savedReplies.update", [replyId, body], () => {
          const reply = savedReplies().find(entry => entry.id === replyId);
          if (!reply) return failed(404);
          Object.assign(reply, { name: body.name, body: body.body, accountId: body.accountId, language: body.language, position: body.position ?? reply.position });
          return ok({ reply: structuredClone(reply) });
        }),
        remove: (replyId, owner) => serve("emailTools.savedReplies.remove", [replyId, owner], () => {
          const before = savedReplies().length;
          replies = savedReplies().filter(entry => entry.id !== replyId);
          return replies.length < before ? ok({ deleted: true }) : failed(404);
        }),
      },
      sendQueue: {
        list: signal => serve("emailTools.sendQueue.list", [signal], () => ok({ enabled: tools?.sendQueue?.enabled ?? true, sends: structuredClone(queued()) })),
        cancel: sendId => serve("emailTools.sendQueue.cancel", [sendId], () => {
          const before = queued().length;
          sends = queued().filter(send => send.id !== sendId);
          return sends.length < before ? ok<Record<string, unknown>>({}) : failed(404);
        }),
        release: sendId => serve("emailTools.sendQueue.release", [sendId], () => {
          const send = queued().find(item => item.id === sendId && item.state === "held");
          if (!send) return failed(409);
          sends = queued().filter(item => item.id !== sendId);
          return ok({ send: { ...structuredClone(send), state: "completed" as const, completedAt: new Date().toISOString() } });
        }),
        get: (sendId, signal) => serve("emailTools.sendQueue.get", [sendId, signal], () => {
          const send = queued().find(item => item.id === sendId);
          return send ? ok({ send: structuredClone(send) }) : failed(404);
        }),
      },
      mailingLists: {
        list: (accountId, signal) => serve("emailTools.mailingLists.list", [accountId, signal], () => ok<MailingListsResponse>(structuredClone(tools?.mailingLists ?? { lists: [], accounts: [], scans: [] } as unknown as MailingListsResponse))),
        act: action => serve("emailTools.mailingLists.act", [action], () => ok({ results: action.operation === "unsubscribe" ? action.ids.map(id => ({ id, status: "request_sent" })) : [] })),
        activity: (listId, offset, signal) => serve("emailTools.mailingLists.activity", [listId, offset, signal], () => ok<MailingListActivity>(structuredClone(tools?.mailingListActivity?.[listId] ?? { messages: [], nextOffset: null } as unknown as MailingListActivity))),
        messageBody: (messageId, signal) => serve("emailTools.mailingLists.messageBody", [messageId, signal], () => {
          const { bodyText, bodyHtml, hasBlockedRemoteImages, blockedRemoteImageCount } = findEmail(messageId, { request: "Request failed.", missingMessage: "Not found." });
          return ok({ message: { bodyText, ...(bodyHtml === undefined ? {} : { bodyHtml }), hasBlockedRemoteImages, blockedRemoteImageCount } });
        }),
      },
      replySenders: (messageId, signal) => serve("emailTools.replySenders", [messageId, signal], () => tools?.replySenders?.[messageId] ? ok(structuredClone(tools.replySenders[messageId])) : failed(404)),
      projectLinks: {
        read: (messageId, signal) => serve("emailTools.projectLinks.read", [messageId, signal], () => {
          if (!tools?.projectLinks?.[messageId]) throw new Error("Project link request failed.");
          return structuredClone(tools.projectLinks[messageId]);
        }),
        change: (messageId, body) => serve("emailTools.projectLinks.change", [messageId, body], () => {
          if (!tools?.projectLinks?.[messageId]) throw new Error("Project link request failed.");
          return structuredClone(tools.projectLinks[messageId]);
        }),
      },
      revise: (text, signal, instructions) => serve("emailTools.revise", instructions ? [text, signal, instructions] : [text, signal], () => ({ revision: tools?.revision ?? text })),
      followUpDate: (id, signal) => serve("emailTools.followUpDate", [id, signal], () => ({ date: followUpDates.get(id) ?? null })),
      clearFollowUp: (id, owner) => serve("emailTools.clearFollowUp", [id, owner], () => {
        followUpDates.delete(id);
        return { taskId: "memory-task-" + id };
      }),
      followUpTask: (id, body) => serve("emailTools.followUpTask", [id, body], () => {
        followUpDates.set(id, body.deadlineDate);
        return { task: { id: "memory-task-" + id, title: body.title, owner: "user", status: "open", sourceEmailMessageId: id, deadlineDate: body.deadlineDate } as WorkspaceTask };
      }),
      setup: {
        welcome: () => serve("emailTools.setup.welcome", [], () => ok({ ok: true })),
        inboundLog: () => serve("emailTools.setup.inboundLog", [], () => ok(structuredClone(tools?.inboundLog ?? { messages: [], routeKey: null }))),
      },
      sentConversation: { status: (draftId, signal) => serve("emailTools.sentConversation.status", [draftId, signal], () => ok({ triage: structuredClone(tools?.sentTriage?.[draftId] ?? null) })) },
    },
    updateActions: {
      state: (eventId, signal) => serve("updateActions.state", [eventId, signal], () => {
        const state = actionsSeed?.states?.[eventId];
        if (!state) return failed(404);
        const copy = structuredClone(state);
        copy.actions = copy.actions.map(action => confirmed.has(eventId + ":" + action.id) ? { ...action, state: "saved" as const } : action);
        return ok(copy);
      }),
      prepare: (eventId, actionId, signal) => serve("updateActions.prepare", [eventId, actionId, signal], () => {
        const prepared = actionsSeed?.prepared?.[eventId + ":" + actionId];
        return prepared ? ok(structuredClone(prepared)) : failed(404);
      }),
      confirm: (eventId, request) => serve("updateActions.confirm", [eventId, request], () => {
        const key = eventId + ":" + request.actionId;
        if (!actionsSeed?.prepared?.[key] || confirmed.has(key)) return failed(409);
        confirmed.add(key);
        return ok({ calendarSync: [] });
      }),
      draftJobs: {
        list: signal => serve("updateActions.draftJobs.list", [signal], () => ok({ jobs: structuredClone(draftJobs()) })),
        enqueue: eventId => serve("updateActions.draftJobs.enqueue", [eventId], () => {
          const job = { id: "memory-job-" + (draftJobs().length + 1), eventId, messageId: "memory-message-" + eventId, status: "queued" } as unknown as ProactiveDraftJob;
          draftJobs().push(job);
          return ok({ job } as unknown as ProactiveDraftResult);
        }),
      },
      findings: {
        dismiss: findingId => serve("updateActions.findings.dismiss", [findingId], () => { dismissedFindings.add(findingId); return ok<Record<string, unknown>>({}); }),
        source: (findingId, index) => serve("updateActions.findings.source", [findingId, index], () => {
          const source = actionsSeed?.findingSources?.[findingId + ":" + index];
          return source ? ok(structuredClone(source)) : failed(404);
        }),
      },
      actionState: (sources, messages, signal) => serve("updateActions.actionState", [sources, messages, signal], () => ok({ actions: read(actionsSeed?.sharedActions ?? []), hiddenMessageIds: (actionsSeed?.hiddenMessageIds ?? []).filter(id => messages.includes(id)) })),
      ticketCalendar: {
        read: (id, kind, options) => serve("updateActions.ticketCalendar.read", [id, kind, options], () => {
          const review = actionsSeed?.ticketCalendar?.[kind + ":" + id];
          return review ? ok(structuredClone(review) as Record<string, unknown>) : failed(404);
        }),
        save: (id, kind, request) => serve("updateActions.ticketCalendar.save", [id, kind, request], () => {
          const key = kind + ":" + id;
          const review = actionsSeed?.ticketCalendar?.[key];
          if (!review || review.revision !== request.revision || ticketSaved.has(key)) return failed(409);
          ticketSaved.add(key);
          return ok<Record<string, unknown>>({ saved: true });
        }),
      },
      hideNews: messageId => serve("updateActions.hideNews", [messageId], () => { hiddenNews.add(messageId); return ok<Record<string, unknown>>({}); }),
    },
    proposals: {
      get: packetId => serve("proposals.get", [packetId], () => seed.proposals?.packets?.[packetId] ? ok({ proposal: structuredClone(seed.proposals.packets[packetId]) }) : failed(404)),
      answer: (packetId, body) => serve("proposals.answer", [packetId, body], () => seed.proposals?.packets?.[packetId] ? ok({ receipt: { status: "applied" } }) : failed(404)),
      patchContact: (packetId, body) => serve("proposals.patchContact", [packetId, body], () => seed.proposals?.packets?.[packetId] ? ok({ proposal: structuredClone(seed.proposals.packets[packetId]) }) : failed(404)),
      resolveIdentityConflicts: (proposalId, body) => serve("proposals.resolveIdentityConflicts", [proposalId, body], () => undefined),
      suggestionGroups: {
        decide: (groupId, body) => serve("proposals.suggestionGroups.decide", [groupId, body], () => ({ proposalId: "memory-proposal-" + groupId })),
        reconcile: () => serve("proposals.suggestionGroups.reconcile", [], () => undefined),
      },
      relationshipReview: {
        read: proposalId => serve("proposals.relationshipReview.read", [proposalId], () => {
          const review = seed.proposals?.relationshipReviews?.[proposalId];
          if (!review) throw new ApiError(404, "Review not found.");
          return structuredClone(review);
        }),
        approve: (proposalId, body) => serve("proposals.relationshipReview.approve", [proposalId, body], () => undefined),
      },
    },
    memory: {
      dashboard: <T,>(fallbackMessage: string) => serve("memory.dashboard", [fallbackMessage], () => {
        if (seed.memory?.dashboard === undefined) throw new ApiError(0, fallbackMessage);
        return structuredClone(seed.memory.dashboard) as T;
      }),
      compose: <T,>(instruction: string, fallbackMessage: string) => serve("memory.compose", [instruction, fallbackMessage], () => ({ message: "", changes: [] as T[] })),
      patchEntry: (id, patch, fallbackMessage) => serve("memory.patchEntry", [id, patch, fallbackMessage], () => undefined),
      suggestions: {
        preview: (entryId, body, fallbackMessage) => serve("memory.suggestions.preview", [entryId, body, fallbackMessage], () => ({ preview: structuredClone(seed.memory?.previews?.[entryId] ?? null) })),
        resolve: (entryId, body, fallbackMessage) => serve("memory.suggestions.resolve", [entryId, body, fallbackMessage], () => undefined),
      },
      notebook: {
        edit: (body, fallbackMessage) => serve("memory.notebook.edit", [body, fallbackMessage], () => undefined),
        retry: fallbackMessage => serve("memory.notebook.retry", [fallbackMessage], () => undefined),
        undo: (changeId, fallbackMessage) => serve("memory.notebook.undo", [changeId, fallbackMessage], () => undefined),
      },
      contactLinks: {
        list: () => serve("memory.contactLinks.list", [], () => ok({ links: structuredClone(seed.memory?.contactLinks ?? {}) })),
        prepare: () => serve("memory.contactLinks.prepare", [], () => ok<Record<string, unknown>>({})),
      },
    },
    workspaceOps: {
      capabilities: options => serve("workspaceOps.capabilities", [options], () => ok(structuredClone(seed.workspaceOps?.capabilities ?? {}))),
      recordTodayVisit: mailRows => serve("workspaceOps.recordTodayVisit", [mailRows], () => ok({ ok: true })),
      workspace: {
        capabilities: () => serve("workspaceOps.workspace.capabilities", [], () => ({ ai: structuredClone(seed.workspaceOps?.capabilities?.ai ?? { available: false, permitted: false, reason: "not_entitled" }) as AiCapabilities })),
        get: <T,>(fallbackMessage?: string) => serve("workspaceOps.workspace.get", [fallbackMessage], () => {
          if (seed.workspaceOps?.workspace === undefined) throw new ApiError(404, fallbackMessage ?? "Workspace unavailable.");
          return { workspace: structuredClone(seed.workspaceOps.workspace) as T };
        }),
        patch: (body, fallbackMessage) => serve("workspaceOps.workspace.patch", [body, fallbackMessage], () => undefined),
      },
      agentTasks: {
        list: () => serve("workspaceOps.agentTasks.list", [], () => ({ tasks: structuredClone(agentTasks()), canStart: true })),
        cancel: taskId => serve("workspaceOps.agentTasks.cancel", [taskId], () => {
          const task = agentTasks().find(item => item.id === taskId);
          if (!task) throw new ApiError(404, "Task not found.");
          task.status = "cancelled" as AgentTask["status"];
        }),
      },
      calendar: {
        readScheme: (fallbackMessage, signal) => serve("workspaceOps.calendar.readScheme", [fallbackMessage, signal], () => {
          if (!seed.workspaceOps?.colorScheme) throw new ApiError(404, fallbackMessage ?? "Color scheme unavailable.");
          return structuredClone(scheme ??= seed.workspaceOps.colorScheme);
        }),
        reviewScheme: body => serve("workspaceOps.calendar.reviewScheme", [body], () => {
          if (!seed.workspaceOps?.schemeReview) throw new ApiError(422, "Review unavailable.");
          return structuredClone(seed.workspaceOps.schemeReview);
        }),
        confirmScheme: body => serve("workspaceOps.calendar.confirmScheme", [body], () => {
          if (!seed.workspaceOps?.colorScheme) throw new ApiError(404, "Color scheme unavailable.");
          scheme = { ...(scheme ?? structuredClone(seed.workspaceOps.colorScheme)), scheme: body.scheme as SavedCalendarScheme["scheme"], version: "memory-" + Date.now() };
          return structuredClone(scheme);
        }),
        intake: (body, signal) => serve("workspaceOps.calendar.intake", [body, signal], () => structuredClone(seed.workspaceOps?.intake ?? { reply: "", drafts: [] })),
      },
      projectWorkspace: { save: (projectId, body) => serve("workspaceOps.projectWorkspace.save", [projectId, body], () => ok<Record<string, unknown>>({})) },
      notes: {
        assist: (body, signal) => serve("workspaceOps.notes.assist", [body, signal], () => seed.workspaceOps?.noteAssist === undefined ? failed(503) : ok({ suggestion: seed.workspaceOps.noteAssist })),
        versions: (noteId, before) => serve("workspaceOps.notes.versions", [noteId, before], () => ({ versions: [], next: null })),
        version: (noteId, version) => serve("workspaceOps.notes.version", [noteId, version], () => { throw new Error("Version unavailable"); }),
        backups: () => serve("workspaceOps.notes.backups", [], () => ok({ backups: structuredClone(seed.workspaceOps?.noteBackups ?? []) })),
        restoreBackup: backupPath => serve("workspaceOps.notes.restoreBackup", [backupPath], () => seed.workspaceOps?.restoredNote ? ok({ restoredNote: structuredClone(seed.workspaceOps.restoredNote) }) : failed(404)),
      },
    },
    relationships: {
      detail: contactId => serve("relationships.detail", [contactId], () => seed.relationships?.details?.[contactId] ? ok(structuredClone(seed.relationships.details[contactId])) : failed(404)),
      patchEmail: (contactId, body) => serve("relationships.patchEmail", [contactId, body], () => ok<Record<string, unknown>>({})),
      patchColor: (contactId, color) => serve("relationships.patchColor", [contactId, color], () => undefined),
      patchFollowUp: (contactId, followUpDate) => serve("relationships.patchFollowUp", [contactId, followUpDate], () => undefined),
      history: {
        list: contactId => serve("relationships.history.list", [contactId], () => ok({ events: structuredClone(seed.relationships?.history?.[contactId] ?? []) })),
        undo: (contactId, auditEventId) => serve("relationships.history.undo", [contactId, auditEventId], () => ok<Record<string, unknown>>({})),
      },
      avatar: {
        choose: (contactId, action) => serve("relationships.avatar.choose", [contactId, action], () => ok({ available: action === "initials" })),
        upload: (contactId, file) => serve("relationships.avatar.upload", [contactId, file], () => ok<Record<string, unknown>>({})),
      },
      graph: signal => serve("relationships.graph", [signal], () => ok(structuredClone(seed.relationships?.graph ?? { nodes: [], edges: [] }))),
      activity: () => serve("relationships.activity", [], () => ({ activityByContact: structuredClone(seed.relationships?.activity ?? {}) })),
      tags: {
        list: signal => serve("relationships.tags.list", [signal], () => ({ tags: structuredClone(seed.relationships?.tags ?? []), suggestions: structuredClone(seed.relationships?.tagSuggestions ?? []) })),
        create: (label, contactId) => serve("relationships.tags.create", [label, contactId], () => undefined),
        add: (contactId, tagId) => serve("relationships.tags.add", [contactId, tagId], () => undefined),
        remove: (contactId, tagId) => serve("relationships.tags.remove", [contactId, tagId], () => undefined),
      },
      suggestions: {
        list: signal => serve("relationships.suggestions.list", [signal], () => ({ suggestions: structuredClone(seed.relationships?.peopleSuggestions ?? []) })),
        decide: body => serve("relationships.suggestions.decide", [body], () => (body.undo ? { undone: true } : { added: body.add?.length ?? 0, dismissed: body.dismiss?.length ?? 0, contacts: [], nameMatches: [] })),
      },
    },
    todayActions: {
      conversation: (target, locale) => serve("todayActions.conversation", [target, locale], () => {
        const conversation = seed.todayActions?.conversation?.(target);
        if (!conversation) throw new ApiError(404, "Example item unavailable");
        return structuredClone(conversation);
      }),
      completedEmailRequests: signal => serve("todayActions.completedEmailRequests", [signal], () => ({ requests: [] })),
      reopenCompletedEmailRequest: request => serve("todayActions.reopenCompletedEmailRequest", [request], () => {
        throw new ApiError(404, "Example item unavailable");
      }),
      archivedEmailSource: (key, subject, fallbackMessage, signal) => serve("todayActions.archivedEmailSource", [key, subject, fallbackMessage, signal], () => {
        const messageId = seed.todayActions?.archivedSources?.[key];
        if (!messageId) throw new ApiError(404, fallbackMessage);
        return { messageId };
      }),
      saveRequestAsTask: body => serve("todayActions.saveRequestAsTask", [body], () => ({ task: { id: "memory-task-" + body.messageId, title: body.title, status: "open", sourceId: body.messageId } as unknown as WorkspaceTask })),
      emailDraftSuggestion: (body, signal) => serve("todayActions.emailDraftSuggestion", [body, signal], () => {
        const suggestion = seed.todayActions?.emailDraft?.(body);
        if (!suggestion) throw new ApiError(404, "Example item unavailable");
        return { suggestion: structuredClone(suggestion) as never };
      }),
      taskNote: (taskId, fallbackMessage, signal) => serve("todayActions.taskNote", [taskId, fallbackMessage, signal], () => ({ taskNote: seed.todayActions?.taskNotes?.[taskId] === undefined ? null : { bodyMd: seed.todayActions.taskNotes[taskId] } })),
      focus: (body, signal) => serve("todayActions.focus", [body, signal], () => seed.todayActions?.focus ? ok(structuredClone(seed.todayActions.focus) as Record<string, unknown>) : failed(503, "unavailable")),
      readChatNotes: file => serve("todayActions.readChatNotes", [file], () => seed.todayActions?.chatNotes ? ok(structuredClone(seed.todayActions.chatNotes)) : failed(422)),
    },
    mailMessages: unseeded("mailMessages"), mailDrafts: unseeded("mailDrafts"), mailLabels: unseeded("mailLabels"), mailTriageRules: unseeded("mailTriageRules"),
    mailActionJobs: unseeded("mailActionJobs"), mailGmail: unseeded("mailGmail"), mailInbox: unseeded("mailInbox"),
    approvalsApi: unseeded("approvalsApi"), workApi: unseeded("workApi"), calendarApi: unseeded("calendarApi"),
    desk: seed.delegate?.desk ?? responseOps(["desk"]) as DeskTransport,
    app: seed.delegate?.app ?? responseOps(["app"]) as AppTransport,
    projectsApi: {
      list: signal => serve("projectsApi.list", [signal], () => { if (seed.projectsApi?.list === undefined) throw new Error("Projects is temporarily unavailable."); return structuredClone(seed.projectsApi.list) as never; }),
      read: (projectId, signal) => serve("projectsApi.read", [projectId, signal], () => { const value = seed.projectsApi?.details?.[projectId]; if (value === undefined) throw new Error("Projects is temporarily unavailable."); return structuredClone(value) as never; }),
      correspondence: (projectId, signal) => serve("projectsApi.correspondence", [projectId, signal], () => { const value = seed.projectsApi?.correspondence?.[projectId]; if (value === undefined) throw new Error("Projects is temporarily unavailable."); return structuredClone(value) as never; }),
      setStatus: (projectId, body) => serve("projectsApi.setStatus", [projectId, body], () => ({ status: body.status, updatedAt: new Date().toISOString() }) as never),
      remove: projectId => serve("projectsApi.remove", [projectId], () => undefined),
      matchEmails: body => serve("projectsApi.matchEmails", [body], () => ({ matches: [], more: false, guide: null, terms: [] }) as never),
      saveCorrespondence: (projectId, body) => serve("projectsApi.saveCorrespondence", [projectId, body], () => undefined),
      create: body => serve("projectsApi.create", [body], () => ({ id: String(body.id ?? "memory-project") }) as never),
    } satisfies ProjectsTransport,
    projectChat: {
      load: projectId => serve("projectChat.load", [projectId], () => structuredClone(chatState(projectId))),
      send: (projectId, submission) => serve("projectChat.send", [projectId, submission], () => {
        const state = chatState(projectId);
        const run = admit({ mode: "chat", conversationId: projectId, clientTurnId: submission.requestId, userMessage: submission.message, clientTimeZone: submission.timeZone });
        if (!state.messages.some(message => message.id === submission.requestId)) state.messages.push({ id: submission.requestId, role: "user", body: submission.message });
        state.run = run;
        return run;
      }),
      undo: (projectId, updateId) => serve("projectChat.undo", [projectId, updateId], () => {
        const update = chatState(projectId).updates.find(item => item.id === updateId);
        if (!update) throw new ApiError(409, "This project has changed.");
        update.undoneAt = new Date().toISOString();
      }),
      readNotes: (projectId, file) => serve("projectChat.readNotes", [projectId, file], async () => ({ filename: file.name, text: await fileText(file) })),
    },
    scheduleReview: {
      loadSaved: (id, signal) => serve("scheduleReview.loadSaved", [id, signal], () => {
        const saved = seed.scheduleReviews?.[id];
        if (!saved) throw new Error("unavailable");
        // Like the route: a removed date reads back as removed.
        return structuredClone(saved).map(item => removedDates.has(id + ":" + item.occurrence.id) ? { ...item, removal: "deleted" as const } : item);
      }),
      loadLive: (id, eventIds) => serve("scheduleReview.loadLive", [id, eventIds], () => liveSchedule(id, eventIds)),
      remove: (id, eventId, revision) => serve("scheduleReview.remove", [id, eventId, revision], () => {
        const live = liveSchedule(id, [eventId])[0];
        if (!live?.available || live.revision !== revision) return "unverified" as const;
        removedDates.add(id + ":" + eventId);
        return "deleted" as const;
      }),
    },
    calendarReview: {
      loadColor: (id, signal) => serve("calendarReview.loadColor", [id, signal], () => {
        const review = seed.calendarReviews?.color?.[id];
        if (!review) throw new CalendarReviewError("unavailable");
        return { ...structuredClone(review), dismissed: review.dismissed || colorDecisions.has(id) };
      }),
      decideColor: (id, action, revision) => serve("calendarReview.decideColor", [id, action, revision], () => {
        const review = seed.calendarReviews?.color?.[id];
        if (!review || review.revision !== revision || review.dismissed || colorDecisions.has(id)) throw new CalendarReviewError("unavailable");
        const status: ColorStatus = action === "apply_color" ? "color_applied" : "color_kept";
        colorDecisions.set(id, status);
        return status;
      }),
      prepareMerge: (id, locale, signal) => serve("calendarReview.prepareMerge", [id, locale, signal], () => {
        const review = seed.calendarReviews?.merge?.[id];
        if (!review) throw new CalendarReviewError("unavailable");
        return isResolution(review) ? { resolution: review.resolution } : { review: structuredClone(review) };
      }),
      decideMerge: (id, action, review) => serve("calendarReview.decideMerge", [id, action, review], () => {
        const live = seed.calendarReviews?.merge?.[id];
        if (!live || isResolution(live) || mergeDecisions.has(id)) throw new CalendarReviewError("unavailable");
        if (live.revision !== review.revision || live.previewKey !== review.previewKey) throw new CalendarReviewError("changed");
        const status = action === "apply" ? "completed" : "kept_both";
        mergeDecisions.set(id, status);
        return { status };
      }),
    },
  };
}
