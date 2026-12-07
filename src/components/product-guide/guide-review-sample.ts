import { localizedCopy } from "@/lib/preferences";
import type { ChatMessage, EmailAttachmentSummary, ReviewPacketSummary, Workspace, WorkspaceCalendarItemDraft } from "@/lib/types";

type Input = {
  workspace: Workspace; locale: string; informational: ChatMessage;
  proposal: Pick<ReviewPacketSummary, "id" | "title" | "summary" | "reason" | "updatedAt"> & { mutations: Array<{id: string; kind: string; calendarItem: WorkspaceCalendarItemDraft}> };
  source: { id: string; subject: string; bodyText: string; receivedAt: string };
  earlierSource: Input["source"];
  sourceFile: { attachmentId: string; filename: string };
};
export const GUIDE_REVIEW_MESSAGE = "guide-rehearsal-update";
const conversationId = "guide-updates";

/** A disposable teaching example. This module has no account, database or provider access. */
export function createGuideReviewSample({ workspace, locale, informational, proposal, source, earlierSource, sourceFile }: Input) {
  const l = (en: string, zh: string, ja: string) => localizedCopy(locale, en, zh, ja);
  type Packet = Omit<ReviewPacketSummary, "mutations"> & { mutations: Input["proposal"]["mutations"] };
  let packet: Packet = { ...structuredClone(proposal), status: "pending",
    selectedMutationIds: proposal.mutations.map(m => m.id), dependencies: [], knowledgeSuggestions: [], canApproveSelected: true };
  const packets = new Map([[packet.id, packet]]);
  const sourceVersion = source.receivedAt;
  const summary = l("**Alex can rehearse tomorrow.** I’ve prepared a calendar slot for you to review.",
    "**Alex 明天有空彩排**。我已拟好一个日程时段，供你审阅。",
    "**Alexは明日リハーサルができます**。確認用の予定を用意しました。");
  const draftSuggestion = {
    toEmails: ["alex@example.invalid", "lee@example.invalid"], ccEmails: ["workshop@example.invalid"],
    subject: source.subject, body: l("Hi Alex and Lee,\n\nWould [your proposed time] work for our rehearsal?",
      "Alex、Lee，你们好！\n\n我们可以在［你建议的时间］彩排吗？",
      "Alexさん、Leeさん\n\nリハーサルは［希望の時刻］でいかがでしょうか。"),
  };
  let draftRequested = false;
  let draftId: string | undefined;
  let draftAttachments: EmailAttachmentSummary[] = [];
  const opening: ChatMessage = { id: GUIDE_REVIEW_MESSAGE, role: "assistant", body: summary, createdAt: sourceVersion,
    updateFinding: { id: "guide-rehearsal-finding", summary, significance: "",
      nextStep: l("Email your proposed time to Alex and Lee, with the workshop team in Cc.",
        "发邮件给 Alex 和 Lee，告知你建议的时间，并抄送工作坊团队。",
        "希望の時刻を Alex と Lee にメールで送り、ワークショップチームを Cc に入れてください。"), urgent: false,
      sources: [{ type: "email", id: source.id, title: source.subject, version: sourceVersion, body: source.bodyText,
        quotes: [source.bodyText], links: [], receivedAt: source.receivedAt, attachments: [sourceFile] },
        { type: "email", id: earlierSource.id, title: earlierSource.subject, version: earlierSource.receivedAt,
          body: earlierSource.bodyText, quotes: [earlierSource.bodyText], links: [], receivedAt: earlierSource.receivedAt }] } };
  const earlier: ChatMessage = { id: "guide-rehearsal-earlier", role: "assistant", createdAt: earlierSource.receivedAt,
    body: l("You sent Alex the outline. Give him some time to reply.", "你已把提纲发给 Alex，等他回复就好。", "Alexに構成案を送りました。返事を待ちましょう。") };
  earlier.updateFinding = { id: earlier.id, summary: earlier.body, significance: "", nextStep: "", urgent: false, sources: [] };
  const conflictTitle = l("Workshop room change", "工作坊教室变更", "ワークショップの会場変更");
  const dismissedConflict: ChatMessage = { id: "guide-dismissed-room-conflict", role: "assistant", body: conflictTitle,
    createdAt: earlierSource.receivedAt, updateFinding: {
      id: "guide-room-finding", summary: conflictTitle, significance: "", nextStep: "", urgent: false,
      calendarReview: { key: "guide-room", occurrences: [{ id: "guide-room-event", title: conflictTitle, startsAt: proposal.mutations[0].calendarItem.startsAt }] },
      sources: [{ type: "email", id: "guide-room-source", title: conflictTitle, version: earlierSource.receivedAt,
        body: l("The workshop will meet in Studio B.", "工作坊将在 B 工作室举行。", "ワークショップはスタジオBで開催します。"), links: [] }],
    } };
  const history: ChatMessage[] = [earlier, opening];
  const turns = new Map<string, { text: string; run: { id: string; conversationId: string; clientTurnId: string; status: "succeeded"; updatedAt: string; retryable: boolean } }>();
  let revision = 1;
  const json = (data: unknown, status = 200) => Response.json(structuredClone(data), { status });
  const result = () => json({ proposal: packet, calendarSync: [] });
  function readBody(body: unknown): Record<string, unknown> | null {
    try { const value = JSON.parse(typeof body === "string" ? body : "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value : null; }
    catch { return null; }
  }
  // What Today shows from this sample. The routes below answer from the same getters, so the page and
  // the Today projection can never disagree about the pending proposal or the Updates feed.
  const pendingProposals = () => packet.status === "pending" ? [packet] : [];
  const feed = () => ({ conversationId, messages: [informational, opening, dismissedConflict], nextCursor: null as string | null, readAt: informational.createdAt ?? sourceVersion });
  /** Admit one example chat turn. Throws for anything but the exact rehearsal request. */
  function submitRun(body: Record<string, unknown>) {
    if (body.conversationId !== conversationId || body.replyToMessageId !== opening.id || body.reviewOnly !== true ||
      typeof body.userMessage !== "string" || !body.userMessage.trim() || body.userMessage.length > 24000 ||
      typeof body.clientTurnId !== "string" || !body.clientTurnId || body.clientTurnId.length > 128 ||
      body.chatAttachments && (!Array.isArray(body.chatAttachments) || body.chatAttachments.length)) throw new Error("Example request refused.");
    const previous = turns.get(body.clientTurnId as string);
    if (previous) { if (previous.text === body.userMessage) return previous.run; throw new Error("Example request ID conflicts."); }
    const at = new Date(Date.now() + revision).toISOString();
    history.push({ id: "guide-user-" + body.clientTurnId, role: "user", body: body.userMessage, clientTurnId: body.clientTurnId, createdAt: at });
    const shorter = /30|shorter|短く|短|缩短|半小时/i.test(body.userMessage);
    let reply = l("Alex offered 16:00–17:00. This is a proposal, so nothing is booked yet. You can ask for a 30-minute rehearsal, then review it before approving.",
      "Alex 提议的时间是 16:00–17:00。这仍是建议，尚未保存。你可以要求改为 30 分钟，检查后再批准。",
      "Alexの都合は16:00〜17:00です。まだ提案なので予約されていません。30分への変更を相談し、内容を確認してから承認できます。");
    if (shorter && packet.status === "pending") {
      const mutation = packet.mutations[0];
      if (mutation.kind === "create_calendar_item" && mutation.calendarItem) {
        packets.set(packet.id, { ...packet, status: "superseded", canApproveSelected: false });
        revision++;
        const id = "guide-calendar-proposal-" + revision;
        packet = { ...packet, id: "guide-proposal-revision-" + revision, updatedAt: at, proposalRevision: revision,
          selectedMutationIds: [id], mutations: [{ ...mutation, id, calendarItem: { ...mutation.calendarItem,
            endsAt: new Date(Date.parse(mutation.calendarItem.startsAt) + 30 * 60000).toISOString() } }] };
        packets.set(packet.id, packet);
        reply = l("I’ve shortened the proposed rehearsal to 30 minutes. Review the revised event below; it has not been added yet.",
          "我已将建议的彩排缩短为 30 分钟。请检查下面的新版日程；尚未添加到日历。",
          "提案中のリハーサルを30分に短縮しました。下の修正版を確認してください。まだカレンダーには追加していません。");
      }
    } else if (packet.status === "approved") reply = l("The example event has been added. The proposal is complete, and its outcome stays in the unified feed.",
      "示例日程已添加。提案已完成，处理结果保留在统一列表中。",
      "サンプルの予定は追加済みです。提案は完了し、結果は統合フィードに残ります。");
    history.push({ id: "guide-assistant-" + body.clientTurnId, role: "assistant", body: reply, createdAt: at,
      replyTo: { messageId: opening.id, preview: opening.body }, ...(shorter && packet.status === "pending" ? { reviewProposalIds: [packet.id] } : {}) });
    const run = { id: "guide-run-" + body.clientTurnId, conversationId, clientTurnId: body.clientTurnId, status: "succeeded" as const, updatedAt: at, retryable: false };
    turns.set(body.clientTurnId, { text: body.userMessage, run });
    return run;
  }
  function handle(url: URL, method: string, rawBody?: unknown): Response | undefined {
    const path = url.pathname;
    if (draftRequested && (path === "/api/email/drafts" && method === "POST" ||
        draftId && path === "/api/email/drafts/" + draftId && method === "PATCH")) {
      const body = readBody(rawBody);
      const id = draftId ?? body?.clientDraftId;
      if (typeof id !== "string" || !/^[\da-f-]{36}$/i.test(id) ||
          JSON.stringify(body?.toEmails) !== JSON.stringify(draftSuggestion.toEmails) ||
          JSON.stringify(body?.ccEmails) !== JSON.stringify(draftSuggestion.ccEmails) ||
          body?.subject !== draftSuggestion.subject || body?.body !== draftSuggestion.body) return undefined;
      draftId = id;
      return json({ draft: {
        id, draftKind: "new", state: "draft", fromEmail: "you@example.invalid",
        ...draftSuggestion, toEmail: draftSuggestion.toEmails[0], suggestedReply: draftSuggestion.body,
        composeSignature: body.composeSignature, attachments: draftAttachments, updatedAt: new Date().toISOString(),
      } });
    }
    if (draftId && path === `/api/email/drafts/${draftId}/attachments` && method === "POST" && rawBody instanceof FormData) {
      const file = rawBody.get("file");
      if (!(file instanceof File) || file.name !== "guide-example.txt" || file.type !== "text/plain" || file.size !== 7) return undefined;
      const attachment = { id: "guide-example-attachment", filename: file.name, contentType: file.type, size: file.size };
      draftAttachments = [attachment];
      return json({ attachment }, 201);
    }
    if (draftId && path === `/api/email/drafts/${draftId}/attachments/guide-example-attachment` && method === "DELETE") {
      draftAttachments = [];
      return json({ ok: true });
    }
    if (path === "/api/review" && method === "GET") return json({ packets: pendingProposals() });
    if (path.startsWith("/api/approvals/proposal/") && method === "GET") {
      const selected = packets.get(path.slice("/api/approvals/proposal/".length));
      if (!selected) return undefined;
      return json({ item: { id: selected.id, kind: "proposal", title: selected.title, status: selected.status,
        view: selected.status === "pending" ? "suggested" : "history", updated_at: selected.updatedAt }, proposal: selected });
    }
    if (path.startsWith("/api/proposals/") && method === "PATCH") {
      const id = path.slice("/api/proposals/".length), body = readBody(rawBody);
      if (!packets.has(id) || body?.action !== "approve_selected") return undefined;
      if (id !== packet.id) return json({ error: "The example proposal changed. Review the latest version." }, 409);
      if (packet.status === "approved") return result();
      if (body.expectedUpdatedAt !== packet.updatedAt || !Array.isArray(body.selectedMutationIds) ||
        body.selectedMutationIds.length !== 1 || body.selectedMutationIds[0] !== packet.mutations[0]?.id)
        return json({ error: "Review the current example proposal before approving." }, 409);
      const mutation = packet.mutations[0];
      if (mutation.kind !== "create_calendar_item" || !mutation.calendarItem) return undefined;
      packet = { ...packet, status: "approved", canApproveSelected: false, updatedAt: new Date().toISOString() };
      packets.set(id, packet);
      if (!workspace.calendarItems.some(item => item.id === "guide-rehearsal-saved"))
        workspace.calendarItems.push({ ...mutation.calendarItem, id: "guide-rehearsal-saved", updatedAt: packet.updatedAt });
      return result();
    }
    return undefined;
  }
  /** The saved messages of one Update thread (the opening finding's whole conversation, or one note). */
  const messagesFor = (id: string) => id === opening.id ? history : id === informational.id ? [informational] : id === dismissedConflict.id ? [dismissedConflict] : [];
  /** The actions the rehearsal Update proposes, as the shared action state reads them. */
  const sharedActions = () => [{ id: "guide-rehearsal-action", proposalId: packet.id, title: packet.title, kind: "calendar" as const,
    state: packet.status === "approved" ? "saved" as const : "review" as const, sourceIds: [source.id],
    ...(packet.status === "approved" ? { object: { objectType: "calendar_item", objectId: "guide-rehearsal-saved" } } : {}) },
    { id: "guide-room-action", proposalId: "guide-room-proposal", title: conflictTitle, kind: "calendar" as const,
      state: "dismissed" as const, sourceIds: ["guide-room-source"] }];
  /** The conversation that discusses one Today item of the rehearsal, or nothing for any other item. */
  const conversationFor = (target: { kind?: string; id?: string }) => {
    if (target.kind === "update" && target.id === informational.id)
      return { conversationId, message: informational, standalone: false };
    if (target.kind === "update" && target.id === opening.id || target.kind === "proposal" && packets.has(target.id ?? ""))
      return { conversationId, message: opening, standalone: false, ...(packet.status === "pending" ? { proposalId: packet.id } : {}) };
    return undefined;
  };
  /** The suggested email for a Today item of the rehearsal, or nothing for any other item. Asking for it enables the draft routes. */
  const emailDraftFor = (target: { kind?: string; id?: string } | undefined, subjectOnly: boolean) => {
    if (!(target?.kind === "update" && target.id === opening.id || target?.kind === "proposal" && packets.has(target.id ?? ""))) return undefined;
    draftRequested = true;
    return subjectOnly ? { ...draftSuggestion, body: "" } : draftSuggestion;
  };
  const runs = () => [...turns.values()].map(turn => turn.run);
  return { handle, pendingProposals, feed, runs, submitRun, messagesFor, sharedActions, conversationFor, emailDraftFor };
}
