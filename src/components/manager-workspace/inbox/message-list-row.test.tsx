import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { InboxMessageListItem } from "@/lib/types";
import { InboxMessageListRow } from "./message-list-row";

function message(accountEmail: string): InboxMessageListItem {
  return {
    id: accountEmail,
    accountEmail,
    fromEmail: "nao.ishida@hollin.jp",
    sender: "ISHIDA Nao <nao.ishida@hollin.jp>",
    recipients: ["owner@example.com"],
    subject: "Re: TA application",
    preview: "林さん まだ本件ではほかにRAを依頼していないので",
    attachments: [],
    receivedAt: "2026-10-26T05:19:33Z",
    workflowState: "suggestions",
    replyState: "none",
    workState: "none",
    recommendedAction: "reply",
    urgencyReasons: [],
    managerSentence: "",
    linkedRecordCount: 0,
    cardPreview: "",
    cardContentFlags: [],
    verificationMatched: false,
    triage: {
      queue: "needs_reply",
      priority: "medium",
      disposition: "inbox",
      flags: [],
      reason: "",
      summary: "",
      suggestedAction: "",
      labels: [],
      suggestedLabels: [],
      dismissedLabels: [],
      source: "system",
      userLockedFields: [],
      version: 1,
    },
  };
}

function props(
  accountEmail: string,
  showReceivingAccount: boolean,
): ComponentProps<typeof InboxMessageListRow> {
  return {
    message: message(accountEmail),
    checked: false,
    selected: false,
    pinBusy: false,
    showReceivingAccount,
    onMarkerCommand: vi.fn(),
    onLongPress: vi.fn(),
    onSelect: vi.fn(),
  };
}

it("distinguishes same-looking deliveries with neutral receiving-account badges", () => {
  render(
    <>
      <InboxMessageListRow {...props("linwen@gmail.com", true)} />
      <InboxMessageListRow {...props("linwen@ruri.hollin.jp", true)} />
    </>,
  );
  const rows = screen.getAllByRole("option");
  for (const [index, email] of ["linwen@gmail.com", "linwen@ruri.hollin.jp"].entries()) {
    const badge = within(rows[index]).getByLabelText(`Received by ${email}`);
    expect(badge).toHaveClass("om-inbox-account-badge");
    expect(badge).toHaveAttribute("title", `Received by ${email}`);
    expect(rows[index].getAttribute("aria-label")).toContain(`Received by ${email}`);
  }
});

it("labels the owner's own sent mail with the sending account, not as received", () => {
  const base = props("linwen@gmail.com", true);
  render(<InboxMessageListRow {...base} message={{ ...base.message, direction: "outgoing" }} />);
  const badge = screen.getByLabelText("Sent from linwen@gmail.com");
  expect(badge).toHaveAttribute("title", "Sent from linwen@gmail.com");
  expect(screen.getByRole("option").getAttribute("aria-label")).toContain("Sent from linwen@gmail.com");
  expect(screen.getByRole("option").getAttribute("aria-label")).not.toContain("Received by");
});

it("hides redundant account badges in a single-account view", () => {
  render(<InboxMessageListRow {...props("linwen@gmail.com", false)} />);
  expect(screen.queryByLabelText("Received by linwen@gmail.com")).not.toBeInTheDocument();
  expect(screen.getByRole("option").getAttribute("aria-label")).not.toContain("Received by");
});
it("shows the actionable processing status without replacing the message preview", () => {
  render(<InboxMessageListRow {...props("owner@example.com", false)} processingLabel="Draft awaiting approval" />);
  expect(screen.getByText("Draft awaiting approval")).toHaveAttribute("title", "Draft awaiting approval");
  expect(screen.getByText("林さん まだ本件ではほかにRAを依頼していないので")).toBeVisible();
});

it("shows when a snoozed conversation returns and offers Unsnooze", () => {
  const base = props("linwen@gmail.com", false);
  const onUnsnooze = vi.fn();
  const snoozedUntil = new Date(Date.now() + 86_400_000).toISOString();
  render(<InboxMessageListRow {...base} message={{ ...base.message, snoozedUntil }} snoozeChip="Returns Tue 09:00" onUnsnooze={onUnsnooze} />);
  expect(screen.getByText("Returns Tue 09:00")).toHaveClass("om-snooze-chip");
  expect(screen.getByRole("option").getAttribute("aria-label")).toContain("Returns Tue 09:00");
  screen.getByRole("button", { name: "Unsnooze Re: TA application" }).click();
  expect(onUnsnooze).toHaveBeenCalledOnce();
});

it("shows no snooze chip once the snooze time has passed", () => {
  const base = props("linwen@gmail.com", false);
  render(<InboxMessageListRow {...base} message={{ ...base.message, snoozedUntil: new Date(Date.now() - 60_000).toISOString() }} snoozeChip="Returns 09:00" onUnsnooze={vi.fn()} />);
  expect(screen.queryByText("Returns 09:00")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Unsnooze/ })).not.toBeInTheDocument();
});
