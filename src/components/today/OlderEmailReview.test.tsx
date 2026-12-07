import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { OlderEmailReview } from "./OlderEmailReview";
import type { InboxMessageListItem } from "@/lib/types";
import { emailAttentionRevision, emailPresentationKey, groupEmailDeliveries } from "@/lib/email-attention";

function item(id: string, days: number, workflowState: InboxMessageListItem["workflowState"] = "suggestions"): InboxMessageListItem {
  return {
    id, subject: id, accountId: id, accountEmail: `${id}@example.com`, fromEmail: "sender@example.com", sender: "Sender",
    recipients: [], receivedAt: new Date(Date.now() - days * 86_400_000).toISOString(), workflowState,
    preview: "", cardPreview: "", cardContentFlags: [], verificationMatched: false, attachments: [],
    recommendedAction: "reply", urgencyReasons: [], managerSentence: "", replyState: "none", workState: "none", linkedRecordCount: 0, isUnread: true,
    triage: { queue: "needs_reply", priority: "medium", disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 },
  };
}
beforeEach(() => window.localStorage.clear());
const props = () => ({ owner: "owner", now: new Date(), loading: false, error: "", onRetry: vi.fn(), onOpen: vi.fn() });
describe("Today's older Needs action review", () => {
  it("shows a single bounded list, groups delivery addresses, and opens the original copy", async () => {
    const original = { ...item("Needs attention", 20), deliveryKey: "same" };
    const copy = { ...original, id: "second", accountId: "second", accountEmail: "second@example.com", isUnread: false };
    const p = props();
    renderWithIntl(<OlderEmailReview {...p} messages={groupEmailDeliveries([original, copy, item("Waiting reply", 18, "waiting"), item("FYI notice", 22, "fyi"), item("For review", 20, "important"), item("Too old", 50)])} />);
    expect(await screen.findByRole("button", { name: "Needs attention" })).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(screen.getByText("No recent activity")).toBeInTheDocument();
    expect(screen.queryByText("Waiting reply")).not.toBeInTheDocument();
    expect(screen.queryByText("Too old")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Needs attention" }));
    expect(p.onOpen).toHaveBeenCalledWith(original.id);
    await userEvent.click(screen.getByText("Received at 2 addresses"));
    await userEvent.click(screen.getByRole("button", { name: "second@example.com Read" }));
    expect(p.onOpen).toHaveBeenLastCalledWith("second");
    expect(original.isUnread).toBe(true);
    expect(copy.isUnread).toBe(false);
  });
  it("shows the saved request and missing deadline while omitting routine automated billing", async () => {
    const request = item("Work hours entry", 12);
    request.triage.suggestedAction = "Follow your department's deadline.";
    const billing = { ...item("Scheduled payment notice", 12), fromEmail: "info@card.example", subject: "お支払予定金額のご案内" };
    billing.triage.queue = "to_do";
    billing.triage.suggestedAction = "Review the transaction exception and complete the requested action.";
    const failedPayment = { ...billing, id: "failed", preview: "Your payment failed." };
    const paymentRequest = { ...billing, id: "update-bank", preview: "Please update your payment method." };
    renderWithIntl(<OlderEmailReview {...props()} messages={[request, billing, failedPayment, paymentRequest]} />);
    expect(await screen.findByText(request.triage.suggestedAction)).toBeVisible();
    expect(screen.getByText("No exact deadline recorded")).toBeVisible();
    expect(screen.getAllByRole("article")).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: billing.subject })).toHaveLength(2);
    expect(screen.getByText("Mark all 3 done")).toBeVisible();
  });

  it("honors existing confirmed-expiry windows and owner-scoped presentation markers", async () => {
    const expired = item("Expired action", 20), elapsed = item("Elapsed expiry", 20), done = item("Already done", 20);
    const now = Date.now();
    window.localStorage.setItem("albarque:today-state:v1:owner", JSON.stringify({ cards: {}, done: { [emailPresentationKey(done)]: true }, dismissed: {}, expired: {
      [emailPresentationKey(expired)]: { confirmedAt: new Date(now - 6 * 86_400_000).toISOString(), revision: emailAttentionRevision(expired) },
      [emailPresentationKey(elapsed)]: { confirmedAt: new Date(now - 7 * 86_400_000).toISOString(), revision: emailAttentionRevision(elapsed) },
    } }));
    window.localStorage.setItem("albarque:today-state:v1:other", JSON.stringify({ cards: {}, done: { [emailPresentationKey(expired)]: true }, dismissed: {} }));
    renderWithIntl(<OlderEmailReview {...props()} messages={[expired, elapsed, done]} />);
    expect(await screen.findByText("Expiry confirmed")).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });
  it("shows loading and retry states without a partial list", async () => {
    const p = props();
    const { rerender } = renderWithIntl(<OlderEmailReview {...p} loading messages={[item("Partial", 20)]} />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading older items");
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    rerender(<OlderEmailReview {...p} error="Could not load Inbox." messages={[item("Partial", 20)]} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load Inbox.");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(p.onRetry).toHaveBeenCalledOnce();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
  it("marks everything that went quiet done in one answer, and settles it in Inbox", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ updatedCount: 2 }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    renderWithIntl(<OlderEmailReview {...props()} messages={[item("First quiet", 10), item("Second quiet", 12)]} />);
    await userEvent.click(await screen.findByRole("button", { name: "Mark all 2 done" }));
    await waitFor(() => expect(screen.queryAllByRole("article")).toHaveLength(0));
    const state = JSON.parse(window.localStorage.getItem("albarque:today-state:v1:owner")!);
    expect(Object.keys(state.done)).toHaveLength(2);
    expect(Object.values(state.done)[0]).toMatchObject({ card: "mail", queue: "needs_reply" });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/email/messages/bulk");
    expect(JSON.parse(String(init.body))).toEqual({ action: "move_done", messageIds: ["First quiet", "Second quiet"] });
    vi.unstubAllGlobals();
  });
  it("offers the bulk answer only when more than one item went quiet", async () => {
    renderWithIntl(<OlderEmailReview {...props()} messages={[item("Only one", 20)]} />);
    await screen.findByRole("article");
    expect(screen.queryByRole("button", { name: /Mark all/ })).not.toBeInTheDocument();
  });
  it.each(["zh-CN", "ja"] as const)("localizes the simple actions in %s", async locale => {
    renderWithIntl(<OlderEmailReview {...props()} messages={[item("Translated", 20)]} />, { locale });
    const article = await screen.findByRole("article");
    expect(within(article).getByRole("button", { name: locale === "ja" ? "今日に戻す" : "重新放回今天" })).toBeInTheDocument();
  });
});
