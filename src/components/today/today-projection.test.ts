import { describe, expect, it } from "vitest";
import type { SharedUpdateAction } from "@/lib/shared-update-actions";
import type { TodayCalendarEvent, TodayProject } from "@/lib/today-model";
import type { ChatMessage, InboxMessageListItem, ReviewPacketSummary, WorkspaceCalendarItem, WorkspaceContact, WorkspaceTask } from "@/lib/types";
import { observeTodayProjection, projectTodayActivity, reconcileToday, todayFocusSources, wordFollowUps, type TodaySources } from "./today-projection";
import type { TodayState } from "./today-state";

const now = new Date(2026, 10, 9, 12);
const day = "2026-11-09";
const at = (hour: number, offsetDays = 0) => new Date(2026, 10, 9 + offsetDays, hour).toISOString();

function mail(id: string, overrides: Partial<InboxMessageListItem> = {}, triage: Partial<InboxMessageListItem["triage"]> = {}): InboxMessageListItem {
  return {
    id, sender: "Professor Chen", fromEmail: `${id}@example.edu`, subject: `Subject ${id}`,
    preview: "", cardPreview: "", receivedAt: at(9), workflowState: "suggestions",
    attachments: [], recipients: [], cardContentFlags: [], verificationMatched: false,
    recommendedAction: "reply", urgencyReasons: [], managerSentence: "", replyState: "none",
    workState: "none", linkedRecordCount: 0,
    triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "",
      suggestedAction: "Reply with the draft", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system",
      userLockedFields: [], version: 1, ...triage },
    ...overrides,
  };
}
const taskMail = (id: string, action: string) => mail(id, { recommendedAction: "create_work" }, { queue: "to_do", suggestedAction: action });

function proposal(id: string, overrides: Partial<ReviewPacketSummary> = {}) {
  return {
    id, title: `Proposal ${id}`, summary: "", reason: "", source: { type: "manual" }, status: "pending",
    updatedAt: at(10), mutations: [{ id: `${id}-m`, kind: "create_plan", title: "Plan" }],
    selectedMutationIds: [], dependencies: [], canApproveSelected: true, ...overrides,
  } as ReviewPacketSummary;
}

function updateTask(id: string, overrides: Partial<WorkspaceTask> = {}) {
  return { id, title: `Task ${id}`, status: "open", sourceType: "update", updatedAt: at(8), ...overrides } as WorkspaceTask;
}

function gapUpdate(id: string, sourceId: string, title = "Collaborator appointment", startsAt = at(10, 2)) {
  return {
    id, role: "assistant", body: "", createdAt: at(11),
    calendarGap: { sourceId, sourceVersion: "v1", event: { title, startsAt, timeZone: "UTC", location: "Campus" } },
    updateFinding: { id: `finding-${id}`, summary: "Your collaborator replied", significance: "", nextStep: "", urgent: false, sources: [] },
  } as unknown as ChatMessage;
}

const readyActions = (actions: SharedUpdateAction[] = []) => ({ actions, hiddenMessageIds: [], knownMessageIds: [], ready: true, error: false });

function sources(overrides: Partial<TodaySources> = {}): TodaySources {
  return {
    now, projects: [], calendarEvents: [], inboxMessages: [], pinnedEmails: [], proposals: [],
    updateActions: readyActions(),
    workspace: { tasks: [], calendarItems: [], contacts: [] },
    ...overrides,
  };
}
const handoffProject = (id: string, nextStep: string) => ({
  id, title: `Project ${id}`, status: "active", milestones: [],
  handoff: { state: "your_turn", status: "Ready", nextStep, sourceIds: [] },
}) as unknown as TodayProject;
const feed = (...messages: ChatMessage[]) => ({ messages, readAt: at(6), dismissedEventIds: [] });
const state = (overrides: Partial<TodayState> = {}): TodayState => ({ done: {}, dismissed: {}, cards: {}, ...overrides });

