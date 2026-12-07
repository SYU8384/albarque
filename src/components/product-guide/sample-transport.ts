import { createRecurringGuideResponse } from "@/lib/guidance/recurring-guide-response";
import { createGuideRecurringRun } from "./guide-recurring-run";
import { createGuideKnowledgeFiles } from "./guide-knowledge-files";
import { createGuideReviewSample } from "./guide-review-sample";
import { createHttpTransport } from "@/lib/product-transport/http";
import { initialWorkspace } from "@/lib/sample-workspace";
import { emptyBootstrapAnswers } from "@/components/manager-desk/shared";
import { calendarSchemePreset } from "@/lib/calendar-scheme";
import type { Workspace, WorkspaceProject, CanonicalMemoryEntry, ChatMessage, InboxMessageDetail, ReviewPacketSummary } from "@/lib/types";
import type { TodayProject } from "@/lib/today-model";
import { createMemoryTransport } from "@/lib/product-transport/memory";
import type { CalendarReview } from "@/lib/calendar-review-client";
import type { ManagerConversation } from "@/lib/manager-routines";
import type { ProjectCorrespondence } from "@/lib/project-correspondence";

export const GUIDE_USER = "00000000-0000-4000-8000-000000000099";
export const GUIDE_PROJECT = "10000000-0000-4000-8000-000000000001";
export const GUIDE_CONVERSATION = "30000000-0000-4000-8000-000000000001";

