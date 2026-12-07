import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import ja from "@/messages/ja.json";
import zh from "@/messages/zh-CN.json";
import type { EmailCalendarInviteView } from "@/lib/email-calendar-invite";
import { dispatchEmailSendSettled } from "@/lib/email-send-events";
import type { QueuedEmailSend } from "@/lib/email-send-queue";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import type { ProductTransport } from "@/lib/product-transport/types";
import { EmailInviteCard } from "./EmailInviteCard";

/** Responding from the invite card (step 7d): the reply rides the send queue and its Undo. */

const base: EmailCalendarInviteView = {
  id: "invite-1", messageId: "message-1", icalUid: "sync@example.org", recurrenceId: null, sequence: 2,
  cancelled: false, title: "Design review", startsAt: "2027-01-12T15:00:00.000Z", endsAt: "2027-01-12T16:00:00.000Z",
  allDay: false, organizerTimeZone: null, rrule: null, location: null, conferenceUrl: null,
  organizer: { email: "lead@example.org", name: "Lead" }, attendee: { email: "me@example.org", name: null },
  response: "needs_action", responseUnavailable: null, calendar: { state: "absent" }, clashes: [],
};

function queued(draftId: string, state: QueuedEmailSend["state"] = "pending"): QueuedEmailSend {
  return { id: `send-${draftId}`, draftId, sendAt: "2027-01-01T00:00:10Z", undoUntil: "2027-01-01T00:00:10Z", state, completedAt: null };
}

function setup(invite: Partial<EmailCalendarInviteView> = {}, options: { queuedSend?: boolean; locale?: "en" | "ja" | "zh-CN" } = {}) {
  const prepareEmailCalendarInviteResponse = vi.fn(async () => ({ draftId: "draft-1", updatedAt: "2027-01-01T00:00:00Z" }));
  const removeEmailCalendarInviteFromCalendar = vi.fn(async () => ({ removed: 1 }));
  const sendEmailDraft = vi.fn(async () => options.queuedSend === false
    ? { sentAt: "2027-01-01T00:00:00Z" }
    : { queuedSend: queued("draft-1") });
  const onChanged = vi.fn();
  const transport = {
    mailMessages: { prepareEmailCalendarInviteResponse, removeEmailCalendarInviteFromCalendar },
    mailDrafts: { sendEmailDraft },
  } as unknown as ProductTransport;
  const locale = options.locale ?? "en";
  const messages = { en, ja, "zh-CN": zh }[locale];
  render(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <ProductTransportProvider transport={transport}>
        <EmailInviteCard invite={{ ...base, ...invite }} timeZone="UTC" onChanged={onChanged} />
      </ProductTransportProvider>
    </NextIntlClientProvider>,
  );
  return { prepareEmailCalendarInviteResponse, removeEmailCalendarInviteFromCalendar, sendEmailDraft, onChanged };
}

describe("EmailInviteCard responses", () => {
  it("sends Accept through the queue, which shows Undo, and reloads once it is sent", async () => {
    const mocks = setup();
    const group = screen.getByRole("group", { name: "Respond to Design review" });
    expect(group).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(mocks.sendEmailDraft).toHaveBeenCalled());
    expect(mocks.prepareEmailCalendarInviteResponse).toHaveBeenCalledWith("message-1", "invite-1", "accepted", expect.any(String));
    // Queued, not sent: the send-safety provider owns the 10-second Undo for this draft.
    expect(mocks.sendEmailDraft).toHaveBeenCalledWith("draft-1", expect.any(String), { afterSend: "waiting" }, { resolveWhenQueued: true });
    expect(screen.getByRole("status")).toHaveTextContent("Sending “Accept” to the organizer…");
    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
    expect(mocks.onChanged).not.toHaveBeenCalled();

    act(() => dispatchEmailSendSettled({ send: queued("draft-1", "completed") }));
    await waitFor(() => expect(mocks.onChanged).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Accept" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("changes nothing when the user presses Undo", async () => {
    const mocks = setup();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(mocks.sendEmailDraft).toHaveBeenCalled());
    act(() => dispatchEmailSendSettled({ send: queued("draft-1", "cancelled") }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your response wasn't sent.");
    expect(mocks.onChanged).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Decline" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Decline" })).toBeEnabled();
  });

  it("reports an unknown outcome without inviting a second send", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Maybe" }));
    await waitFor(() => expect(screen.getByRole("status")).toBeInTheDocument());
    act(() => dispatchEmailSendSettled({ send: queued("draft-1", "unknown") }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check Sent before answering again");
  });

  it("treats an immediate send (delayed sending off) as sent", async () => {
    const mocks = setup({}, { queuedSend: false });
    fireEvent.click(screen.getByRole("button", { name: "Maybe" }));
    await waitFor(() => expect(mocks.onChanged).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Maybe" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows an error and sends nothing when the reply cannot be prepared", async () => {
    const mocks = setup();
    mocks.prepareEmailCalendarInviteResponse.mockRejectedValueOnce(new Error("409"));
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not send your response.");
    expect(mocks.sendEmailDraft).not.toHaveBeenCalled();
  });

  it("offers no buttons from a read-only account and says why", () => {
    setup({ responseUnavailable: "read_only" });
    expect(screen.queryByRole("group", { name: /Respond to/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(screen.getByText(/connected read-only/)).toBeInTheDocument();
  });

  it("offers no buttons for an event that ended or a reply the server did not describe", () => {
    setup({ responseUnavailable: "ended" });
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  });

  it("shows the current answer as pressed", () => {
    setup({ response: "tentative" });
    expect(screen.getByRole("button", { name: "Maybe" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Accept" })).toHaveAttribute("aria-pressed", "false");
  });

  it("says the event is already on the calendar and lists clashes", () => {
    setup({
      calendar: { state: "present", source: "google" },
      clashes: [{ title: "Dentist", startsAt: "2027-01-12T15:30:00.000Z", endsAt: "2027-01-12T16:30:00.000Z", allDay: false }],
    });
    expect(screen.getByText("Already on your Google Calendar")).toBeInTheDocument();
    expect(screen.getByText(/Dentist \(/)).toBeInTheDocument();
  });

  it("removes a cancelled event that is on the Albarque calendar", async () => {
    const mocks = setup({ cancelled: true, responseUnavailable: "cancelled", calendar: { state: "present", source: "albarque", calendarItemId: "item-1" } });
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove from calendar" }));
    await waitFor(() => expect(mocks.onChanged).toHaveBeenCalled());
    expect(mocks.removeEmailCalendarInviteFromCalendar).toHaveBeenCalledWith("message-1", "invite-1", expect.any(String));
  });

  it("is translated into Japanese and Simplified Chinese", () => {
    setup({}, { locale: "ja" });
    expect(screen.getByRole("button", { name: "参加" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "未定" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "不参加" })).toBeInTheDocument();
  });

  it("is translated into Simplified Chinese", () => {
    setup({}, { locale: "zh-CN" });
    expect(screen.getByRole("group", { name: "回复 Design review" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "接受" })).toBeInTheDocument();
  });
});