describe("Today reconciliation", () => {
  it("counts a project conflict once and keeps its reply target out of the Do next list", () => {
    const project = handoffProject("workshop","Ask the venue about Friday.");
    const handoff = {...project.handoff!, conflictReply:{messageId:"venue",sender:"Venue"}};
    const projection = reconcileToday(sources({projects:[{...project,handoff}]}));
    expect(projection.projectAttention[0].conflictReply).toEqual(handoff.conflictReply);
    expect(projectTodayActivity(projection, []).openCount).toBe(1);
    expect(projection.doNextCount).toBe(0);
  });
  it("counts each source once under its own card", () => {
    const projection = reconcileToday(sources({
      inboxMessages: [mail("m1")],
      proposals: [proposal("p1")],
      workspace: { tasks: [updateTask("t1")], contacts: [], calendarItems: [
        { id: "c1", title: "Research sync", kind: "call", startsAt: at(13), updatedAt: at(8) } as WorkspaceCalendarItem,
      ] },
    }));
    expect(projection.day).toBe(day);
    expect(projection.visibleWorkIds).toEqual(["task:t1"]);
    expect(projection.visibleMail.map(message => message.id)).toEqual(["m1"]);
    expect(projection.activeProposals.map(packet => packet.id)).toEqual(["p1"]);
    expect(projection.schedule.map(event => event.title)).toEqual(["Research sync"]);
    expect(projection.doNextCount).toBe(1);
    expect(projectTodayActivity(projection, []).openCount).toBe(2);
    expect(projection.mailIds).toHaveLength(2);
  });

  it("shows one Proposal per canonical identity and drops resolved ones", () => {
    const duplicated = [
      proposal("p1", { canonicalIdentityKey: "project:thesis" }),
      proposal("p2", { canonicalIdentityKey: "project:thesis" }),
      proposal("p3"), proposal("p4"), proposal("p5", { status: "approved" }),
    ];
    const projection = reconcileToday(sources({
      proposals: duplicated,
      state: state({
        done: { "proposal:p3": true },
        dismissed: { "proposal:p4": { key: "proposal:p4", card: "mail", title: "", dismissedAt: at(9) } },
      }),
    }));
    expect(projection.activeProposals.map(packet => packet.id)).toEqual(["p1"]);
  });

  it("hides the mail copy of a proposed task and keeps a reply request from the same source", () => {
    const projection = reconcileToday(sources({
      inboxMessages: [taskMail("m-task", "Submit the corrected form"), mail("m-reply")],
      proposals: [proposal("p1", {
        mutations: [{ id: "m", kind: "create_task", title: "Submit the form" }],
        sources: [{ id: "m-task" }, { id: "m-reply" }],
      } as Partial<ReviewPacketSummary>)],
    }));
    expect(projection.visibleMail.map(message => message.id)).toEqual(["m-reply"]);
    expect(projection.activeProposals).toHaveLength(1);
  });


  it("surfaces a calendar move as a proposal and hides its generic mail task", () => {
    const projection = reconcileToday(sources({
      inboxMessages: [taskMail("m-move", "Review the schedule change"), mail("m-reply")],
      proposals: [proposal("p-move", {
        source: { type: "email", messageId: "m-move" },
        mutations: [{ id: "m", kind: "update_calendar_item", title: "Joint seminar lunch",
          patch: { title: "Joint seminar lunch", startsAt: at(12, 5), allDay: false, location: "East Hall" } }],
      })],
    }));
    expect(projection.visibleMail.map(message => message.id)).toEqual(["m-reply"]);
    expect(projection.activeProposals.map(packet => packet.id)).toEqual(["p-move"]);
    expect(projection.doNextCount).toBe(0);
  });

  it("shows a request once when a project handoff already carries the same action from the same email", () => {
    const project = {
      id: "project-1", title: "Research proposal", status: "active", updatedAt: at(8), milestones: [],
      handoff: { state: "your_turn", status: "Needs your revision.", nextStep: "Upload the revised draft.", sourceIds: ["m-task"] },
    } as unknown as TodayProject;
    const inboxMessages = [taskMail("m-task", "Upload the revised draft."), taskMail("m-other", "Upload the signed contract.")];
    const projection = reconcileToday(sources({ projects: [project], inboxMessages }));
    expect(projection.projectAttention.map(item => item.id)).toEqual(["project-1"]);
    expect(projection.visibleMail.map(message => message.id)).toEqual(["m-other"]);
  });

  it("keeps saved to-dos that are due or pinned and leaves future ones out", () => {
    const tasks = [
      { id: "due", title: "Due", status: "open", deadlineDate: day, updatedAt: at(8) },
      { id: "later", title: "Later", status: "open", deadlineDate: "2026-11-20", updatedAt: at(8) },
      { id: "pinned", title: "Pinned", status: "open", deadlineDate: "2026-11-20", updatedAt: at(8) },
      { id: "finished", title: "Finished", status: "done", deadlineDate: day, updatedAt: at(8) },
    ] as WorkspaceTask[];
    const projection = reconcileToday(sources({
      workspace: { tasks, calendarItems: [], contacts: [] },
      state: state({ pinned: { "task:pinned": true } }),
    }));
    expect(projection.manualTasks.map(task => task.id).sort()).toEqual(["due", "pinned"]);
    expect(projection.visibleWorkIds.sort()).toEqual(["task:due", "task:pinned"]);
  });
});