/** No native fetch reference exists here: every request terminates in disposable data. */
export function createGuideTransport(locale: string, assistantName: string) {
  const l = (en: string, ja: string, cn: string) => locale === "ja" ? ja : locale === "zh-CN" ? cn : en;
  const now = new Date(), stamp = now.toISOString();
  const rehearsalFileText=l("Review the rehearsal time and bring your workshop outline.","リハーサルの時刻を確認し、ワークショップの構成案を用意してください。","请核对彩排时间并准备工作坊提纲。");
  const rehearsalFile={id:"guide-rehearsal-notes",filename:l("rehearsal-notes.txt","リハーサルメモ.txt","彩排说明.txt"),contentType:"text/plain",size:new TextEncoder().encode(rehearsalFileText).byteLength};
  const ago = (hours: number) => new Date(+now - hours * 3600000).toISOString();
  const at = (hours: number, days = 0) => { const date = new Date(now); date.setDate(date.getDate() + days); date.setHours(Math.floor(hours), (hours % 1) * 60, 0, 0); return date.toISOString(); };
  const title = l("Community workshop", "地域のワークショップ", "社区工作坊");
  const venue = l("Studio B booked for 24 attendees", "24名用のスタジオBを予約", "已预订可容纳24人的B工作室");
  const approved = l("Handout approved for printing", "配布資料の印刷が承認されました", "讲义已获批，可以打印");
  const next = l("Print 24 handouts by Friday, then rehearse the opening.", "金曜日までに資料を24部印刷し、冒頭の練習をする。", "周五前打印24份讲义，然后彩排开场。");
  const project: WorkspaceProject = {
    id: GUIDE_PROJECT, title, kind: "other", status: "active", goalIds: [], updatedAt: stamp,
    summary: l("Prepare a welcoming workshop with Alex. Keep the venue, materials and follow-ups together.", "Alexとワークショップを準備。会場、資料、フォローアップをまとめます。", "与Alex一起筹备工作坊，统一整理场地、资料与后续事项。"),
    context: { state: "your_turn", status: l("Studio B is booked and the handout is approved.", "スタジオBを予約済み。資料も承認されました。", "B工作室已预订，讲义已获批。"), nextStep: next, sourceId: "guide-handout" },
    milestones: [
      { id: "guide-venue", projectId: GUIDE_PROJECT, title: venue, status: "done", completedAt: ago(48), sortOrder: 0, updatedAt: ago(48) },
      { id: "guide-print", projectId: GUIDE_PROJECT, title: l("Print 24 approved handouts by Friday", "金曜日までに承認済み資料を24部印刷", "周五前打印24份已获批的讲义"), status: "open", dueAt: new Date(+now + 2*86400000).toISOString(), sortOrder: 1, updatedAt: stamp },
      { id: "guide-rehearse", projectId: GUIDE_PROJECT, title: l("Rehearse the 10-minute opening with Alex", "Alexと10分間の冒頭を練習", "与Alex彩排10分钟开场"), status: "open", sortOrder: 2, updatedAt: stamp }
    ]
  };
  const reply = l("I will bring the sign-in sheet.", "受付名簿は私が持参します。", "我会带签到表。");
  const emails = [
    { id: "guide-handout-reply", subject: approved, sender: "Alex Morgan", fromEmail: "alex@example.invalid", recipients: ["you@example.invalid"], receivedAt: ago(22.25), direction: "incoming" as const, accountKey: "guide", threadKey: "handout", summary: reply, fromLinkedConversation: true as const, bodyText: reply, attachments: [] },
    { id: "guide-venue-email", subject: venue, sender: "Alex Morgan", fromEmail: "alex@example.invalid", recipients: ["you@example.invalid"], receivedAt: ago(48), direction: "incoming" as const, accountKey: "guide", threadKey: "venue", summary: venue, bodyText: l("Studio B is booked for Saturday, 2–4 pm, with 24 seats and a projector. Setup starts at 1:30 pm.", "スタジオBを土曜日14〜16時で予約しました。24席とプロジェクターがあります。準備は13時30分からです。", "已预订周六下午2至4点的B工作室，有24个座位和投影仪。下午1点半开始布置。"), attachments: [] },
    { id: "guide-handout", subject: approved, sender: "Alex Morgan", fromEmail: "alex@example.invalid", recipients: ["you@example.invalid"], receivedAt: ago(24), direction: "incoming" as const, accountKey: "guide", threadKey: "handout", summary: approved, bodyText: l("The three exercises and accessibility notes look good. Please print 24 copies by Friday; I will bring the sign-in sheet.", "3つの演習とアクセシビリティの説明は問題ありません。金曜日までに24部印刷してください。受付名簿は私が持参します。", "三个练习和无障碍说明都没问题。请在周五前打印24份，我会带签到表。"), attachments: [] }
  ];
  const correspondence: ProjectCorrespondence = { emails, files: [], milestones: emails.filter(email => !email.fromLinkedConversation).map(email => ({ title: email.summary, summary: email.bodyText, sourceId: email.id })), handoff: { state: "your_turn", status: project.context!.status, nextStep: next, sourceIds: emails.filter(email => !email.fromLinkedConversation).map(email => email.id) }, unavailableCount: 0 };
  const workspace: Workspace = {
    ...structuredClone(initialWorkspace), onboardingComplete: true, bootstrapStep: "personalization", bootstrapAnswers: { ...emptyBootstrapAnswers, agentName: assistantName, introductionStatus: "completed" },
    agentsNoteId: "guide-agents", notes: [
      { id: "guide-agents", title: "AGENTS.md", noteType: "skill", folderPath: "/", bodyMd: "# " + assistantName, frontmatter: {}, trustState: "approved", tags: [], sourceRefs: [], updatedAt: stamp },
      { id: "guide-checklist", title: l("Workshop preparation checklist", "ワークショップ準備リスト", "工作坊准备清单"), noteType: "research", folderPath: "/", bodyMd: "# " + title + "\n\n- " + next, frontmatter: {}, trustState: "approved", tags: [], sourceRefs: [], updatedAt: stamp }
    ],
    noteFolders: [], sessions: [], pendingMutations: [], opportunities: [], tasks: [], emailMessages: [], emailDrafts: [], canonicalMemoryEntries: [], memoryFacts: [], memoryCandidates: [], chatMessages: [], plans: [project],
    contacts: [{ id: "guide-alex", label: "Alex Morgan", kind: "collaborator", entityType: "person", email: "alex@example.invalid", relationshipToUser: l("Workshop collaborator", "ワークショップの協力者", "工作坊合作者"), status: "active", notes: l("Prefers updates by email.", "連絡はメールを希望。", "偏好通过邮件接收更新。"), updatedAt: stamp }],
    calendarItems: [{ id: "guide-catchup", title: l("Project catch-up", "プロジェクト打ち合わせ", "项目碰头会"), kind: "call", startsAt: at(10), endsAt: at(10.5), location: "Studio B", updatedAt: stamp }],
    connectors: [{ id: "gmail", kind: "gmail", label: "Gmail", description: "", status: "connected", emailAuthMethod: "oauth", enabledPermissions: ["email_summary", "draft_replies", "email_polling"], availablePermissions: ["email_summary", "draft_replies", "email_polling"] }],
    emailRoute: { agentEmail: "you@example.invalid", routeKey: "guide", forwardingVerified: true, verificationToken: "" }, onboardingTodos: [], settingsOpen: false
  };
  const conversationTitle = l("Workshop preparation", "ワークショップの準備", "工作坊准备");
  const conversation: ManagerConversation = { id: GUIDE_CONVERSATION, title: conversationTitle, kind: "ordinary", titleSource: "manual", createdAt: stamp, updatedAt: stamp };
  const messages: ChatMessage[] = [
    { id: "guide-question", role: "user", body: l("What should I focus on before the workshop?", "ワークショップまでに何を優先したらいい？", "工作坊之前应该先做什么？"), createdAt: stamp },
    { id: "guide-reply", role: "assistant", body: next, createdAt: stamp }
  ];
  const summary = l("Your workshop is now in Studio B.", "会場がスタジオBになりました。", "工作坊场地改为B工作室。"), significance = l("The time is unchanged, so your preparation plan still fits.", "時間は変わらないので、準備計画はそのままで大丈夫です。", "时间不变，原有准备计划仍然适用。");
  const updates = [{ id: "guide-update", role: "assistant", body: summary + " " + significance, createdAt: stamp, updateFinding: { id: "guide-finding", summary, significance, nextStep: l("Check the location before you leave.", "出発前に場所を確認しましょう。", "出发前确认地点。"), urgent: false, sources: [] } }];
  const proposal = { id: "guide-proposal", title: l("Review a proposed workshop rehearsal", "リハーサルの提案を確認", "审核工作坊彩排提案"), summary: l("Your manager prepared a rehearsal slot for review.", "マネージャーがリハーサルの時間を提案しました。", "经理已拟好彩排时段，供你审核。"), reason: l("A proposed calendar change needs your approval.", "予定の変更には承認が必要です。", "建议的日历变更需要你批准。"), status: "pending", updatedAt: stamp, sourceCount: 0, primaryKind: "calendar", mutations: [{ id: "guide-calendar-proposal", kind: "create_calendar_item", calendarItem: { title, kind: "call" as const, startsAt: at(16, 1), endsAt: at(17, 1) } }] };
  const reviewSource = { id: "guide-rehearsal-email", subject: l("Rehearsal with Alex", "Alexとのリハーサル", "与 Alex 彩排"),
    bodyText: l("I’m available tomorrow from 16:00 to 17:00 to rehearse the workshop opening. Could you add a slot that works for you? Email your proposed time to me and Lee, with the workshop team in Cc.",
      "明日は16時から17時まで、ワークショップ冒頭のリハーサルができます。都合のよい時間を予定に入れ、私と Lee にメールでお知らせください。ワークショップチームは Cc に入れてください。",
      "我明天 16:00 到 17:00 有空彩排工作坊开场。请选一个合适的时段加入日历，然后发邮件给我和 Lee，并抄送工作坊团队。"), receivedAt: stamp };
  const earlierSource = { id: "guide-rehearsal-sent", subject: reviewSource.subject, receivedAt: ago(24),
    bodyText: l("Here’s the outline for the workshop opening.", "ワークショップ冒頭の構成案を送ります。", "这是工作坊开场的提纲。") };
  const reviewSample = createGuideReviewSample({workspace,locale,informational:updates[0] as ChatMessage,proposal,source:reviewSource,earlierSource,sourceFile:{attachmentId:rehearsalFile.id,filename:rehearsalFile.filename}});
  const memory: CanonicalMemoryEntry = { id: "guide-preference", section: "preferences", topicTitle: l("Planning preferences", "計画の好み", "计划偏好"), bodyMd: l("I prefer a short daily plan with three priorities and room for a walk.", "毎日の計画は優先事項を3つに絞り、散歩の時間も残したい。", "我喜欢每天列出三个重点，并留点时间散步。"), normalizedKey: "guide-planning", status: "active", confidence: "high", sensitivity: "normal", sourceType: "manual", sourceLabel: l("Example user preference", "好みの例", "示例用户偏好"), reason: "", createdBy: "user", firstObservedAt: stamp, lastObservedAt: stamp, createdAt: stamp, updatedAt: stamp };
  const counts = { suggestions: 0, important: 0, waiting: 0, fyi: 0, done: 0, spam: 0, trash: 0 };
  const response = (data: unknown, status = 200) => Response.json(structuredClone(data), { status });
  const exampleOccurrence = {id:"google:guide-instance",seriesId:"guide-series",title:l("Workshop meeting","ワークショップの会合","工作坊会议"),startsAt:at(10,3),endsAt:at(11,3)};
  const exampleDate = new Intl.DateTimeFormat(locale,{dateStyle:"medium"}).format(new Date(at(10,2)));
  const exampleEvidence = [{sourceId:"guide-schedule",title:l("Updated schedule","更新された予定表","更新后的日程表"),quote:l(`The meeting is on ${exampleDate} instead.`,`会合は${exampleDate}に変更されました。`,`会议改在 ${exampleDate} 举行。`) }];
  const colorEvent = (id:string) => ({id,title:l("Workshop meeting","ワークショップの会合","工作坊会议"),startsAt:at(10,id.endsWith("1")?4:5),allDay:false,version:"guide-1",location:"",notes:"",canEdit:true,displayColorName:l("Brown","茶色","棕色"),displayColor:"#ac725e"});
  const calendarExampleIds = ["guide-color-1","guide-color-2"];
  const recurringRun = createGuideRecurringRun(locale);
  const decidedExamples = new Set<string>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const raw = input instanceof Request ? input.url : String(input);
    let url: URL; try { url = new URL(raw, "https://guide.invalid"); } catch { return response({ error: "Guide request blocked" }, 403); }
    const p = url.pathname, method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    // Only exact teaching-example operations can change disposable in-frame state.
    // No account data, native fetch, providers or arbitrary writes are reachable here.
    const blocked = () => response({ error: l("This is an example workspace. Your account is unchanged.", "サンプルのワークスペースです。アカウントは変更されません。", "这是示例工作区，不会更改你的账户。") }, 403);
    if (!raw.startsWith("/") || raw.startsWith("//")) return blocked();
    const recurring = recurringRun.handle(p, method, init?.body);
    if (recurring) return recurring;
    const example = reviewSample.handle(url,method,init?.body);
    if (example) return example;
    if (method !== "GET") return blocked();
    if (p === "/api/knowledge/note-history" && url.searchParams.get("note") === "guide-checklist") {
      const revision = { version: 1, title: workspace.notes[1].title, saved_at: ago(48) };
      if (url.searchParams.has("version")) return url.searchParams.get("version") === "1"
        ? response({ version: { ...revision, body_md: l("Confirm the venue.", "会場を確認する。", "确认场地。") } }) : response({}, 404);
      return response({ versions: [revision], next: null });
    }
    if (p === "/api/manager/recurring-tasks") return response(createRecurringGuideResponse(locale));
    if (p === "/api/email/messages/"+reviewSource.id+"/attachments/"+rehearsalFile.id)return new Response(rehearsalFileText,{headers:{"Content-Type":"text/plain; charset=utf-8","Content-Disposition":"attachment"}});
    if (p.startsWith("/api/email/messages/") && p.includes("/attachments/")) return response({ error: "Example attachment unavailable" }, 404);
    if (p === "/api/workspace") return response({ ownerId: GUIDE_USER, workspace, contentDeferred: false });
    if (p === "/api/account/profile") return response({ displayName: "Alex", profile: { displayName: "Alex", isAdmin: false }, isAdmin: false });
    if (p === "/api/workspace/capabilities") return response({ ai: { available: true, permitted: true, runtimeAvailable: true, workflowReady: true, reason: "available" }, plan: { tier: "pro", status: "active" } });
    if (p === "/api/email/messages") return response({ messages: [], counts, unreadCounts: counts, hasMore: false, nextCursor: null });
    if (p.includes("/inbox/counts")) return response({ counts, unreadCounts: counts });
    if (p === "/api/email/accounts") return response({ enabled: false, accounts: [] });
    if (p === "/api/email/connectors") return response({ connectors: [] });
    if (p === "/api/email/preferences") return response({ preferences: {} });
    if (p === "/api/email/labels") return response({ labels: [], settings: {} });
    if (p.includes("/draft-jobs")) return response({ jobs: [] });
    if (p.includes("/send-queue")) return response({ sends: [] });
    if (p.startsWith("/api/email/drafts")) return response({ drafts: [], draft: null });
    if (p.includes("/email/summaries")) return response({ latest: null, reports: [] });
    if (p === "/api/projects/attention") return response({ projects: [{ ...project, handoff: correspondence.handoff }] });
    if (p.includes("/calendar/connectors/google")) return response({ connected: false, reauthRequired: false, events: [] });
    if (p === "/api/manager/routines") return response({ routines: [] });
    return response({ items: [], entries: [], events: [], messages: [], runs: [], tasks: [], tags: [], suggestions: [], healthy: true });
  };
  // Everything the typed product transport answers, read from the same disposable state the routes
  // above answer from, so the guide's Today, Updates and calendar reviews need no request at all.
  // The seed is typed by `ProductTransport`: a real shape that changes without this following fails
  // type checking. Anything not yet behind the transport still goes through `fetch` above.
  const colorReviews: Record<string, CalendarReview> = Object.fromEntries(calendarExampleIds.map(id => [id, {
    revision: "guide-" + id, dismissed: false,
    comparison: { kind: "color", key: "color:" + id, events: [colorEvent(id)], retainedId: id, preserveNotes: "", warnings: [], schemeVersion: null, manualColor: false,
      fields: [{ field: "color", values: [{ id, value: colorEvent(id).displayColorName }] }], suggestedColorId: "9", suggestedColor: "#5484ed", suggestedColorName: "Blueberry",
      suggestedCategory: l("Work & study", "仕事・学習", "工作与学习"), matchedKeyword: l("workshop", "ワークショップ", "工作坊") },
  }]));
  const exampleTriage = (summary: string): InboxMessageDetail["triage"] => ({ queue: "fyi", priority: "medium", disposition: "inbox", flags: [], reason: "", summary, suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 });
  // Mailbox, approval, work and calendar operations are not seeded in memory yet: they are the HTTP
  // layer, which runs against this example's sample fetch (installed as the frame's fetch).
  const http = createHttpTransport(GUIDE_USER);
  const transport = createMemoryTransport({
    delegate: { mailMessages: http.mailMessages, mailDrafts: http.mailDrafts, mailLabels: http.mailLabels, mailTriageRules: http.mailTriageRules, mailActionJobs: http.mailActionJobs, mailGmail: http.mailGmail, mailInbox: http.mailInbox, approvalsApi: http.approvalsApi, workApi: http.workApi, calendarApi: http.calendarApi, desk: http.desk, app: http.app },
    mailAccounts: { enabled: false, accounts: [] },
    emailTools: { sendQueue: { enabled: false, sends: [] } },
    email: { messages: [
      ...[reviewSource, earlierSource].map((source): InboxMessageDetail => {
        const sent = source.id === earlierSource.id;
        return { ...source, sender: sent ? "You" : "Alex Morgan", fromEmail: sent ? "you@example.invalid" : "alex@example.invalid",
          preview: source.bodyText, cardPreview: source.bodyText, cardContentFlags: [], verificationMatched: false, hasBlockedRemoteImages: false, blockedRemoteImageCount: 0, recipients: [], attachments: sent ? [] : [rehearsalFile], thread: [], workflowState: "fyi", recommendedAction: "none", replyState: "none", workState: "none", linkedRecordCount: 0, urgencyReasons: [], managerSentence: "",
          triage: exampleTriage(source.bodyText) };
      }),
      ...emails.map((message): InboxMessageDetail => ({ ...message, thread: [], preview: message.bodyText, cardPreview: message.bodyText, cardContentFlags: [], verificationMatched: false, triage: exampleTriage(message.bodyText), workflowState: "fyi", recommendedAction: "none", replyState: "none", workState: "none", linkedRecordCount: 0, urgencyReasons: [], managerSentence: "", hasBlockedRemoteImages: false, blockedRemoteImageCount: 0 })),
    ] },
    today: {
      proposals: () => reviewSample.pendingProposals() as unknown as ReviewPacketSummary[],
      projects: () => [{ ...project, handoff: correspondence.handoff }] as unknown as TodayProject[],
    },
    projectsApi: { list: { projects: [project] }, details: { [GUIDE_PROJECT]: { project, activity: [] } }, correspondence: { [GUIDE_PROJECT]: { correspondence } } },
    updates: {
      state: { unread: 2, readAt: ago(1), dismissedEventIds: [], available: true, conversationId: "guide-updates", health: { state: "watching" }, paused: false },
      history: () => reviewSample.feed(),
      messageHistory: id => reviewSample.messagesFor(id),
    },
    conversations: { list: [conversation], messages: { [GUIDE_CONVERSATION]: messages } },
    chat: { runs: () => [...reviewSample.runs(), ...recurringRun.runs()], submit: body => body.conversationId === recurringRun.conversationId
      ? recurringRun.submit(body) : reviewSample.submitRun(body as unknown as Record<string, unknown>) },
    memory: { dashboard: { memoryAutoMode: "safe", topics: [memory], sections: [], suggestions: [], archived: [], deleted: [], recentlyAdded: [memory], workingNotes: [], events: [] } },
    workspaceOps: { colorScheme: { scheme: calendarSchemePreset("simple"), version: null, legacyVersion: null, source: "default" }, agentTasks: [] },
    todayActions: { conversation: target => reviewSample.conversationFor(target), emailDraft: body => reviewSample.emailDraftFor(body.target as { kind?: string; id?: string }, body.subjectOnly === true) as never },
    relationships: { tags: [], tagSuggestions: [], activity: {} },
    updateActions: { sharedActions: () => reviewSample.sharedActions() },
    scheduleReviews: { "guide-schedule-finding": [{ occurrence: exampleOccurrence, reason: l("The updated schedule moves this meeting to another day.", "更新された予定表では別の日になっています。", "更新后的日程表将会议改到了另一天。"), evidence: exampleEvidence }] },
    calendarReviews: { color: colorReviews },
  });
  transport.workspaceOps.notes.versions = http.workspaceOps.notes.versions;
  transport.workspaceOps.notes.version = http.workspaceOps.notes.version;
  transport.recurringTasks = http.recurringTasks;
  transport.knowledgeFiles = createGuideKnowledgeFiles(locale);
  return { workspace, fetch, conversationTitle, transport };
}
