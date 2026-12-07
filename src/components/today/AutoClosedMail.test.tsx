import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import type { InboxMessageListItem } from "@/lib/types";
import { AutoClosedMail, closeReason, isClosedBySystem } from "./AutoClosedMail";

function mail(id: string, reason: string, queue: "needs_reply" | "to_do" = "to_do"): InboxMessageListItem {
  return {
    id, subject: "Subject " + id, fromEmail: id + "@example.com", sender: "Sender " + id, recipients: [], preview: "", cardPreview: "",
    cardContentFlags: [], attachments: [], verificationMatched: false, receivedAt: "2026-11-01T00:00:00Z", workflowState: "done",
    recommendedAction: "none", urgencyReasons: [], managerSentence: "", replyState: "none", workState: "none", linkedRecordCount: 0,
    triage: { queue, priority: "medium", disposition: "archived", flags: [], reason, summary: "", suggestedAction: "", labels: [], suggestedLabels: [], dismissedLabels: [], source: "system", userLockedFields: [], version: 1 },
  };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
afterEach(() => vi.unstubAllGlobals());

describe("closeReason and isClosedBySystem", () => {
  it("reads the system's reasons and ignores everything else", () => {
    expect(isClosedBySystem(mail("a", "Closed automatically: its deadline passed more than 7 days ago."))).toBe(true);
    expect(isClosedBySystem(mail("a", "Archived in Gmail."))).toBe(true);
    expect(isClosedBySystem(mail("a", "User marked the email done."))).toBe(false);
    expect(isClosedBySystem(mail("a", "Automatic conversation: resolved — all done"))).toBe(false);
    expect(closeReason(mail("a", "Closed automatically: its deadline passed more than 7 days ago."))).toBe("Its deadline passed more than 7 days ago.");
    expect(closeReason(mail("a", "Archived in Gmail."))).toBe("Archived in Gmail.");
  });
});

describe("Closed for you", () => {
  it("lists only mail the system closed, with the reason, and opens it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ messages: [
      mail("auto", "Closed automatically: its one-time link or code has expired."),
      mail("manual", "User marked the email done."),
      { ...mail("confirmed", "Closed automatically: a later email confirmed it."), triage: { ...mail("confirmed", "").triage, reason: "Closed automatically: a later email confirmed it.", confirmedRequest: true } },
      mail("gmail", "Archived in Gmail."),
    ] })));
    const onOpen = vi.fn();
    renderWithIntl(<AutoClosedMail onOpen={onOpen} />);
    expect(await screen.findByText("Its one-time link or code has expired.")).toBeInTheDocument();
    expect(screen.getByText("Archived in Gmail.")).toBeInTheDocument();
    expect(screen.queryByText("Subject manual")).not.toBeInTheDocument();
    expect(screen.queryByText("Subject confirmed")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Subject auto" }));
    expect(onOpen).toHaveBeenCalledWith("auto");
  });
  it("restores a row to the queue it came from and removes it", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) =>
      String(input).includes("/triage") ? json({ message: {} }) : json({ messages: [mail("a", "Archived in Gmail.", "needs_reply")] }));
    vi.stubGlobal("fetch", fetchMock);
    renderWithIntl(<AutoClosedMail onOpen={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Restore" }));
    await waitFor(() => expect(screen.queryByText("Subject a")).not.toBeInTheDocument());
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/triage"))! as unknown as [string, RequestInit];
    expect(call[0]).toBe("/api/email/messages/a/triage");
    expect(JSON.parse(String(call[1].body))).toEqual({ disposition: "inbox", queue: "needs_reply" });
  });
  it("keeps the row and says so when the restore fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) =>
      String(input).includes("/triage") ? json({}, 500) : json({ messages: [mail("a", "Archived in Gmail.")] })));
    renderWithIntl(<AutoClosedMail onOpen={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "Restore" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not restore it");
    expect(screen.getByText("Subject a")).toBeInTheDocument();
  });
  it("says nothing was closed, and offers a retry when loading fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ messages: [mail("manual", "User marked the email done.")] })));
    const { unmount } = renderWithIntl(<AutoClosedMail onOpen={vi.fn()} />);
    expect(await screen.findByText("Nothing has been closed for you yet.")).toBeInTheDocument();
    unmount();
    vi.stubGlobal("fetch", vi.fn(async () => json({}, 500)));
    renderWithIntl(<AutoClosedMail onOpen={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load closed mail.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});