describe("Today focus assessment", () => {
  const tasks = [updateTask("t1"), updateTask("t2"), updateTask("t3")];
  const base = (overrides: Partial<TodaySources> = {}) => sources({ workspace: { tasks, calendarItems: [], contacts: [] }, ...overrides });
  const reviewed = (input: TodaySources) => todayFocusSources(input);

  it("hides reviewed work the assessment left out, and nothing before an assessment exists", () => {
    const input = base();
    expect(reconcileToday(input).visibleWorkIds).toEqual(["task:t1", "task:t2", "task:t3"]);
    const projection = reconcileToday(input, {
      assessment: { work: [{ key: "task:t2", reason: "Due first" }], mail: [], assessedAt: at(11), incomplete: false },
      reviewedSources: reviewed(input),
    });
    expect(projection.visibleWorkIds).toEqual(["task:t2"]);
  });

  it("never hides pinned, saved-request or unreviewed work", () => {
    const saved = updateTask("saved", { sourceId: "update-1", sourceEmailMessageId: "m1" });
    const input = base({
      workspace: { tasks: [...tasks, saved], calendarItems: [], contacts: [] },
      state: state({ pinned: { "task:t1": true } }),
    });
    const projection = reconcileToday(input, {
      assessment: { work: [], mail: [], assessedAt: at(11), incomplete: false },
      reviewedSources: reviewed(input).filter(source => source.key !== "task:t3"),
    });
    expect(projection.visibleWorkIds.sort()).toEqual(["task:saved", "task:t1", "task:t3"]);
  });

  it("never hides mail, whatever the assessment says", () => {
    const input = base({ inboxMessages: [mail("m1")] });
    const projection = reconcileToday(input, {
      assessment: { work: [], mail: [], assessedAt: at(11), incomplete: false },
      reviewedSources: reviewed(input),
    });
    expect(projection.visibleMail.map(message => message.id)).toEqual(["m1"]);
  });

  it("reviews at most sixty sources without hiding the rest", () => {
    const many = Array.from({ length: 70 }, (_, index) => updateTask(`t${index}`));
    const input = sources({ workspace: { tasks: many, calendarItems: [], contacts: [] } });
    expect(todayFocusSources(input)).toHaveLength(60);
    expect(reconcileToday(input).visibleWorkIds).toHaveLength(70);
  });
});

