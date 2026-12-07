import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { firstRunOwed } from "@/lib/first-run-owed";
import type { InboxMessageListItem } from "@/lib/types";
import { ManagerFirstRunOwedView, type FirstRunViewProps } from "./ManagerFirstRunOwed";

const NOW = new Date("2026-11-22T12:00:00Z");

function mail(id: string, action: string, patch: Partial<InboxMessageListItem> = {}): InboxMessageListItem {
  return {
    id, subject: "Subject " + id, fromEmail: id + "@example.com", sender: "Sender " + id, recipients: [], preview: "", cardPreview: "",
    cardContentFlags: [], attachments: [], verificationMatched: false, receivedAt: "2026-11-20T00:00:00Z", workflowState: "suggestions",
    recommendedAction: "reply", urgencyReasons: [], managerSentence: "", replyState: "none", workState: "none", linkedRecordCount: 0,
    triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "Reason " + id, summary: "", suggestedAction: action, labels: [], suggestedLabels: [], dismissedLabels: [], source: "agent", userLockedFields: [], version: 1 },
    ...patch,
  };
}

type Locale = "en" | "ja" | "zh-CN";
const words: Record<Locale, Record<string, string>> = {
  en: { syncing: "Reading your recent mail…", failed: "We couldn’t read your mail yet", empty: "Nothing you owe in the mail we’ve read", ready: "2 things need you", reading: "Still reading 3 recent emails", draft: "Open reply draft", done: "Mark done", today: "Open Today" },
  ja: { syncing: "最近のメールを読み込んでいます…", failed: "メールをまだ読み込めていません", empty: "読み込んだメールに対応が必要なものはありません", ready: "対応が必要なものが 2 件あります", reading: "最近のメール 3 件をまだ読み込み中です", draft: "返信下書きを開く", done: "完了にする", today: "Todayを開く" },
  "zh-CN": { syncing: "正在读取你最近的邮件…", failed: "暂时无法读取你的邮件", empty: "已读取的邮件中没有你欠下的事", ready: "有 2 件事需要你处理", reading: "仍在读取 3 封最近的邮件", draft: "打开回复草稿", done: "标记完成", today: "打开 Today" },
};

function view(locale: Locale, patch: Partial<FirstRunViewProps> = {}) {
  const props: FirstRunViewProps = {
    status: "ready", count: 2,
    rows: [{ message: mail("a", "Pay the fee", { replyState: "draft_ready" }), kind: "draft" }, { message: mail("b", "Send the form"), kind: "reply" }],
    reading: 3, settled: new Set(), onDone: vi.fn(), onUndo: vi.fn(), onRetry: vi.fn(), onDismiss: vi.fn(), ...patch,
  };
  renderWithIntl(<ManagerFirstRunOwedView {...props} />, { locale });
  return props;
}

describe.each(["en", "ja", "zh-CN"] as const)("first-run what you owe (%s)", locale => {
  const w = words[locale];
  it("shows progress, never an all-clear, while mail is still syncing", () => {
    view(locale, { status: "syncing", count: 0, rows: [] });
    expect(screen.getByRole("heading", { name: w.syncing })).toBeInTheDocument();
    expect(screen.queryByText(w.empty)).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toBeInTheDocument();
  });
  it("shows the count, reasons and one action per request when ready", async () => {
    const props = view(locale, { status: "ready" });
    expect(screen.getByRole("heading", { name: w.ready })).toBeInTheDocument();
    expect(screen.getByText(/Reason a/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: new RegExp(w.draft) })).toHaveAttribute("href", "/inbox?message=a");
    expect(screen.getByRole("link", { name: w.today })).toHaveAttribute("href", "/today");
    expect(props.onDone).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: new RegExp(w.done + ".*Send the form") }));
    expect(props.onDone).toHaveBeenCalledWith(props.rows[1]);
  });
  it("says the list may grow while recent mail is still being read", () => {
    view(locale, { status: "reading" });
    expect(screen.getByText(new RegExp(w.reading))).toBeInTheDocument();
  });
  it("says it could not read mail, and is not an all-clear, on failure", async () => {
    const props = view(locale, { status: "failed", count: 0, rows: [] });
    expect(screen.getByRole("heading", { name: w.failed })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /settings|設定|设置/i })).toHaveAttribute("href", "/settings/email");
    await userEvent.click(screen.getAllByRole("button")[1]);
    expect(props.onRetry).toHaveBeenCalled();
  });
  it("says nothing is owed in the mail read once it was read and nothing is owed", () => {
    view(locale, { status: "empty", count: 0, rows: [] });
    expect(screen.getByRole("heading", { name: w.empty })).toBeInTheDocument();
  });
  it("offers Undo after a request is marked done and can be dismissed", async () => {
    const props = view(locale, { settled: new Set(["a"]) });
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    await userEvent.click(screen.getAllByRole("button").find(button => button.textContent === ({ en: "Undo", ja: "元に戻す", "zh-CN": "撤销" })[locale])!);
    expect(props.onUndo).toHaveBeenCalledWith(props.rows[0]);
    await userEvent.click(screen.getAllByRole("button")[0]);
    expect(props.onDismiss).toHaveBeenCalled();
  });
});

describe("firstRunOwed", () => {
  it("counts only the last 30 days and names the top five, urgent first", () => {
    const old = mail("old", "Old", { receivedAt: "2026-09-01T00:00:00Z" });
    const rows = ["a", "b", "c", "d", "e", "f"].map(id => mail(id, "Do " + id));
    rows[5] = mail("f", "Do f", { triage: { ...rows[5].triage, priority: "high" } });
    const result = firstRunOwed([old, ...rows], NOW);
    expect(result.count).toBe(6);
    expect(result.rows).toHaveLength(5);
    expect(result.rows[0].message.id).toBe("f");
    expect(result.rows.map(row => row.message.id)).not.toContain("old");
  });
});
