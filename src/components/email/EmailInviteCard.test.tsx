import { render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import ja from "@/messages/ja.json";
import zh from "@/messages/zh-CN.json";
import type { EmailCalendarInviteView } from "@/lib/email-calendar-invite";
import { ProductTransportProvider } from "@/lib/product-transport/context";
import type { ProductTransport } from "@/lib/product-transport/types";
import type { EmailConversationMessage } from "@/lib/types";
import { EmailInviteCard } from "./EmailInviteCard";
import { EmailConversationReader } from "./EmailConversationReader";
vi.mock("next/dynamic", () => ({ default: () => () => null }));

const base: EmailCalendarInviteView = {
  id: "invite", messageId: "message", icalUid: "sync@example.org", recurrenceId: null, sequence: 0,
  cancelled: false, title: "Design review", startsAt: "2026-12-08T15:00:00.000Z", endsAt: "2026-12-08T16:00:00.000Z",
  allDay: false, organizerTimeZone: "America/New_York", rrule: null, location: "Room 4",
  conferenceUrl: "https://meet.google.com/abc-defg-hij", organizer: { email: "lead@example.org", name: "Lead" },
  attendee: { email: "me@example.org", name: null }, response: "needs_action",
};

function card(invite: Partial<EmailCalendarInviteView>, locale = "en", timeZone = "Asia/Tokyo") {
  const messages = { en, ja, "zh-CN": zh }[locale]!;
  return render(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      <EmailInviteCard invite={{ ...base, ...invite }} timeZone={timeZone} />
    </NextIntlClientProvider>,
  );
}

describe("EmailInviteCard", () => {
  it("shows the event in the reader's zone with the organizer's zone, place, link, organizer and response", () => {
    card({});
    const region = screen.getByRole("region", { name: "Calendar invitation: Design review" });
    expect(region).toHaveAttribute("data-state", "active");
    expect(region).toHaveTextContent(/December 9, 2026.*12:00.*1:00\s?AM.*GMT\+9/);
    expect(region).toHaveTextContent(/Organizer's time: .*December 8, 2026.*10:00.*11:00\s?AM.*\(EST\)/);
    expect(region).toHaveTextContent("Room 4");
    expect(screen.getByRole("link", { name: "Join meeting" })).toHaveAttribute("href", "https://meet.google.com/abc-defg-hij");
    expect(screen.getByRole("link", { name: "Join meeting" })).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(region).toHaveTextContent("Lead (lead@example.org)");
    expect(region).toHaveTextContent("Not answered yet");
  });

  it("omits the organizer's zone when the wall clock is the same", () => {
    card({ organizerTimeZone: "Asia/Seoul" });
    expect(screen.queryByText(/Organizer's time/)).toBeNull();
  });

  it("shows a cancelled state without the meeting link or a response", () => {
    card({ cancelled: true, response: "accepted" });
    const region = screen.getByRole("region", { name: "Cancelled event: Design review" });
    expect(region).toHaveAttribute("data-state", "cancelled");
    expect(within(region).getByRole("status")).toHaveTextContent("The organizer cancelled this event.");
    expect(screen.queryByRole("link", { name: "Join meeting" })).toBeNull();
    expect(region).not.toHaveTextContent("Your response");
  });

  it("shows an all-day event on its own dates, whatever the reader's zone", () => {
    card({ allDay: true, organizerTimeZone: null, startsAt: "2026-12-24T00:00:00.000Z", endsAt: "2026-12-26T00:00:00.000Z" }, "en", "Pacific/Honolulu");
    const region = screen.getByRole("region");
    expect(region).toHaveTextContent(/December 24.*December 25, 2026/);
    expect(region).toHaveTextContent("All day");
    expect(region).not.toHaveTextContent(/AM|PM|HST/);
  });

  it("says a recurring rule in words", () => {
    card({ rrule: "FREQ=WEEKLY;BYDAY=TU", response: "accepted" });
    expect(screen.getByRole("region")).toHaveTextContent("Weekly on Tuesday");
    expect(screen.getByText("Accepted")).toHaveAttribute("data-response", "accepted");
  });

  it("includes the interval, count and end date of a rule", () => {
    const { unmount } = card({ rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=6" });
    expect(screen.getByRole("region")).toHaveTextContent("Every 2 weeks on Monday and Wednesday, 6 times");
    unmount();
    card({ rrule: "FREQ=MONTHLY;UNTIL=20270601T000000Z" });
    expect(screen.getByRole("region")).toHaveTextContent("Monthly, until Jun 1, 2027");
  });

  it("falls back to a generic line for a rule it cannot say exactly, and marks a single changed occurrence", () => {
    card({ rrule: "FREQ=MONTHLY;BYDAY=2TU", recurrenceId: "2026-12-08T15:00:00.000Z" });
    expect(screen.getByRole("region")).toHaveTextContent("Repeats on a custom schedule");
    expect(screen.getByRole("region")).toHaveTextContent("This change is for one occurrence of a repeating event.");
  });

  it("names a mailbox that is not on the guest list", () => {
    card({ attendee: null, response: null, title: null });
    expect(screen.getByRole("region", { name: "Calendar invitation: Untitled event" })).toHaveTextContent("This mailbox isn't on the guest list.");
  });

  it("is translated into Japanese and Simplified Chinese", () => {
    const { unmount } = card({ rrule: "FREQ=WEEKLY;BYDAY=TU", response: "tentative" }, "ja");
    expect(screen.getByRole("region")).toHaveTextContent("毎週火曜日");
    expect(screen.getByRole("region")).toHaveTextContent("未定");
    unmount();
    card({ rrule: "FREQ=DAILY;INTERVAL=3", cancelled: true }, "zh-CN");
    expect(screen.getByRole("region")).toHaveTextContent("每 3 天");
    expect(screen.getByRole("region")).toHaveTextContent("组织者已取消此活动。");
  });
});

describe("invite card in the reader", () => {
  const ics = { id: "ics", filename: "invite.ics", contentType: "text/calendar", downloadUrl: "/ics" };
  const agenda = { id: "agenda", filename: "agenda.pdf", contentType: "application/pdf", downloadUrl: "/agenda" };
  const mail: EmailConversationMessage = {
    id: "message", kind: "inbound", source: "stored", fromLabel: "Lead", fromEmail: "lead@example.org",
    toEmails: ["me@example.org"], subject: "Invitation: Design review", bodyText: "Please join.",
    occurredAt: "2026-12-05T12:00:00Z", attachments: [ics, agenda],
  };
  function reader(load: (id: string) => Promise<EmailCalendarInviteView[]>, wrap = (node: ReactNode) => node) {
    const getEmailMessageCalendarInvites = vi.fn(load);
    const transport = { mailMessages: { getEmailMessageCalendarInvites } } as unknown as ProductTransport;
    render(wrap(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <ProductTransportProvider transport={transport}>
          <EmailConversationReader selectedMessageId={mail.id} items={[]} conversation={{ messages: [mail] }} />
        </ProductTransportProvider>
      </NextIntlClientProvider>,
    ));
    return getEmailMessageCalendarInvites;
  }

  it("shows the card and takes the .ics file out of the attachment list", async () => {
    const load = reader(async () => [base]);
    expect(await screen.findByRole("region", { name: "Calendar invitation: Design review" })).toBeVisible();
    expect(load).toHaveBeenCalledWith("message", "Could not load the calendar invite.", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const attachments = screen.getByRole("region", { name: "Attachments" });
    await waitFor(() => expect(within(attachments).queryByText("invite.ics")).toBeNull());
    expect(attachments).toHaveTextContent("agenda.pdf");
    expect(attachments).toHaveTextContent("1");
  });

  it("keeps the .ics file when no invite is stored or the request fails", async () => {
    reader(async () => { throw new Error("offline"); });
    const attachments = screen.getByRole("region", { name: "Attachments" });
    await waitFor(() => expect(attachments).toHaveTextContent("invite.ics"));
    expect(screen.queryByRole("region", { name: /Calendar invitation/ })).toBeNull();
  });

  it("does not ask for invites when the message has no calendar file", () => {
    mail.attachments = [agenda];
    const load = reader(async () => [base]);
    expect(load).not.toHaveBeenCalled();
    mail.attachments = [ics, agenda];
  });
});