describe("Today Update rows", () => {
  it("includes today's recurring findings without depending on proposal loading and leaves older reports to history", () => {
    const publication = { taskId: "schedule", runId: "check" };
    const current: ChatMessage = { id: "report", role: "assistant", body: "Newsletter digest", createdAt: at(9),
      recurringTaskMatches: [], recurringPublication: publication };
    const previous = { ...current, id: "older", createdAt: at(9, -1), recurringPublication: { ...publication, runId: "previous" } };
    const result = reconcileToday(sources({ updates: feed(current, previous), updateActions: { ...readyActions(), ready: false } }));
    expect([...result.updateRows]).toEqual([["report", "task"]]);
  });
  it("gives a current calendar gap a Proposal row once action state is known", () => {
    const updates = feed(gapUpdate("u1", "src-1"));
    expect([...reconcileToday(sources({ updates })).updateRows]).toEqual([["u1", "proposal"]]);
    const unknown = reconcileToday(sources({ updates, updateActions: { ...readyActions(), ready: false } }));
    expect(unknown.updateRows.size).toBe(0);
    expect(unknown.previewUpdates.map(message => message.id)).toEqual(["u1"]);
  });

  it("keeps dismissed schedule reviews out of the feed and counts on refresh while preserving published history", () => {
    const message = gapUpdate("review", "source");
    message.updateFinding!.calendarReview = { key: "seminar" };
    const updates = feed(message);
    const action: SharedUpdateAction = { id: "a", proposalId: "p", kind: "calendar", title: "Seminar", sourceIds: ["source"], state: "dismissed" };
    for (const updateActions of [{ ...readyActions(), ready: false }, { ...readyActions(), ready: false, error: true },
      readyActions([action, { ...action, id: "other", state: "saved" }])]) {
      const projection = reconcileToday(sources({ updates, updateActions }));
      expect(projection.updateRows.size).toBe(0);
      expect(projection.visibleUpdates).toEqual([]);
      expect(projection.latestUpdates).toEqual([]);
      expect(projection.unseenTotal).toBe(0);
      expect(updates.messages).toEqual([message]);
    }
    for (const actions of [[], [action, { ...action, state: "review" as const }]]) {
      expect(reconcileToday(sources({ updates, updateActions: readyActions(actions) })).updateRows.get("review")).toBe("conflict");
    }
    message.updateFinding!.calendarReview.hasDeletionProposals = true;
    expect(reconcileToday(sources({ updates, updateActions: readyActions([action]) })).updateRows.get("review")).toBe("conflict");
  });

  it("does not resurrect an older copy of a dismissed finding, but allows a newer open revision", () => {
    const original = gapUpdate("original", "source");
    original.updateFinding!.calendarReview = { key: "same-review" };
    const closed = { ...original, id: "closed", createdAt: at(12), updateFinding: { ...original.updateFinding!, dismissed: true } };
    const reopened = { ...original, id: "new-evidence", createdAt: at(13) };
    expect(reconcileToday(sources({ updates: feed(original, closed) })).updateRows.size).toBe(0);
    expect([...reconcileToday(sources({ updates: feed(original, closed, reopened) })).updateRows]).toEqual([["new-evidence", "conflict"]]);
  });

  it("skips a gap the calendar already contains", () => {
    const gap = gapUpdate("u1", "src-1");
    const calendarItems = [{ id: "c1", title: "Collaborator appointment", kind: "call",
      startsAt: gap.calendarGap!.event.startsAt, location: "Campus", updatedAt: at(8) } as WorkspaceCalendarItem];
    const projection = reconcileToday(sources({ updates: feed(gap), workspace: { tasks: [], calendarItems, contacts: [] } }));
    expect(projection.updateRows.size).toBe(0);
    expect(projection.latestUpdates).toHaveLength(0);
  });

  it("lets an Update stand for its Proposal, once, and stops counting that Proposal as unseen mail", () => {
    const action = { id: "a1", proposalId: "p1", title: "Save", kind: "task", state: "review", sourceIds: ["src-1"] } as SharedUpdateAction;
    const loadedState = state({ cards: {
      mail: { day, ids: ["proposal:p1"], unseen: ["proposal:p1"] },
      updates: { day, ids: ["u1"], unseen: ["u1"] },
    } });
    const initial = sources({ proposals: [proposal("p1")], state: loadedState, updateActions: readyActions([action]) });
    const before = projectTodayActivity(reconcileToday(initial), []);
    const projection = reconcileToday({
      ...initial,
      updates: feed(gapUpdate("u1", "src-1"), { ...gapUpdate("u2", "src-1"), createdAt: at(10) } as ChatMessage),
    });
    expect(projection.unseen.mail).toEqual([]);
    expect(projection.mailIds).toContain("proposal:p1");
    const after = projectTodayActivity(projection, []);
    expect(before.openCount).toBe(1);
    expect(after.openCount).toBe(1);
    expect(before.rows).toEqual([expect.objectContaining({ type: "proposal", key: "proposal:p1", unread: true })]);
    expect(after.rows).toEqual([expect.objectContaining({
      type: "update", key: "proposal:p1", unread: true, message: expect.objectContaining({ id: "u1" }),
    })]);
  });

  it("drops Updates the action state marks hidden", () => {
    const projection = reconcileToday(sources({
      updates: feed(gapUpdate("u1", "src-1")),
      updateActions: { ...readyActions(), hiddenMessageIds: ["u1"] },
    }));
    expect(projection.previewUpdates).toHaveLength(0);
  });
});

