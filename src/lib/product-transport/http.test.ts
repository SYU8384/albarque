import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/client";
import { createHttpTransport } from "./http";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => { fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher); });
afterEach(() => { vi.unstubAllGlobals(); });
const urls = () => fetcher.mock.calls.map(([url]) => String(url));

describe("the HTTP product transport", () => {
  it("reads and changes Updates through the product routes", async () => {
    const transport = createHttpTransport("owner");
    fetcher.mockResolvedValueOnce(reply({ unread: 1 })).mockResolvedValueOnce(reply({ messages: [], nextCursor: null })).mockResolvedValueOnce(reply({ paused: true }));
    await transport.updates.state();
    await transport.updates.history("cursor 1");
    await transport.updates.patch({ action: "pause" });
    expect(urls()[0]).toMatch(/^\/api\/manager\/updates\?timeZone=/);
    expect(urls()[1]).toBe("/api/manager/updates/history?before=cursor%201");
    expect(fetcher.mock.calls[2][1]).toMatchObject({ method: "PATCH", body: JSON.stringify({ action: "pause" }) });
  });

  it("reads conversations and chat runs, failing with the route's message", async () => {
    const transport = createHttpTransport("owner");
    fetcher.mockResolvedValueOnce(reply({ conversations: [{ id: "c1" }] })).mockResolvedValueOnce(reply({ runs: [{ id: "r1" }] })).mockResolvedValueOnce(reply({ error: "Gone" }, 404));
    expect(await transport.conversations.list()).toEqual([{ id: "c1" }]);
    expect(await transport.chat.runs()).toEqual([{ id: "r1" }]);
    expect(urls()).toEqual(["/api/manager/conversations", "/api/manager/chat-runs"]);
    await expect(transport.conversations.get("c2", "Could not load.")).rejects.toBeInstanceOf(ApiError);
    expect(urls()[2]).toBe("/api/manager/conversations/c2");
  });

  it("reads Today through the same routes, loading the Today code only when first asked", async () => {
    const transport = createHttpTransport("owner");
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(reply({ packets: [{ id: "p1" }] }));
    expect(await transport.today.proposals(new AbortController().signal)).toEqual([{ id: "p1" }]);
    expect(urls()).toEqual(["/api/review"]);
  });

  it("sends calendar review decisions to the review route", async () => {
    const transport = createHttpTransport("owner");
    fetcher.mockResolvedValueOnce(reply({ status: "color_kept" }));
    expect(await transport.calendarReview.decideColor("a b", "keep_color", "r1")).toBe("color_kept");
    expect(urls()).toEqual(["/api/manager/updates/calendar-review?id=a%20b"]);
  });

  it("admits and retries chat runs through the chat-run routes, keeping the request ID the caller chose", async () => {
    const transport = createHttpTransport("owner");
    const payload = { mode: "chat" as const, conversationId: "c1", clientTurnId: "t1", userMessage: "hi", clientTimeZone: "UTC" };
    fetcher.mockResolvedValueOnce(reply({ run: { id: "r1" } }, 202)).mockResolvedValueOnce(reply({ run: { id: "r1", status: "queued" } })).mockResolvedValueOnce(reply({ error: "Busy" }, 429));
    expect(await transport.chat.submit(payload)).toEqual({ id: "r1" });
    expect(fetcher.mock.calls[0][0]).toBe("/api/manager/chat-runs");
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual(payload);
    expect(await transport.chat.retry("r1")).toEqual({ id: "r1", status: "queued" });
    expect(urls()[1]).toBe("/api/manager/chat-runs/r1/retry");
    await expect(transport.chat.submit(payload)).rejects.toMatchObject({ status: 429, message: "Busy" });
  });

  it("refuses an admission it cannot confirm", async () => {
    const transport = createHttpTransport("owner");
    fetcher.mockResolvedValueOnce(reply({}, 202));
    await expect(transport.chat.submit({ mode: "chat", conversationId: "c", clientTurnId: "t", userMessage: "x", clientTimeZone: "UTC" })).rejects.toThrow("Could not confirm acceptance");
  });

  it("reads one Update thread and the unread count", async () => {
    const transport = createHttpTransport("owner");
    fetcher.mockResolvedValueOnce(reply({ messages: [] })).mockResolvedValueOnce(reply({ unread: 3 }));
    await transport.updates.messageHistory("a b");
    expect(await transport.updates.unread()).toEqual({ unread: 3 });
    expect(urls()[0]).toBe("/api/manager/updates/history?message=a%20b");
    expect(urls()[1]).toMatch(/view=unread$/);
  });

  it("talks to the schedule review route: saved view, live dates, one removal", async () => {
    const transport = createHttpTransport("owner");
    fetcher.mockResolvedValueOnce(reply({ proposals: [{ x: 1 }] })).mockResolvedValueOnce(reply({ proposals: [{ y: 1 }] })).mockResolvedValueOnce(reply({ status: "deleted" })).mockResolvedValueOnce(reply({ status: "stale" }, 409));
    expect(await transport.scheduleReview.loadSaved("f 1")).toEqual([{ x: 1 }]);
    expect(await transport.scheduleReview.loadLive("f 1", ["a", "b"])).toEqual([{ y: 1 }]);
    expect(await transport.scheduleReview.remove("f 1", "a", "r1")).toBe("deleted");
    expect(await transport.scheduleReview.remove("f 1", "b", "r2")).toBe("unverified");
    expect(urls()).toEqual(["/api/manager/updates/schedule-review?id=f%201&view=saved", "/api/manager/updates/schedule-review?id=f%201&eventId=a&eventId=b", "/api/manager/updates/schedule-review?id=f%201", "/api/manager/updates/schedule-review?id=f%201"]);
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ eventId: "a", revision: "r1" });
    fetcher.mockResolvedValueOnce(reply({}, 500)).mockResolvedValueOnce(reply({}, 500));
    await expect(transport.scheduleReview.loadSaved("f")).rejects.toThrow();
    await expect(transport.scheduleReview.loadLive("f", ["a"])).rejects.toThrow("changed");
  });

  it("talks to a project chat route: read, submit, undo and notes", async () => {
    const transport = createHttpTransport("owner");
    fetcher.mockResolvedValueOnce(reply({ messages: [] })).mockResolvedValueOnce(reply({ run: { id: "r" } })).mockResolvedValueOnce(reply({ error: "No" }, 400)).mockResolvedValueOnce(reply({})).mockResolvedValueOnce(reply({ filename: "n.txt", text: "t" }));
    expect(await transport.projectChat.load("p/1")).toEqual({ messages: [] });
    const submission = { requestId: "r1", message: "hi", locale: "en", timeZone: "UTC" };
    expect(await transport.projectChat.send("p/1", submission)).toEqual({ id: "r" });
    await expect(transport.projectChat.send("p/1", submission)).rejects.toThrow("No");
    await transport.projectChat.undo("p/1", "u1");
    expect(await transport.projectChat.readNotes("p/1", new File(["t"], "n.txt"))).toEqual({ filename: "n.txt", text: "t" });
    expect(urls()).toEqual(["/api/projects/p%2F1/chat", "/api/projects/p%2F1/chat", "/api/projects/p%2F1/chat", "/api/projects/p%2F1/chat/undo", "/api/projects/p%2F1/chat/notes"]);
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual(submission);
  });

  it("opens one email or its body through the message route, keeping the route's message", async () => {
    const transport = createHttpTransport("owner");
    const fallbacks = { request: "Request failed.", missingMessage: "Missing." };
    fetcher.mockResolvedValueOnce(reply({ message: { id: "a b" } })).mockResolvedValueOnce(reply({ message: { bodyText: "t" } })).mockResolvedValueOnce(reply({ error: "Gone" }, 404)).mockResolvedValueOnce(reply({}));
    expect(await transport.email.message("a b", fallbacks, { signal: new AbortController().signal })).toEqual({ id: "a b" });
    expect(await transport.email.body("a b", fallbacks)).toEqual({ bodyText: "t" });
    expect(urls()).toEqual(["/api/email/messages/a%20b", "/api/email/messages/a%20b?view=body"]);
    await expect(transport.email.message("x", fallbacks)).rejects.toMatchObject({ status: 404, message: "Gone" });
    await expect(transport.email.message("x", fallbacks)).rejects.toMatchObject({ message: "Missing." });
  });

  it("talks to the mail account routes and describes failures as values", async () => {
    const { mailAccounts } = createHttpTransport("owner");
    fetcher.mockResolvedValueOnce(reply({ accounts: [], enabled: true })).mockResolvedValueOnce(reply({ code: "receiving_auth", error: "No" }, 422)).mockResolvedValueOnce(reply({ retryAfterMs: 5000 }, 429)).mockResolvedValueOnce(reply({})).mockResolvedValueOnce(reply({ pending: true }));
    expect(await mailAccounts.list()).toMatchObject({ ok: true, value: { enabled: true } });
    expect(await mailAccounts.connect({ provider: "imap" })).toMatchObject({ ok: false, status: 422, code: "receiving_auth", error: "No" });
    expect(await mailAccounts.recoverGmailSenders({ cursor: "c" })).toMatchObject({ ok: false, status: 429, body: { retryAfterMs: 5000 } });
    await mailAccounts.disconnect("a b", { purge: true });
    await mailAccounts.oauthAddress.status();
    expect(urls()).toEqual(["/api/email/accounts", "/api/email/accounts", "/api/email/gmail-sender-recovery", "/api/email/accounts/a%20b?purge=true", "/api/email/accounts/oauth/address"]);
    expect(fetcher.mock.calls[3][1]).toMatchObject({ method: "DELETE" });
  });

  it("talks to the email tool routes", async () => {
    const { emailTools } = createHttpTransport("owner");
    fetcher.mockResolvedValue(reply({}));
    await emailTools.labels.previewRecent("l1");
    await emailTools.labels.refinements.decide("l1", "p1", "approve");
    await emailTools.triageFeedback.submit("m1", { reason: "r", before: {}, after: {}, clientRequestId: "c" });
    await emailTools.searches.remove("a b", "u&1");
    await emailTools.sendQueue.cancel("s1");
    await emailTools.mailingLists.list("acc 1");
    await emailTools.mailingLists.messageBody("m 1");
    await emailTools.sentConversation.status("d 1");
    expect(urls()).toEqual(["/api/email/labels/l1/preview", "/api/email/labels/l1/refinements/p1/approve", "/api/email/messages/m1/triage-feedback", "/api/email/searches?id=a%20b&expectedOwnerId=u%261", "/api/email/send-queue/s1", "/api/email/mailing-lists?accountId=acc%201", "/api/email/messages/m%201?view=body&images=hide", "/api/email/conversations/sent/d%201"]);
    expect(fetcher.mock.calls[2][1]).toMatchObject({ method: "POST" });
    const failing = await (async () => { fetcher.mockResolvedValueOnce(reply({ error: "No" }, 422)); return emailTools.labels.previewRecent("l1"); })();
    expect(failing).toMatchObject({ ok: false, status: 422, error: "No" });
  });

  it("talks to the Update action routes: state, prepare, confirm, draft jobs, findings and hide-news", async () => {
    const { updateActions } = createHttpTransport("owner");
    fetcher.mockResolvedValue(reply({}));
    await updateActions.state("e 1");
    await updateActions.prepare("e 1", "a1");
    await updateActions.confirm("e 1", { actionId: "a1", fields: { title: "x" }, updateProject: false });
    await updateActions.draftJobs.list();
    await updateActions.draftJobs.enqueue("e 1");
    await updateActions.findings.dismiss("f1");
    await updateActions.findings.source("f 1", 2);
    await updateActions.hideNews("m1");
    expect(urls()).toEqual(["/api/manager/updates/events/e%201/actions", "/api/manager/updates/events/e%201/actions", "/api/manager/updates/events/e%201/actions", "/api/manager/updates/draft-jobs", "/api/manager/updates/events/e%201/draft-jobs", "/api/manager/updates/findings", "/api/manager/updates/findings?id=f%201&source=2", "/api/manager/updates/hide-news"]);
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ stage: "prepare", actionId: "a1" });
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ stage: "confirm", actionId: "a1", fields: { title: "x" }, updateProject: false });
  });

  it("talks to the proposal and memory routes", async () => {
    const { proposals, memory } = createHttpTransport("owner");
    fetcher.mockImplementation(async () => reply({ dashboard: { topics: [] }, links: {}, proposalId: "x" }));
    await proposals.get("p1");
    await proposals.answer("p1", { mutationId: "m", answer: "a", expectedUpdatedAt: "u", idempotencyKey: "k" });
    await proposals.patchContact("p1", { mutationId: "m" });
    await proposals.resolveIdentityConflicts("p1", { expectedUpdatedAt: "u", choices: {} });
    await proposals.suggestionGroups.decide("g1", { decision: "same" });
    await proposals.suggestionGroups.reconcile();
    await proposals.relationshipReview.read("p 1");
    await proposals.relationshipReview.approve("p 1", { packets: [], edits: {} });
    expect(await memory.dashboard("failed")).toEqual({ topics: [] });
    await memory.compose("x", "failed");
    await memory.patchEntry("e1", { a: 1 }, "failed");
    await memory.suggestions.preview("e1", { answer: "a", expectedRevision: 1 }, "failed");
    await memory.notebook.undo("c1", "failed");
    await memory.contactLinks.prepare();
    expect(urls()).toEqual(["/api/proposals/p1", "/api/proposals/p1/answer", "/api/proposals/p1/contact", "/api/proposals/p1/identity-conflicts", "/api/suggestion-groups/g1", "/api/suggestion-groups/reconcile", "/api/proposals/p%201/relationship-review", "/api/proposals/p%201/relationship-review", "/api/memory", "/api/memory/compose", "/api/memory/entries/e1", "/api/memory/suggestions/e1/preview", "/api/memory/notebook/changes/c1/undo", "/api/memory/contacts"]);
    expect(fetcher.mock.calls[2][1]).toMatchObject({ method: "PATCH" });
  });

  it("talks to the workspace routes", async () => {
    const { workspaceOps } = createHttpTransport("owner");
    fetcher.mockImplementation(async () => reply({ workspace: {}, tasks: [], scheme: {}, backups: [], restoredNote: {} }));
    await workspaceOps.workspace.get();
    await workspaceOps.workspace.patch({ a: 1 });
    await workspaceOps.capabilities({ workflow: "chat" });
    await workspaceOps.agentTasks.list();
    await workspaceOps.agentTasks.cancel("t 1");
    await workspaceOps.calendar.readScheme("failed");
    await workspaceOps.calendar.reviewScheme({ action: "review" });
    await workspaceOps.calendar.intake({ messages: [] });
    await workspaceOps.projectWorkspace.save("p 1", { action: "refresh" });
    await workspaceOps.notes.assist({ action: "a", text: "t", instructions: "", locale: "en" });
    await workspaceOps.notes.backups();
    await workspaceOps.notes.restoreBackup("b1");
    expect(urls()).toEqual(["/api/workspace", "/api/workspace", "/api/workspace/capabilities?workflow=chat", "/api/manager/tasks", "/api/manager/tasks/t%201/cancel", "/api/calendar/color-scheme/v2", "/api/calendar/color-scheme/v2", "/api/calendar/intake", "/api/projects/p%201/workspace", "/api/notes/assist", "/api/workspace/canonical-note-backups", "/api/workspace/canonical-note-backups/restore"]);
    expect(fetcher.mock.calls[1][1]).toMatchObject({ method: "PATCH" });
  });

  it("talks to the relationship routes", async () => {
    const { relationships } = createHttpTransport("owner");
    fetcher.mockImplementation(async () => reply({ events: [], tags: [], suggestions: [], activityByContact: {} }));
    await relationships.detail("c1");
    await relationships.patchEmail("c1", { emailAction: "add", email: "a@example.invalid" });
    await relationships.patchColor("c1", "red");
    await relationships.history.list("c1");
    await relationships.history.undo("c1", "h1");
    await relationships.avatar.choose("c 1", "initials");
    await relationships.avatar.upload("c 1", new File(["x"], "a.png", { type: "image/png" }));
    await relationships.graph();
    await relationships.activity();
    await relationships.tags.list();
    await relationships.tags.add("c1", "t1");
    expect(urls()).toEqual(["/api/relationships/c1", "/api/relationships/c1", "/api/relationships/c1", "/api/relationships/c1/history", "/api/relationships/c1/history", "/api/relationships/c%201/avatar", "/api/relationships/c%201/avatar", "/api/relationships/graph", "/api/relationships?view=activity", "/api/relationships/tags", "/api/relationships/c1/tags"]);
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({ color: "red" });
    expect(fetcher.mock.calls[6][1]).toMatchObject({ method: "POST", headers: { "Content-Type": "image/png" } });
  });

  it("talks to the Today routes", async () => {
    const { todayActions } = createHttpTransport("owner");
    fetcher.mockImplementation(async () => reply({ messageId: "m", task: {}, taskNote: null, conversationId: "c" }));
    await todayActions.conversation({ kind: "update", id: "u 1" }, "en");
    await todayActions.archivedEmailSource("k 1", "Sub", "failed");
    await todayActions.saveRequestAsTask({ messageId: "m", emailId: "e", title: "T" });
    await todayActions.taskNote("t 1", "failed");
    await todayActions.focus({ day: "d", locale: "en", timeZone: "UTC", sources: [] });
    await todayActions.readChatNotes(new File(["x"], "n.txt"));
    expect(urls()).toEqual(["/api/today/conversation?kind=update&id=u+1", "/api/email/messages/source?key=k+1&subject=Sub", "/api/manager/updates/todos", "/api/tasks/t%201", "/api/today/focus", "/api/today/chat/notes"]);
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ target: { kind: "update", id: "u 1" }, locale: "en" });
  });

  it("exposes the existing mailbox API modules as operation families", () => {
    const transport = createHttpTransport("owner");
    expect(typeof transport.mailMessages.runEmailMessageCommand).toBe("function");
    expect(typeof transport.mailDrafts.patchEmailDraft).toBe("function");
    expect(typeof transport.mailInbox.getInboxUnreadCounts).toBe("function");
    expect(typeof transport.approvalsApi.listApprovals).toBe("function");
  });

  it("talks to the reply sender, project link, revise, follow-up and setup routes", async () => {
    const { emailTools } = createHttpTransport("owner");
    fetcher.mockImplementation(async () => reply({ projects: [], revision: "r", task: {}, messages: [], routeKey: null, ok: true }));
    await emailTools.replySenders("m 1");
    await emailTools.projectLinks.read("m 1");
    await emailTools.projectLinks.change("m 1", { from: null, to: { id: "p" }, locale: "en" });
    await emailTools.revise("text");
    await emailTools.followUpTask("m 1", { title: "T", deadlineDate: "2026-12-01", expectedOwnerId: "u" });
    await emailTools.setup.welcome();
    await emailTools.setup.inboundLog();
    expect(urls()).toEqual(["/api/email/messages/m%201/manual-draft", "/api/email/messages/m%201/project-links", "/api/email/messages/m%201/project-links", "/api/email/revise", "/api/email/messages/m%201/follow-up-task", "/api/email/welcome", "/api/email/inbound-log"]);
    expect(fetcher.mock.calls[2][1]).toMatchObject({ method: "PATCH" });
  });

  it("talks to the manager desk routes with the same requests the workflows made", async () => {
    const { desk } = createHttpTransport("owner");
    fetcher.mockImplementation(async () => reply({}));
    await desk.emailSetup.connectors.list();
    await desk.emailSetup.connectors.save({ provider: "gmail", fromEmail: "a@example.invalid", smtpUsername: "a", smtpPassword: "p" });
    await desk.emailSetup.connectors.remove("gmail");
    await desk.emailSetup.forwardingConfirmation({ signal: new AbortController().signal });
    await desk.emailSetup.drafts.patch("d1", { replyMode: "reply" });
    await desk.emailSetup.drafts.send("d 1", { expectedUpdatedAt: "u" });
    await desk.emailSetup.messages.patchTriage("m1", { queue: "fyi" });
    await desk.emailSetup.messages.generateDraft("m1", { instructions: "x" });
    await desk.emailSetup.summaries.generate();
    await desk.emailSetup.verification.start();
    await desk.agent.run({ mode: "chat" });
    await desk.labels.decideProposal("l1", "approve", {});
    await desk.memoryEntry.patch("e1", { a: 1 });
    await desk.workspace.mutate({ action: "x" });
    await desk.workspace.context.read();
    await desk.profile.save({ displayName: "Alex" });
    expect(urls()).toEqual(["/api/email/connectors", "/api/email/connectors", "/api/email/connectors/gmail", "/api/email/forwarding/confirmation?provider=gmail", "/api/email/drafts/d1", "/api/email/drafts/d%201/send", "/api/email/messages/m1/triage", "/api/email/messages/m1/draft", "/api/email/summaries", "/api/email/verification", "/api/agent", "/api/email/labels/proposals/l1/approve", "/api/memory/entries/e1", "/api/workspace/mutations", "/api/manager/context", "/api/account/profile"]);
    expect(fetcher.mock.calls[0]).toHaveLength(1);
    expect(fetcher.mock.calls[4][1]).toEqual({ method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ replyMode: "reply" }) });
    expect(fetcher.mock.calls[2][1]).toEqual({ method: "DELETE" });
  });

  it("talks to the settings, sign-in and outreach routes", async () => {
    const { app } = createHttpTransport("owner");
    fetcher.mockImplementation(async () => reply({}));
    await app.updatesPreferences.read({ cache: "no-store" });
    await app.updatesPreferences.save({ languageMode: "ja" });
    await app.devices.remove({ all: true });
    await app.calendarGoogle.disconnect();
    await app.emailSettings.learning.forget("en");
    await app.danger.deleteAccount({ confirm: "x" });
    await app.auth.requestAccess({ email: "a@example.invalid" });
    await app.outreach.runs.start({ briefId: "b1" }, "key-1");
    await app.outreach.candidates.act("c1", "reject", { reason: "r" });
    expect(urls()).toEqual(["/api/manager/updates/preferences", "/api/manager/updates/preferences", "/api/manager/updates/devices", "/api/calendar/connectors/google", "/api/email/learning?language=en", "/api/account", "/api/auth/request-access", "/api/outreach/runs", "/api/outreach/candidates/c1/reject"]);
    expect(fetcher.mock.calls[7][1].headers).toMatchObject({ "Idempotency-Key": "key-1" });
    expect(fetcher.mock.calls[2][1]).toMatchObject({ method: "DELETE", body: JSON.stringify({ all: true }) });
  });

  it("talks to the conversation create, patch, delete and routine routes and the Today email suggestion route", async () => {
    const { conversations, todayActions } = createHttpTransport("owner");
    fetcher.mockImplementation(async () => reply({ conversation: {}, routines: [], suggestion: {} }));
    await conversations.create();
    await conversations.patch("c 1", { title: "T" });
    await conversations.remove("c 1");
    await conversations.routines("failed", true);
    await todayActions.emailDraftSuggestion({ target: { kind: "update", id: "u" }, locale: "en" });
    expect(urls()).toEqual(["/api/manager/conversations", "/api/manager/conversations/c 1", "/api/manager/conversations/c 1", "/api/manager/routines?includeDeleted=1", "/api/today/conversation/email-draft"]);
    expect(fetcher.mock.calls[1][1]).toMatchObject({ method: "PATCH" });
    expect(fetcher.mock.calls[2][1]).toMatchObject({ method: "DELETE" });
  });

  it("talks to the Projects routes with the screens' original requests", async () => {
    const { projectsApi } = createHttpTransport("owner");
    fetcher.mockImplementation(async () => reply({ ok: true }));
    await projectsApi.list(); await projectsApi.read("a b"); await projectsApi.correspondence("a"); await projectsApi.setStatus("a", { status: "archived", expectedUpdatedAt: "t" }); await projectsApi.remove("a");
    expect(urls()).toEqual(["/api/projects?summary=1", "/api/projects/a%20b", "/api/projects/a/correspondence", "/api/projects/a", "/api/projects/a"]);
    expect(fetcher.mock.calls[3][1]).toMatchObject({ method: "PATCH" });
    expect(fetcher.mock.calls[4][1]).toMatchObject({ method: "DELETE" });
    fetcher.mockImplementation(async () => reply({ error: "Nope" }, 400));
    await expect(projectsApi.list()).rejects.toThrow("Nope");
  });
  it("asks for an earlier page of the conversation with the offset and the image setting", async () => {
    const { email } = createHttpTransport("owner");
    fetcher.mockImplementation(async () => reply({ message: { id: "m 1", conversation: { messages: [] } } }));
    await email.threadPage("m 1", { offset: 20, hideImages: true }, { request: "r", missingMessage: "m" });
    await email.threadPage("m 1", { offset: 40 }, { request: "r", missingMessage: "m" });
    expect(urls()).toEqual(["/api/email/messages/m%201?thread_offset=20&images=hide", "/api/email/messages/m%201?thread_offset=40"]);
  });
  it("retries workspace startup and settings requests on a server error or a network failure, and returns the last answer", async () => {
    vi.useFakeTimers();
    try {
      const { desk } = createHttpTransport("owner");
      fetcher.mockImplementationOnce(async () => reply({ error: "down" }, 503)).mockImplementationOnce(async () => { throw new Error("fetch failed"); }).mockImplementationOnce(async () => reply({ workspace: { id: "w" } }));
      const pending = desk.workspace.startup();
      await vi.advanceTimersByTimeAsync(2000);
      expect(await (await pending).json()).toEqual({ workspace: { id: "w" } });
      expect(urls()).toEqual(Array(3).fill("/api/workspace?projection=startup"));
      fetcher.mockReset();
      fetcher.mockImplementation(async () => reply({ error: "Invalid." }, 400));
      const rejected = await desk.workspace.patchSettings({ a: 1 });
      expect(rejected.status).toBe(400);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher.mock.calls[0][1]).toMatchObject({ method: "PATCH", body: JSON.stringify({ settings: { a: 1 } }) });
      fetcher.mockReset();
      fetcher.mockImplementation(async () => reply({ error: "still down" }, 500));
      const last = desk.workspace.startup();
      await vi.advanceTimersByTimeAsync(2000);
      expect((await last).status).toBe(500);
      expect(fetcher).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });
});
