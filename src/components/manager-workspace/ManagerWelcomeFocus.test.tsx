import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { TodayProjectionHostContext } from "../today/today-projection-context";
import type { TodayProjectionHost } from "../today/today-projection-host";
import type { InboxMessageListItem } from "@/lib/types";
import { ManagerWelcomeFocus, welcomeFocusRows } from "./ManagerWelcomeFocus";

function mail(id: string, action: string, priority: "high" | "medium" | "low" = "medium"): InboxMessageListItem {
  return {
    id, subject: "Subject " + id, fromEmail: id + "@example.com", sender: "Sender " + id, recipients: [], preview: "", cardPreview: "",
    cardContentFlags: [], attachments: [], verificationMatched: false, receivedAt: "2026-11-20T00:00:00Z", workflowState: "suggestions",
    recommendedAction: "reply", urgencyReasons: [], managerSentence: "", replyState: "none", workState: "none", linkedRecordCount: 0,
    triage: { queue: "needs_reply", priority, disposition: "inbox", flags: [], reason: "", summary: "", suggestedAction: action, labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 },
  };
}

function host(patch: { visibleMail?: InboxMessageListItem[]; needsActionCount?: number; inboxLoading?: boolean; proposalsLoading?: boolean; failed?: Partial<Record<"inbox" | "proposals", boolean | string>> } = {}) {
  const visibleMail = patch.visibleMail ?? [];
  return {
    inboxLoading: patch.inboxLoading ?? false, proposalsLoading: patch.proposalsLoading ?? false,
    failed: { inbox: "", proposals: false, ...patch.failed },
    projection: { visibleMail, needsActionCount: patch.needsActionCount ?? visibleMail.length },
  } as unknown as TodayProjectionHost;
}

function renderFocus(value: TodayProjectionHost | null, onAsk = vi.fn(), locale: "en" | "ja" | "zh-CN" = "en") {
  renderWithIntl(<TodayProjectionHostContext.Provider value={value}><ManagerWelcomeFocus onAsk={onAsk} /></TodayProjectionHostContext.Provider>, { locale });
  return onAsk;
}

describe("Manager welcome: what needs you", () => {
  it("names how many requests need you and previews up to five, urgent first", () => {
    const visibleMail = [
      mail("a", "Pay the fee"), mail("b", "Send the form", "high"), mail("c", "Reply to Kim"),
      mail("d", "Book a room"), mail("e", "Return the form"), mail("f", "Confirm attendance"),
    ];
    renderFocus(host({ visibleMail, needsActionCount: 7 }));
    expect(screen.getByRole("heading", { name: "7 things need you" })).toBeInTheDocument();
    const rows = screen.getAllByRole("listitem").map(item => item.textContent);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toContain("Send the form");
    expect(rows[4]).toContain("Return the form");
    expect(screen.getByRole("link", { name: "See all 7 in Today" })).toHaveAttribute("href", "/today");
  });
  it("uses the singular and the plain link when everything is shown", () => {
    renderFocus(host({ visibleMail: [mail("a", "Pay the fee")] }));
    expect(screen.getByRole("heading", { name: "1 thing needs you" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Today" })).toBeInTheDocument();
  });
  it("puts a prompt about the chosen request in the composer", async () => {
    const onAsk = renderFocus(host({ visibleMail: [mail("a", "Pay the fee")] }));
    await userEvent.click(screen.getByRole("button", { name: /Pay the fee/ }));
    expect(onAsk).toHaveBeenCalledWith(expect.stringContaining("Pay the fee"));
    expect(onAsk).toHaveBeenCalledWith(expect.stringContaining("Sender a"));
  });
  it("says all caught up only when the inbox was read and nothing needs you", () => {
    renderFocus(host({ visibleMail: [], needsActionCount: 0 }));
    expect(screen.getByRole("heading", { name: "You’re all caught up." })).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
  it.each([
    ["no projection yet", null],
    ["the inbox still loading", host({ inboxLoading: true })],
    ["proposals still loading", host({ proposalsLoading: true })],
    ["the inbox failing to load", host({ failed: { inbox: "load" } })],
    ["proposals failing to load", host({ failed: { proposals: true } })],
  ])("says nothing while %s, rather than claiming all clear", (_name, value) => {
    renderFocus(value);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });
  it.each(["ja", "zh-CN"] as const)("is localized in %s", locale => {
    renderFocus(host({ visibleMail: [mail("a", "Pay the fee")] }), vi.fn(), locale);
    expect(screen.getByRole("heading").textContent).toMatch(locale === "ja" ? /対応が必要/ : /需要你处理/);
  });
  it("orders urgent mail first and keeps Today's order otherwise", () => {
    const rows = welcomeFocusRows([mail("a", "1"), mail("b", "2"), mail("c", "3", "high"), mail("d", "4", "high"), mail("e", "5")]);
    expect(rows.map(row => row.id)).toEqual(["c", "d", "a", "b", "e"]);
  });
});