describe("Today schedule", () => {
  const calendarItems = [
    { id: "today", title: "Research sync", kind: "call", startsAt: at(13), updatedAt: at(8) },
    { id: "tomorrow", title: "Seminar", kind: "call", startsAt: at(10, 1), updatedAt: at(8) },
  ] as WorkspaceCalendarItem[];
  const workspace = { tasks: [], calendarItems, contacts: [] };

  it("returns both local days and defaults to today while something remains", () => {
    const projection = reconcileToday(sources({ workspace }));
    expect(projection.schedule.map(event => event.id)).toEqual(["today"]);
    expect(projection.scheduleTomorrow.map(event => event.id)).toEqual(["tomorrow"]);
    expect(projection.defaultScheduleDay).toBe("today");
  });

  it("defaults to tomorrow in the evening once today's events are over", () => {
    expect(reconcileToday(sources({ workspace, now: new Date(2026, 10, 9, 20) })).defaultScheduleDay).toBe("tomorrow");
  });
});

describe("Today Relationship follow-ups", () => {
  const contact = { id: "c1", label: "Clara", status: "active", nextFollowUpAt: day } as unknown as WorkspaceContact;
  const event = (id: string, title: string) => ({ id, title, startsAt: day, allDay: true, external: false }) as TodayCalendarEvent;

  it("shows a follow-up that came due earlier today, but not in tomorrow's list", () => {
    const overdue = { ...contact, id: "c2", label: "Overdue", nextFollowUpAt: "2026-11-01T12:00:00.000Z" } as unknown as WorkspaceContact;
    const projection = reconcileToday(sources({ workspace: { tasks: [], calendarItems: [], contacts: [overdue] } }));
    expect(projection.schedule.map(item => item.id)).toEqual(["relationship-follow-up:c2"]);
    expect(projection.scheduleTomorrow).toEqual([]);
  });

  it("names a follow-up event by the Relationship, leaving the wording to the page", () => {
    const projection = reconcileToday(sources({ workspace: { tasks: [], calendarItems: [], contacts: [contact] } }));
    expect(projection.schedule.map(item => [item.id, item.title])).toEqual([["relationship-follow-up:c1", "Clara"]]);
  });

  it("words only follow-ups, and orders the schedule by the words shown", () => {
    const events = [event("relationship-follow-up:c1", "Zed"), event("project-milestone:m1", "Workshop materials due")];
    // By name alone the follow-up sorts last; worded, "Follow up: Zed" sorts before "Workshop…".
    expect(events.map(item => item.title).sort((a, b) => a.localeCompare(b))).toEqual(["Workshop materials due", "Zed"]);
    const worded = wordFollowUps(events, name => `Follow up: ${name}`);
    expect(worded.map(item => item.title)).toEqual(["Follow up: Zed", "Workshop materials due"]);
    expect(events[0].title).toBe("Zed");
  });

  it("does not let a project with no saved next step hide any email", () => {
    const project = { ...handoffProject("p", ""), updatedAt: at(8) } as TodayProject;
    // A generic handoff label is presentation only and cannot establish a matching mail action.
    const projection = reconcileToday(sources({ projects: [project], inboxMessages: [mail("m1", {}, { suggestedAction: "Review the latest project handoff" })] }));
    expect(projection.visibleMail.map(message => message.id)).toEqual(["m1"]);
  });
});

