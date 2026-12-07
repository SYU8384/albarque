import type { AgentChatRequest } from "@/lib/api/manager";
import type { ManagerChatRun } from "@/lib/manager-chat-runs";
import type { ChatMessage, PendingEmailDraft } from "@/lib/types";
import { createRecurringGuideResponse } from "@/lib/guidance/recurring-guide-response";

export function createGuideRecurringRun(locale: string) {
  const task = createRecurringGuideResponse(locale).tasks[0];
  const run = task.latest_run;
  const conversationId = "guide-recurring-conversation";
  const seedId = "guide-recurring-seed";
  const draftId = "guide-recurring-draft";
  const l = (en: string, ja: string, zh: string) => locale === "ja" ? ja : locale === "zh-CN" ? zh : en;
  const messages: ChatMessage[] = [];
  const turns = new Map<string, ManagerChatRun>();
  let draft: PendingEmailDraft | undefined;

  function submit(request: AgentChatRequest): ManagerChatRun {
    if (request.conversationId !== conversationId || request.replyToMessageId !== seedId ||
        !request.userMessage?.trim() || !request.clientTurnId) throw new Error("Invalid example turn");
    const previous = turns.get(request.clientTurnId);
    if (previous) return previous;
    const updatedAt = new Date().toISOString();
    messages.push({ id: "user-" + request.clientTurnId, clientTurnId: request.clientTurnId, role: "user", body: request.userMessage, createdAt: updatedAt },
      { id: "reply-" + request.clientTurnId, role: "assistant", createdAt: updatedAt, body: l(
        "The fellowship fits your research area. Ask the program office to confirm applicant eligibility.",
        "研究分野は募集内容と合っています。応募資格は募集窓口に確認しましょう。",
        "你的研究方向与该职位相符。可以向项目办公室确认申请资格。") });
    const result: ManagerChatRun = { id: "run-" + request.clientTurnId, clientTurnId: request.clientTurnId,
      conversationId, status: "succeeded", updatedAt, retryable: false };
    turns.set(request.clientTurnId, result);
    return result;
  }

  function handle(path: string, method: string, body: BodyInit | null | undefined): Response | undefined {
    const base = "/api/manager/recurring-tasks/conversation";
    const draftPath = "/api/email/drafts/" + draftId;
    if (path !== base && path !== base + "/draft" && path !== draftPath) return;
    const data = typeof body === "string" ? JSON.parse(body) : {};
    if (path === draftPath && draft) {
      if (method === "GET") return Response.json({ draft });
      if (method === "PATCH") {
        if (typeof data.subject === "string") draft.subject = data.subject;
        if (typeof data.suggestedReply === "string") draft.suggestedReply = data.suggestedReply;
        if (Array.isArray(data.toEmails)) {
          draft.toEmails = data.toEmails.filter((value: unknown) => typeof value === "string");
          draft.toEmail = draft.toEmails?.[0] ?? "";
        }
        return Response.json({ draft });
      }
    }
    if (method !== "POST" || data.taskId !== task.id || data.runId !== run.id) return Response.json({}, { status: 403 });
    if (path === base) return Response.json({ conversationId, seedId, messages });
    if (path !== base + "/draft" || data.matchUrl !== run.matches[0].url) return Response.json({}, { status: 403 });
    if (!draft) {
      const stamp = new Date().toISOString();
      draft = { id: draftId, provider: "imap", draftKind: "new", state: "draft",
        fromEmail: "you@example.invalid", toEmail: "fellowships@example.invalid",
        subject: run.matches[0].title, suggestedReply: l("Could you confirm the eligibility requirements for this fellowship?",
        "こちらの研究員募集の応募資格をご教示いただけますか。", "请问该职位的申请资格有哪些要求？"),
        summary: "", actionItems: [], attachments: [], receivedAt: stamp, updatedAt: stamp };
      messages.push({ id: draftId + "-message", role: "assistant", body: l("Draft ready to edit.", "下書きを編集できます。", "草稿已就绪，可以编辑。"), emailDraftId: draftId, createdAt: stamp });
    }
    return Response.json({ draft });
  }
  return { conversationId, handle, submit, runs: () => [...turns.values()] };
}
