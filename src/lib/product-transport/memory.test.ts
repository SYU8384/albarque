import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/client";
import type { CalendarReview, PreparedMerge } from "@/lib/calendar-review-client";
import type { ManagerConversation } from "@/lib/manager-routines";
import type { ReviewPacketSummary } from "@/lib/types";
import { createMemoryTransport } from "./memory";
import type { ProductTransport } from "./types";

const signal = new AbortController().signal;
const colorReview = { comparison: { kind: "color", key: "color:e1", events: [], retainedId: "e1", fields: [], preserveNotes: "", warnings: [], schemeVersion: null, manualColor: false }, revision: "r1", dismissed: false } as CalendarReview;
const mergeReview = { ...colorReview, comparison: { ...colorReview.comparison, kind: undefined }, preview: { retainedId: "e1" }, previewKey: "k1", previewRevision: "p1" } as unknown as PreparedMerge;
const conversation = { id: "c1", title: "One", kind: "ordinary", titleSource: "manual", createdAt: "2026-11-21T00:00:00Z", updatedAt: "2026-11-21T00:00:00Z" } as ManagerConversation;

describe("the in-memory product transport", () => {
  it("is a ProductTransport, so a drift from the real shapes is a type error", () => {
    const transport: ProductTransport = createMemoryTransport();
    expect(Object.keys(transport)).toEqual(expect.arrayContaining(["today", "updates", "conversations", "calendarReview"]));
  });

  it("answers Today from its seed, as a copy, reading live values on every call", async () => {
    let packets = [{ id: "p1", title: "One" }] as unknown as ReviewPacketSummary[];
    const transport = createMemoryTransport({ today: { proposals: () => packets } });
    const first = await transport.today.proposals(signal);
    first[0].title = "Changed by the caller";
    expect((await transport.today.proposals(signal))[0].title).toBe("One");
    packets = [];
    expect(await transport.today.proposals(signal)).toEqual([]);
    expect(await transport.today.projects(signal)).toEqual([]);
    expect(await transport.today.calendar("a", "b", signal)).toEqual([]);
  });

  it("reports inbox pages and refuses an email it does not hold", async () => {
    const transport = createMemoryTransport({ today: { inbox: [{ id: "m1" }] as never } });
    const pages: unknown[] = [];
    expect(await transport.today.inboxAll(signal, page => pages.push(page))).toHaveLength(1);
    expect(pages).toHaveLength(1);
    expect((await transport.today.inboxFirstPage(signal)).messages).toHaveLength(1);
    expect((await transport.today.emailDetail("m1", signal)).id).toBe("m1");
    await expect(transport.today.emailDetail("nope", signal)).rejects.toMatchObject({ status: 404 });
  });

  it("keeps Updates changes it was asked to make", async () => {
    const transport = createMemoryTransport({ updates: { state: { conversationId: "u", paused: false, readAt: "2026-11-20T00:00:00Z", unread: 3, dismissedEventIds: [], available: true } } });
    expect((await transport.updates.patch({ action: "pause" })).paused).toBe(true);
    await transport.updates.patch({ action: "dismiss", eventId: "e1" });
    await transport.updates.patch({ action: "dismiss", eventId: "e1" });
    const read = await transport.updates.patch({ action: "read" });
    expect(read).toMatchObject({ paused: true, unread: 0, dismissedEventIds: ["e1"] });
    expect(await transport.today.updatesState(signal)).toEqual({ conversationId: "u", readAt: read.readAt, dismissedEventIds: ["e1"] });
    expect(await transport.updates.history(undefined, signal)).toMatchObject({ conversationId: "u", messages: [], nextCursor: null });
  });

  it("lists and reads conversations, and fails an unknown one like the route", async () => {
    const transport = createMemoryTransport({ conversations: { list: [conversation], messages: { c1: [{ id: "m", role: "user", body: "hi" }] } } });
    expect(await transport.conversations.list()).toEqual([conversation]);
    expect(await transport.conversations.list("x", true)).toEqual([]);
    expect((await transport.conversations.get("c1")).messages).toHaveLength(1);
    const missing = await transport.conversations.get("zz", "Could not load.").catch(error => error);
    expect(missing).toBeInstanceOf(ApiError);
    expect(missing).toMatchObject({ status: 404, message: "Could not load." });
    expect(await transport.chat.runs()).toEqual([]);
  });

  describe("calendar review", () => {
    const seeded = () => createMemoryTransport({ calendarReviews: { color: { e1: colorReview }, merge: { m1: mergeReview, m2: { resolution: "already_resolved" } } } });

    it("decides a color once, against the reviewed revision", async () => {
      const { calendarReview, decisions } = seeded();
      await expect(calendarReview.decideColor("e1", "apply_color", "stale")).rejects.toMatchObject({ kind: "unavailable" });
      expect(await calendarReview.decideColor("e1", "keep_color", "r1")).toBe("color_kept");
      expect(decisions.color.get("e1")).toBe("color_kept");
      expect((await calendarReview.loadColor("e1")).dismissed).toBe(true);
      await expect(calendarReview.decideColor("e1", "apply_color", "r1")).rejects.toMatchObject({ kind: "unavailable" });
      await expect(calendarReview.loadColor("unknown")).rejects.toMatchObject({ kind: "unavailable" });
    });

    it("prepares and decides a merge, and says so when the review moved on", async () => {
      const { calendarReview, decisions } = seeded();
      expect(await calendarReview.prepareMerge("m2", "en")).toEqual({ resolution: "already_resolved" });
      const prepared = await calendarReview.prepareMerge("m1", "en");
      expect(prepared).toMatchObject({ review: { previewKey: "k1" } });
      const review = (prepared as { review: PreparedMerge }).review;
      await expect(calendarReview.decideMerge("m1", "apply", { ...review, revision: "old" })).rejects.toMatchObject({ kind: "changed" });
      expect(await calendarReview.decideMerge("m1", "keep_both", review)).toEqual({ status: "kept_both" });
      expect(decisions.merge.get("m1")).toBe("kept_both");
      await expect(calendarReview.decideMerge("m1", "apply", review)).rejects.toMatchObject({ kind: "unavailable" });
    });
  });

  it("records every call in order and fails the next call of an operation once on request", async () => {
    const transport = createMemoryTransport();
    transport.fail("updates.state", new Error("down"));
    await expect(transport.updates.state()).rejects.toThrow("down");
    await expect(transport.updates.state()).resolves.toMatchObject({ available: true });
    await transport.chat.runs();
    expect(transport.calls.map(call => call.op)).toEqual(["updates.state", "updates.state", "chat.runs"]);
  });

  describe("chat", () => {
    const request = (clientTurnId: string, userMessage = "hi") => ({ mode: "chat" as const, conversationId: "c1", clientTurnId, userMessage, clientTimeZone: "UTC" });

    it("admits a run under its request ID once, however often it is submitted", async () => {
      const { chat } = createMemoryTransport();
      const first = await chat.submit(request("t1"));
      expect(await chat.submit(request("t1"))).toEqual(first);
      expect(await chat.runs()).toEqual([first]);
      expect(first).toMatchObject({ clientTurnId: "t1", conversationId: "c1", status: "succeeded" });
    });

    it("lets a seed decide admission, and retries a known run", async () => {
      const transport = createMemoryTransport({ chat: { submit: payload => { if (payload.userMessage === "no") throw new Error("refused"); return { id: "r", conversationId: payload.conversationId, clientTurnId: payload.clientTurnId, status: "queued", updatedAt: "2026-11-21T00:00:00Z", retryable: false }; } } });
      await expect(transport.chat.submit(request("t1", "no"))).rejects.toThrow("refused");
      const run = await transport.chat.submit(request("t2"));
      expect(await transport.chat.retry(run.id)).toMatchObject({ id: "r", status: "queued" });
      await expect(transport.chat.retry("unknown")).rejects.toMatchObject({ status: 404 });
    });
  });

  it("keeps a project chat's messages, runs and undone updates", async () => {
    const transport = createMemoryTransport({ projectChats: { p1: { messages: [], run: null, context: null, updates: [{ id: "u1" }] as never } } });
    const { projectChat } = transport;
    const run = await projectChat.send("p1", { requestId: "r1", message: "note", locale: "en", timeZone: "UTC" });
    expect(await projectChat.load("p1")).toMatchObject({ run, messages: [{ id: "r1", role: "user", body: "note" }] });
    await projectChat.undo("p1", "u1");
    expect((await projectChat.load("p1")).updates[0].undoneAt).toBeTruthy();
    await expect(projectChat.undo("p1", "nope")).rejects.toMatchObject({ status: 409 });
    expect(await projectChat.readNotes("p1", new File(["text"], "n.txt"))).toEqual({ filename: "n.txt", text: "text" });
    expect((await projectChat.load("other")).messages).toEqual([]);
  });

  it("removes a reviewed schedule date once, against its revision", async () => {
    const proposal = { occurrence: { id: "google:1", title: "Seminar", startsAt: "2026-11-21T00:00:00Z", seriesId: "s" }, reason: "r", evidence: [] } as never;
    const { scheduleReview, decisions } = createMemoryTransport({ scheduleReviews: { f: [proposal] } });
    expect(await scheduleReview.loadSaved("f")).toHaveLength(1);
    await expect(scheduleReview.loadSaved("unknown")).rejects.toThrow();
    const [live] = await scheduleReview.loadLive("f", ["google:1"]);
    expect(live.available).toBe(true);
    expect(await scheduleReview.loadLive("f", ["other"])).toEqual([]);
    expect(await scheduleReview.remove("f", "google:1", "stale")).toBe("unverified");
    expect(await scheduleReview.remove("f", "google:1", live.revision!)).toBe("deleted");
    expect(decisions.removed.has("f:google:1")).toBe(true);
    expect((await scheduleReview.loadLive("f", ["google:1"]))[0].available).toBe(false);
    expect(await scheduleReview.remove("f", "google:1", live.revision!)).toBe("unverified");
  });

  it("answers Update threads and the unread count from its seed", async () => {
    const transport = createMemoryTransport({ updates: { messageHistory: id => [{ id, role: "assistant", body: "b" }] } });
    expect(await transport.updates.messageHistory("m1")).toEqual({ messages: [{ id: "m1", role: "assistant", body: "b" }] });
    expect(await transport.updates.unread()).toEqual({ unread: 0 });
  });

  describe("steering for tests", () => {
    it("answers differently once or until replaced, without touching the seed", async () => {
      const transport = createMemoryTransport({ today: { proposals: [{ id: "p1" }] as never } });
      transport.respond("today.proposals", () => [{ id: "once" }], { once: true });
      expect((await transport.today.proposals(signal))[0].id).toBe("once");
      expect((await transport.today.proposals(signal))[0].id).toBe("p1");
      transport.respond("today.proposals", () => Promise.reject(new Error("down")));
      await expect(transport.today.proposals(signal)).rejects.toThrow("down");
      await expect(transport.today.proposals(signal)).rejects.toThrow("down");
    });

    it("holds matching calls until released, oldest first", async () => {
      const transport = createMemoryTransport();
      const gate = transport.hold("chat.runs");
      const order: number[] = [];
      const first = transport.chat.runs().then(() => order.push(1));
      const second = transport.chat.runs().then(() => order.push(2));
      await Promise.resolve();
      expect(gate.waiting).toBe(2);
      gate.release(); await first;
      expect(order).toEqual([1]);
      gate.releaseAll(); await second;
      expect(order).toEqual([1, 2]);
      await expect(transport.chat.runs()).resolves.toEqual([]);
    });

    it("holds only the calls a filter accepts", async () => {
      const transport = createMemoryTransport({ calendarReviews: { color: { a: colorReview, b: colorReview } } });
      const gate = transport.hold("calendarReview.loadColor", (id: string) => id === "b");
      await transport.calendarReview.loadColor("a");
      const held = transport.calendarReview.loadColor("b");
      await Promise.resolve();
      expect(gate.waiting).toBe(1);
      gate.release();
      await expect(held).resolves.toMatchObject({ revision: "r1" });
    });
  });

  it("opens a seeded email, or just its body, and fails an unknown one with the caller's message", async () => {
    const message = { id: "m1", subject: "S", bodyText: "Body", bodyHtml: "<p>Body</p>", hasBlockedRemoteImages: false, blockedRemoteImageCount: 0, thread: [] } as never;
    const { email } = createMemoryTransport({ email: { messages: [message] } });
    const fallbacks = { request: "Request failed.", missingMessage: "Missing." };
    expect(await email.message("m1", fallbacks)).toMatchObject({ id: "m1", subject: "S" });
    expect(await email.threadPage("m1", { offset: 20 }, fallbacks)).toMatchObject({ id: "m1" });
    await expect(email.threadPage("zz", { offset: 20 }, fallbacks)).rejects.toMatchObject({ status: 404 });
    expect(await email.body("m1", fallbacks)).toEqual({ bodyText: "Body", bodyHtml: "<p>Body</p>", hasBlockedRemoteImages: false, blockedRemoteImageCount: 0 });
    await expect(email.message("zz", fallbacks)).rejects.toMatchObject({ status: 404, message: "Missing." });
  });

  it("keeps mail account changes: primary, patches, disconnect, sync and the Outlook address check", async () => {
    const accounts = [{ id: "a1", email: "a@example.invalid", enabled: true, status: "connected" }, { id: "a2", email: "b@example.invalid", enabled: true, status: "connected" }] as never;
    const { mailAccounts, calls } = createMemoryTransport({ mailAccounts: { accounts, primaryAccountId: "a1", oauthAddressPending: true, senders: [{ accountId: "a1", accountEmail: "a@example.invalid", senders: [] }] } });
    const listed = await mailAccounts.list();
    expect(listed).toMatchObject({ ok: true, value: { enabled: true, primaryAccountId: "a1" } });
    expect(await mailAccounts.setPrimary("a2")).toMatchObject({ ok: true, value: { primaryAccountId: "a2" } });
    expect(await mailAccounts.setPrimary("zz")).toMatchObject({ ok: false, status: 404 });
    await mailAccounts.update("a1", { enabled: false, aiEnabled: false });
    expect(await mailAccounts.disconnect("a2", { purge: true })).toMatchObject({ ok: true, value: { purged: true } });
    const after = await mailAccounts.list();
    expect(after.ok && after.value.accounts).toMatchObject([{ id: "a1", enabled: false, aiEnabled: false }, { id: "a2", status: "disconnected" }]);
    expect(await mailAccounts.sync("a1")).toMatchObject({ ok: true });
    expect(await mailAccounts.oauthAddress.status()).toMatchObject({ ok: true, value: { pending: true } });
    await mailAccounts.oauthAddress.cancel();
    expect(await mailAccounts.oauthAddress.status()).toMatchObject({ value: { pending: false } });
    expect(await mailAccounts.senders()).toMatchObject({ ok: true, value: { groups: [{ accountId: "a1" }] } });
    expect(await mailAccounts.recoverGmailSenders({})).toMatchObject({ ok: true, value: { done: true } });
    expect(calls.map(call => call.op)).toContain("mailAccounts.disconnect");
  });

  it("keeps saved searches and the send queue it was asked to change, and applies a label preview to the ids it was given", async () => {
    const { emailTools } = createMemoryTransport({ emailTools: { sendQueue: { enabled: true, sends: [{ id: "s1" }, { id: "s2" }] as never }, labelPreviews: { l1: { scanned: 2, matched: 1, definition: "d", boundedTo: { days: 30 }, messages: [] } } } });
    const saved = await emailTools.searches.save({ name: "Mine", query: {} as never, expectedOwnerId: "u" });
    expect(saved).toMatchObject({ ok: true, value: { search: { name: "Mine" } } });
    expect(await emailTools.searches.list()).toMatchObject({ value: { searches: [{ name: "Mine" }] } });
    expect(await emailTools.searches.remove("memory-search-1", "u")).toMatchObject({ ok: true });
    expect(await emailTools.searches.remove("memory-search-1", "u")).toMatchObject({ ok: false, status: 404 });
    expect(await emailTools.sendQueue.cancel("s1")).toMatchObject({ ok: true });
    expect(await emailTools.sendQueue.list()).toMatchObject({ value: { enabled: true, sends: [{ id: "s2" }] } });
    expect(await emailTools.labels.previewRecent("l1")).toMatchObject({ ok: true, value: { preview: { matched: 1 } } });
    expect(await emailTools.labels.previewRecent("nope")).toMatchObject({ ok: false, status: 404 });
    expect(await emailTools.labels.applyPreview("l1", { messageIds: ["m1", "m2"], definition: "d" })).toMatchObject({ value: { result: { applied: 2, appliedMessageIds: ["m1", "m2"] } } });
    expect(await emailTools.mailingLists.act({ operation: "unsubscribe", ids: ["x"] })).toMatchObject({ value: { results: [{ id: "x", status: "request_sent" }] } });
    expect(await emailTools.sentConversation.status("d1")).toMatchObject({ ok: true, value: { triage: null } });
  });

  it("prepares and confirms an Update action once, and keeps draft jobs, dismissals and hidden news", async () => {
    const action = { id: "a1", kind: "task", title: "T", state: "review" };
    const { updateActions, calls } = createMemoryTransport({ updateActions: {
      states: { e1: { status: "succeeded", actions: [action] } as never },
      prepared: { "e1:a1": { action, packet: { updatedAt: "u1" } } as never },
      findingSources: { "f1:0": { title: "Source", body: "Body", changed: false } },
    } });
    expect(await updateActions.state("zz")).toMatchObject({ ok: false, status: 404 });
    expect(await updateActions.prepare("e1", "a1")).toMatchObject({ ok: true, value: { action: { id: "a1" } } });
    expect(await updateActions.confirm("e1", { actionId: "a1", fields: {} })).toMatchObject({ ok: true });
    expect(await updateActions.confirm("e1", { actionId: "a1", fields: {} })).toMatchObject({ ok: false, status: 409 });
    expect(await updateActions.state("e1")).toMatchObject({ value: { actions: [{ id: "a1", state: "saved" }] } });
    const queued = await updateActions.draftJobs.enqueue("e1");
    expect(queued).toMatchObject({ ok: true });
    expect(await updateActions.draftJobs.list()).toMatchObject({ value: { jobs: [{ eventId: "e1", status: "queued" }] } });
    expect(await updateActions.findings.source("f1", 0)).toMatchObject({ ok: true, value: { title: "Source" } });
    expect(await updateActions.findings.source("f1", 3)).toMatchObject({ ok: false });
    await updateActions.findings.dismiss("f1"); await updateActions.hideNews("m1");
    expect(calls.map(call => call.op)).toContain("updateActions.hideNews");
  });

  it("opens, answers and edits seeded proposals and relationship reviews, and serves the memory screens", async () => {
    const { proposals, memory } = createMemoryTransport({
      proposals: { packets: { p1: { id: "p1" } as never }, relationshipReviews: { p1: { packets: [] } as never } },
      memory: { dashboard: { topics: [] }, previews: { e1: { token: "t", title: "T", bodyMd: "B" } }, contactLinks: { e1: [{ contactId: "c1" }] } },
    });
    expect(await proposals.get("p1")).toMatchObject({ ok: true, value: { proposal: { id: "p1" } } });
    expect(await proposals.get("zz")).toMatchObject({ ok: false, status: 404 });
    expect(await proposals.answer("p1", { mutationId: "m", answer: "a", expectedUpdatedAt: "u", idempotencyKey: "k" })).toMatchObject({ value: { receipt: { status: "applied" } } });
    expect(await proposals.suggestionGroups.decide("g1", {})).toEqual({ proposalId: "memory-proposal-g1" });
    expect(await proposals.relationshipReview.read("p1")).toEqual({ packets: [] });
    await expect(proposals.relationshipReview.read("zz")).rejects.toMatchObject({ status: 404 });
    expect(await memory.dashboard("failed")).toEqual({ topics: [] });
    expect(await memory.suggestions.preview("e1", { answer: "a", expectedRevision: 1 }, "failed")).toEqual({ preview: { token: "t", title: "T", bodyMd: "B" } });
    expect(await memory.suggestions.preview("zz", { answer: "a", expectedRevision: 1 }, "failed")).toEqual({ preview: null });
    expect(await memory.contactLinks.list()).toMatchObject({ ok: true, value: { links: { e1: [{ contactId: "c1" }] } } });
    await expect(createMemoryTransport().memory.dashboard("Could not load memory.")).rejects.toMatchObject({ message: "Could not load memory." });
  });

  it("serves the workspace, capabilities, tasks, color scheme and note backups from its seed", async () => {
    const scheme = { scheme: { mode: "keywords" }, version: null, legacyVersion: null, source: "default" } as never;
    const { workspaceOps } = createMemoryTransport({ workspaceOps: { workspace: { id: "w" }, capabilities: { plan: { tier: "pro" } as never }, agentTasks: [{ id: "t1", status: "running" }] as never, colorScheme: scheme, noteBackups: [{ backupPath: "b1" }], restoredNote: { id: "n", bodyMd: "x", updatedAt: "u" } } });
    expect(await workspaceOps.workspace.get()).toEqual({ workspace: { id: "w" } });
    expect(await workspaceOps.capabilities({ workflow: "chat" })).toMatchObject({ ok: true, value: { plan: { tier: "pro" } } });
    expect((await workspaceOps.agentTasks.list()).tasks).toHaveLength(1);
    await workspaceOps.agentTasks.cancel("t1");
    expect((await workspaceOps.agentTasks.list()).tasks?.[0].status).toBe("cancelled");
    await expect(workspaceOps.agentTasks.cancel("zz")).rejects.toMatchObject({ status: 404 });
    expect(await workspaceOps.calendar.readScheme()).toEqual(scheme);
    expect((await workspaceOps.calendar.confirmScheme({ scheme: { mode: "off" } })).version).toMatch(/^memory-/);
    expect((await workspaceOps.notes.backups())).toMatchObject({ ok: true, value: { backups: [{ backupPath: "b1" }] } });
    expect(await workspaceOps.notes.restoreBackup("b1")).toMatchObject({ ok: true, value: { restoredNote: { id: "n" } } });
    expect(await workspaceOps.notes.assist({ action: "improve", text: "t", instructions: "", locale: "en" })).toMatchObject({ ok: false, status: 503 });
    await expect(createMemoryTransport().workspaceOps.workspace.get("Could not load.")).rejects.toMatchObject({ status: 404, message: "Could not load." });
  });

  it("serves relationship details, history, the graph, directory activity and tags from its seed", async () => {
    const { relationships } = createMemoryTransport({ relationships: { details: { c1: { relationship: { id: "c1" } } as never }, history: { c1: [{ id: "h1" }] as never }, tags: [{ id: "t1", label: "Seminar" }] as never, activity: { c1: [{ id: "a" }] } } });
    expect(await relationships.detail("c1")).toMatchObject({ ok: true, value: { relationship: { id: "c1" } } });
    expect(await relationships.detail("zz")).toMatchObject({ ok: false, status: 404 });
    expect(await relationships.history.list("c1")).toMatchObject({ ok: true, value: { events: [{ id: "h1" }] } });
    expect(await relationships.avatar.choose("c1", "automatic")).toMatchObject({ value: { available: false } });
    expect(await relationships.graph()).toMatchObject({ ok: true, value: { nodes: [], edges: [] } });
    expect(await relationships.activity()).toEqual({ activityByContact: { c1: [{ id: "a" }] } });
    expect((await relationships.tags.list()).tags).toEqual([{ id: "t1", label: "Seminar" }]);
  });

  it("serves Today item conversations, archived sources, task notes, focus and chat notes from its seed", async () => {
    const conversation = { conversationId: "c", message: { id: "m", role: "assistant", body: "b" }, standalone: false } as never;
    const { todayActions } = createMemoryTransport({ todayActions: { conversation: target => target.id === "u1" ? conversation : undefined, archivedSources: { k1: "m1" }, taskNotes: { t1: "Notes" }, chatNotes: { filename: "n.txt", text: "hi" } } });
    expect(await todayActions.conversation({ kind: "update", id: "u1" }, "en")).toEqual(conversation);
    await expect(todayActions.conversation({ kind: "update", id: "zz" }, "en")).rejects.toMatchObject({ status: 404 });
    expect(await todayActions.archivedEmailSource("k1", "S", "failed")).toEqual({ messageId: "m1" });
    await expect(todayActions.archivedEmailSource("zz", "S", "Could not load.")).rejects.toMatchObject({ message: "Could not load." });
    expect(await todayActions.taskNote("t1", "failed")).toEqual({ taskNote: { bodyMd: "Notes" } });
    expect(await todayActions.taskNote("t2", "failed")).toEqual({ taskNote: null });
    expect(await todayActions.focus({ day: "d", locale: "en", timeZone: "UTC", sources: [] })).toMatchObject({ ok: false, status: 503, code: "unavailable" });
    expect(await todayActions.readChatNotes(new File(["x"], "n.txt"))).toMatchObject({ ok: true, value: { text: "hi" } });
    expect((await todayActions.saveRequestAsTask({ messageId: "m", emailId: "e", title: "T" })).task).toMatchObject({ title: "T" });
  });

  it("serves reply senders, project links, revisions, follow-up tasks and setup diagnostics, and fails unseeded mailbox families as unavailable", async () => {
    const { emailTools, mailDrafts, calls } = createMemoryTransport({ emailTools: { replySenders: { m1: { fromEmail: "a@example.invalid", senders: ["a@example.invalid"] } }, projectLinks: { m1: [{ id: "p1" }] }, revision: "Better text", inboundLog: { messages: [{ id: "i1", sender: "s", subject: "x", received_at: "t" }], routeKey: "r" } } });
    expect(await emailTools.replySenders("m1")).toMatchObject({ ok: true, value: { fromEmail: "a@example.invalid" } });
    expect(await emailTools.replySenders("zz")).toMatchObject({ ok: false, status: 404 });
    expect(await emailTools.projectLinks.read("m1")).toEqual([{ id: "p1" }]);
    await expect(emailTools.projectLinks.read("zz")).rejects.toThrow("Project link request failed.");
    expect(await emailTools.revise("Draft")).toEqual({ revision: "Better text" });
    expect((await emailTools.followUpTask("m1", { title: "T", deadlineDate: "2026-12-01", expectedOwnerId: "u" })).task).toMatchObject({ title: "T" });
    expect(await emailTools.setup.welcome()).toMatchObject({ ok: true, value: { ok: true } });
    expect(await emailTools.setup.inboundLog()).toMatchObject({ value: { routeKey: "r" } });
    await expect(mailDrafts.getStandaloneDraft("d1")).rejects.toMatchObject({ status: 501 });
    expect(calls.map(call => call.op)).toContain("mailDrafts.getStandaloneDraft");
  });

  it("answers an unseeded mailbox family from a delegate, or from a test through respond", async () => {
    const delegate = { getStandaloneDraft: async () => ({ id: "d1" }) } as never;
    const withDelegate = createMemoryTransport({ delegate: { mailDrafts: delegate } as never });
    expect(await withDelegate.mailDrafts.getStandaloneDraft("d1")).toEqual({ id: "d1" });
    const steered = createMemoryTransport();
    steered.respond("mailInbox.getInboxUnreadCounts", () => ({ suggestions: 2 }));
    expect(await steered.mailInbox.getInboxUnreadCounts()).toEqual({ suggestions: 2 });
  });

  it("answers manager desk operations from a seeded body or function, and with 404 when unseeded", async () => {
    const { desk, calls } = createMemoryTransport({ desk: {
      "emailSetup.connectors.list": { connectors: [] },
      "emailSetup.drafts.patch": (draftId: string, body: { state?: string }) => Response.json({ draft: { id: draftId, state: body.state } }, { status: 200 }),
      "profile.read": new Response(JSON.stringify({ displayName: "Alex" }), { status: 200 }),
    } });
    expect(await (await desk.emailSetup.connectors.list()).json()).toEqual({ connectors: [] });
    const patched = await desk.emailSetup.drafts.patch("d1", { state: "rejected" });
    expect(patched.ok).toBe(true);
    expect(await patched.json()).toEqual({ draft: { id: "d1", state: "rejected" } });
    expect(await (await desk.profile.read()).json()).toEqual({ displayName: "Alex" });
    const missing = await desk.workspace.manualSetup();
    expect(missing.ok).toBe(false);
    expect(missing.status).toBe(404);
    expect(calls.map(call => call.op)).toEqual(["desk.emailSetup.connectors.list", "desk.emailSetup.drafts.patch", "desk.profile.read", "desk.workspace.manualSetup"]);
  });

  it("answers settings operations from seeded bodies keyed by family and path", async () => {
    const { app, calls } = createMemoryTransport({ desk: {
      "app.updatesPreferences.read": { preferences: { languageMode: "auto" } },
    } });
    expect(await (await app.updatesPreferences.read()).json()).toEqual({ preferences: { languageMode: "auto" } });
    const unseeded = await app.updatesPreferences.save({});
    expect(unseeded.status).toBe(404);
    expect(calls.map(call => call.op)).toEqual(["app.updatesPreferences.read", "app.updatesPreferences.save"]);
  });

  it("creates, renames and deletes conversations and serves routines and Today email suggestions", async () => {
    const { conversations, todayActions } = createMemoryTransport({ conversations: { routines: [{ id: "r1" }] as never }, todayActions: { emailDraft: body => body.subjectOnly ? { subject: "S", body: "" } : { subject: "S", body: "B" } } });
    const created = await conversations.create();
    expect(created.conversation?.id).toBe("memory-conversation-1");
    expect((await conversations.patch("memory-conversation-1", { title: "T" })).conversation).toMatchObject({ title: "T" });
    await expect(conversations.patch("zz", {}, "Could not update.")).rejects.toMatchObject({ status: 404, message: "Could not update." });
    await conversations.remove("memory-conversation-1");
    expect(await conversations.routines()).toEqual([{ id: "r1" }]);
    expect(await todayActions.emailDraftSuggestion({ target: {}, locale: "en", subjectOnly: true })).toEqual({ suggestion: { subject: "S", body: "" } });
  });

  it("serves seeded Projects reads and fails what is not seeded", async () => {
    const { projectsApi } = createMemoryTransport({ projectsApi: { list: { projects: [{ id: "p" }] }, details: { p: { project: { id: "p" } } } } });
    expect(await projectsApi.list()).toEqual({ projects: [{ id: "p" }] });
    expect(await projectsApi.read("p")).toEqual({ project: { id: "p" } });
    await expect(projectsApi.read("zz")).rejects.toThrow("Projects is temporarily unavailable.");
    await expect(projectsApi.correspondence("p")).rejects.toThrow("Projects is temporarily unavailable.");
    expect(await projectsApi.setStatus("p", { status: "archived", expectedUpdatedAt: "x" })).toMatchObject({ status: "archived" });
  });
});