describe("Today unseen items", () => {
  const tasks = [updateTask("t1")];
  const workspace = { tasks, calendarItems: [], contacts: [] };

  it("counts only unseen rows that this projection shows, for the current day", () => {
    const cards = { work: { day, ids: ["task:t1", "task:gone"], unseen: ["task:t1", "task:gone"] } };
    const projection = reconcileToday(sources({ workspace, state: state({ cards }) }));
    expect(projection.unseen.work).toEqual(["task:t1"]);
    expect(projection.unseenTotal).toBe(1);
    const stale = reconcileToday(sources({ workspace, state: state({ cards: { work: { ...cards.work, day: "2026-11-08" } } }) }));
    expect(stale.unseenTotal).toBe(0);
  });

  it("observes a card only once its sources have settled", () => {
    const projection = reconcileToday(sources({ workspace }));
    const before = state();
    const waiting = observeTodayProjection(before, projection, { work: false, mail: false, schedule: false, updates: false });
    expect(waiting).toBe(before);
    const observed = observeTodayProjection(before, projection, { work: true, mail: false, schedule: false, updates: false });
    expect(observed.cards.work).toMatchObject({ day, ids: ["task:t1"], unseen: [] });
    expect(observed.cards.mail).toBeUndefined();
  });

  it("marks a later arrival as new and an Update older than the read marker as seen", () => {
    const first = observeTodayProjection(state(), reconcileToday(sources({ workspace })),
      { work: true, mail: true, schedule: true, updates: true });
    const later = reconcileToday(sources({
      workspace: { ...workspace, tasks: [...tasks, updateTask("t2")] },
      updates: { ...feed(gapUpdate("u1", "src-1")), readAt: at(11, 1) },
      state: first,
    }));
    const next = observeTodayProjection(first, later, { work: true, mail: true, schedule: true, updates: true });
    expect(next.cards.work?.unseen).toEqual(["task:t2"]);
    expect(next.cards.updates).toMatchObject({ ids: ["u1"], unseen: [] });
  });
});

// Scenarios that used to be reachable only by rendering the whole Today surface.
describe("Today scenarios moved from the surface suite", () => {
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  /** The surface suite's standard request: a direct question with no saved action. */
  const request = (id: string, overrides: Partial<InboxMessageListItem> = {}, triage: Partial<InboxMessageListItem["triage"]> = {}) =>
    mail(id, { subject: id, preview: "Could you send the draft?", ...overrides }, { suggestedAction: "", ...triage });
  const handoff = (id: string, nextStep: string, sourceIds: string[] = []) => ({
    id, title: `Project ${id}`, kind: "other", status: "active", goalIds: [], summary: "", updatedAt: at(8), milestones: [],
    handoff: { state: "your_turn", status: "Ready", nextStep, sourceIds },
  }) as unknown as TodayProject;

  it("keeps stale mail out of the action rows and leaves the recent part for older review", () => {
    const projection = reconcileToday(sources({ inboxMessages: [
      request("Ancient urgent", { receivedAt: daysAgo(100) }, { priority: "high" }),
      request("Overdue obligation", { receivedAt: daysAgo(100) }, { dueAt: daysAgo(10) }),
      request("Quiet request", { receivedAt: daysAgo(20) }),
    ] }));
    expect(projection.visibleMail).toEqual([]);
    expect(projection.olderEmails.map(message => message.id)).toContain("Quiet request");
  });

  it("keeps an unresolved reply request through its quiet window, unless it is low priority or already answered", () => {
    const projection = reconcileToday(sources({ inboxMessages: [
      request("Old reply", { receivedAt: daysAgo(3) }),
      request("Old low priority", { receivedAt: daysAgo(3) }, { priority: "low" }),
      request("Old answered", { receivedAt: daysAgo(3), replyState: "sent" }),
      request("Old past the window", { receivedAt: daysAgo(30) }),
    ] }));
    expect(projection.visibleMail.map(message => message.id)).toEqual(["Old reply"]);
  });

  it("keeps unfinished requests with deadlines today or tomorrow, however old the mail", () => {
    const old = new Date(2020, 0, 1).toISOString();
    const projection = reconcileToday(sources({ inboxMessages: [
      request("today", { receivedAt: old }, { dueAt: new Date(2026, 10, 9, 23, 59).toISOString() }),
      request("tomorrow", { receivedAt: old }, { dueAt: new Date(2026, 10, 10).toISOString() }),
    ] }));
    expect(projection.visibleMail.map(message => message.id).sort()).toEqual(["today", "tomorrow"]);
  });

  it("keeps older requests that are overdue, urgent, risky or pinned", () => {
    const old = daysAgo(3);
    const projection = reconcileToday(sources({
      inboxMessages: [
        // Overdue work keeps its row for three days past the deadline.
        request("Old overdue", { receivedAt: old }, { dueAt: daysAgo(2) }),
        request("Old urgent", { receivedAt: old }, { priority: "high" }),
        request("Old account risk", { receivedAt: old }, { flags: ["risk"] }),
        request("Old pinned", { receivedAt: old, isPinned: true }),
        request("Old local pin", { receivedAt: old }),
      ],
      state: state({ pinned: { "email:Old local pin": true } }),
    }));
    expect(projection.visibleMail.map(message => message.id).sort()).toEqual(
      ["Old account risk", "Old local pin", "Old overdue", "Old pinned", "Old urgent"]);
  });

  it("shows a reply request once when a project handoff already carries its action", () => {
    const projection = reconcileToday(sources({
      inboxMessages: [request("mail-1", {}, { suggestedAction: "Send the revised draft" })],
      projects: [handoff("project", "Send the revised draft", ["mail-1"])],
    }));
    expect(projection.visibleWorkIds).toEqual(["project:project:mail-1"]);
    expect(projection.visibleMail).toEqual([]);
  });

  it("keeps a pinned FYI out of the action rows", () => {
    const fyi = request("old-fyi", { workflowState: "fyi", receivedAt: "2020-01-01T00:00:00Z" }, { queue: "fyi" });
    const projection = reconcileToday(sources({
      inboxMessages: [request("mail-1")],
      pinnedEmails: [fyi],
      state: state({ pinned: { "email:old-fyi": true }, mailPins: { "email:old-fyi": fyi } }),
    }));
    expect(projection.visibleMail.map(message => message.id)).toEqual(["mail-1"]);
    expect(projection.groupedInbox.map(message => message.id)).toContain("old-fyi");
  });

  it("keeps mail, a proposed task and unrelated Proposals apart", () => {
    const linked = request("linked-action", { recommendedAction: "create_work", workPacketId: "task-proposal" },
      { queue: "to_do", suggestedAction: "Submit the revised form" });
    const independent = request("independent-action", { recommendedAction: "create_work" },
      { queue: "to_do", suggestedAction: "Resubmit the rejected application" });
    const packet = proposal("task-proposal", {
      source: { type: "manual", messageId: "linked-action" },
      mutations: [{ id: "requested-task", kind: "create_task", task: { title: "Submit the revised form" } }],
    } as Partial<ReviewPacketSummary>);
    const noise = { ...packet, id: "optional-proposal", source: { type: "email" } } as ReviewPacketSummary;
    const projection = reconcileToday(sources({
      inboxMessages: [linked, independent, request("mail-1")],
      proposals: [packet, noise],
    }));
    expect(projection.visibleMail.map(message => message.id).sort()).toEqual(["independent-action", "mail-1"]);
    expect(projection.activeProposals.map(item => item.id)).toEqual(["task-proposal"]);
    expect(projectTodayActivity(projection, []).openCount).toBe(3);
  });

  it("gives current calendar gaps a row, newest first, and leaves informational, expired and dismissed Updates out", () => {
    const messages = Array.from({ length: 25 }, (_, index) => ({
      id: "history-" + index, role: "assistant", body: "",
      createdAt: new Date(now.getTime() - (index === 24 ? 86_400_000 : index * 60_000)).toISOString(),
      ...(index === 22 ? {} : { calendarGap: { sourceId: "gap-" + index, sourceVersion: "v1", event: {
        title: "Event " + index, timeZone: "UTC", location: "Campus",
        startsAt: index === 24 ? "2020-01-01T00:00:00Z" : new Date(now.getTime() + 2 * 86_400_000 + index * 3_600_000).toISOString(),
      } } }),
      updateFinding: { id: "f-" + index, summary: "Historical message " + index, significance: "", nextStep: "", urgent: false, dismissed: index === 1, sources: [] },
    })) as unknown as ChatMessage[];
    const projection = reconcileToday(sources({ updates: { messages, readAt: "1970-01-01", dismissedEventIds: [] } }));
    const rows = [...projection.updateRows.keys()];
    expect(rows).toHaveLength(22);
    for (const absent of ["history-1", "history-22", "history-24"]) expect(rows).not.toContain(absent);
    expect(projection.latestUpdates[0].id).toBe("history-0");
    expect(projection.visibleUpdates).toHaveLength(22);
  });

  it("puts schedule corrections and color mismatches under Conflicts, grouping one event across dates", () => {
    const createdAt = daysAgo(8);
    const finding = { significance: "", nextStep: "", urgent: false, sources: [] };
    const occurrences = [{ id: "google:thursday", title: "Prescott seminar", startsAt: at(10, 2) }];
    const colorDays = [5, 2, 4];
    const messages = [
      { id: "prescott", role: "assistant", createdAt, body: "Six entries remain.", updateFinding: { ...finding, id: "zemi-review",
        summary: "Six entries remain.", calendarReview: { key: "prescott-seminar", occurrences } } },
      ...colorDays.map((days, index) => ({ id: "color-" + index, role: "assistant", createdAt, body: "A repetitive summary.",
        updateFinding: { ...finding, id: "color-review-" + index, summary: "A repetitive summary.",
          calendarComparison: { kind: "color", key: "calendar-color-" + index, suggestedColorId: "3",
            events: [{ id: "google:tuesday-" + index, title: "Prescott joint seminar", startsAt: at(10, days) }] } } })),
      { id: "old", role: "assistant", createdAt, body: "Resolved.", updateFinding: { ...finding, id: "resolved", summary: "Resolved.",
        calendarReview: { key: "resolved", occurrences }, dismissed: true } },
    ] as unknown as ChatMessage[];
    const projection = reconcileToday(sources({ updates: { messages, readAt: "1970-01-01", dismissedEventIds: [] } }));
    expect([...projection.updateRows].sort()).toEqual(
      [["color-0", "conflict"], ["color-1", "conflict"], ["color-2", "conflict"], ["prescott", "conflict"]]);
    const groups = [...projection.colorGroups.values()];
    expect(groups).toHaveLength(1);
    expect(groups[0].map(item => item.message.id)).toEqual(["color-1", "color-2", "color-0"]);
  });

  it.each(["work", "mail"] as const)("keeps the %s unseen count stable when another view has published a different shortlist", card => {
    const key = "project:stable:Stable handoff";
    const mails = Array.from({ length: 7 }, (_, index) => request(`stable-${index}`, {}, { priority: "high" }));
    const mailKeys = mails.map(message => `email:${message.id}`);
    const input = (extra: string[]) => sources({
      projects: [handoff("stable", "Stable handoff")],
      inboxMessages: mails,
      state: state({ cards: {
        work: { day, ids: [key, ...extra.map(id => "project:" + id)], unseen: [key, ...extra.map(id => "project:" + id)] },
        mail: { day, ids: [...mailKeys, ...extra.map(id => "email:" + id)], unseen: [...mailKeys, ...extra.map(id => "email:" + id)] },
      } }),
    });
    for (const extra of [[], ["other-view"], []]) {
      const projection = reconcileToday(input(extra));
      expect(projection.unseen[card]).toHaveLength(card === "work" ? 1 : 7);
    }
  });

  it("collapses duplicate create_calendar_item proposals for the same event and keeps the most complete one", () => {
    const dayStart = at(0, 2);
    const timedStart = at(10, 2);
    const timedEnd = at(12, 2);
    const calProposal = (id: string, overrides: Record<string, unknown>, updatedAt = at(10)) =>
      proposal(id, {
        title: "Create calendar item: Joint seminar presentations",
        canonicalIdentityKey: `observation:${id}`,
        updatedAt,
        mutations: [{
          id: `${id}-m`,
          kind: "create_calendar_item",
          title: "Joint seminar presentations",
          calendarItem: { title: "Joint seminar presentations", startsAt: timedStart, allDay: false, ...overrides },
        }] as ReviewPacketSummary["mutations"],
      });

    const p1 = calProposal("p1", { startsAt: dayStart, allDay: true, location: "classroom" }, at(9));
    const p2 = calProposal("p2", {}, at(10));
    const p3 = calProposal("p3", { location: "classroom" }, at(11));
    const p4 = calProposal("p4", { endsAt: timedEnd, location: "classroom", notes: "Slot 11:30-12:20" }, at(12));

    const projection = reconcileToday(sources({ proposals: [p1, p2, p3, p4] }));
    expect(projection.activeProposals.map(packet => packet.id)).toEqual(["p4"]);
    expect(projectTodayActivity(projection, []).openCount).toBe(1);
  });
});
