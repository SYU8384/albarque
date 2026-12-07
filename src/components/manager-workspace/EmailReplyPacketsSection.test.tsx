import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { dispatchEmailSendSettled } from "@/lib/email-send-events";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { EmailReplyPacketsSection } from "./EmailReplyPacketsSection";
import enMessages from "../../../messages/en.json";

const packets = [
  {
    id: "draft-1",
    messageId: "message-1",
    subject: "Re: graduate-school advisor",
    fromEmail: "ruohale@gmail.com",
    receivedAt: "2026-08-23T08:00:00.000Z",
    triageQueue: "needs_reply",
    triagePriority: "high",
    summary: "Direct reply about graduate-school advisor.",
    actionItems: ["Reply with your decision"],
    draft: {
      state: "draft",
      revisionCount: 1,
      preparedAt: "2026-08-23T08:30:00.000Z",
      staleReason: null,
      staleAt: null,
      replyLanguage: null,
      bodyPreview: "何様\nご返信ありがとうございます。\n"
    },
    siblingPacketIds: ["batch-1"]
  }
];

function renderSection(props: Partial<Parameters<typeof EmailReplyPacketsSection>[0]> = {}) {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <EmailReplyPacketsSection packets={packets} locale="en" {...props} />
    </NextIntlClientProvider>
  );
}

describe("EmailReplyPacketsSection", () => {
  it("returns null when there are no packets", () => {
    const { container } = renderSection({ packets: [] });
    expect(container.innerHTML).toBe("");
  });

  it("renders sender, subject, summary, and action buttons", () => {
    renderSection();
    expect(screen.getByText("ruohale@gmail.com")).toBeInTheDocument();
    expect(screen.getByText("Re: graduate-school advisor")).toBeInTheDocument();
    expect(screen.getByText(/Direct reply about graduate-school advisor/)).toBeInTheDocument();
    expect(screen.getByText(/Approve & send/)).toBeInTheDocument();
    expect(screen.getByText(/Revise/)).toBeInTheDocument();
    expect(screen.getByText(/Reject/)).toBeInTheDocument();
  });

  it("hides version history when the draft has only one version", () => {
    renderSection();
    expect(screen.queryByText(/Version history/)).not.toBeInTheDocument();
  });

  it("shows version history when the draft has prior versions", () => {
    renderSection({
      packets: [{ ...packets[0], draft: { ...packets[0].draft, revisionCount: 2 } }]
    });
    expect(screen.getByText("Version history (1)")).toBeInTheDocument();
  });

  it("disables approve when the draft still contains a [Name] placeholder", () => {
    renderSection({
      packets: [{ ...packets[0], draft: { ...packets[0].draft, bodyPreview: "Hi [Name],\n\nThanks." } }]
    });
    expect(screen.getByRole("button", { name: "Approve & send" })).toBeDisabled();
    expect(screen.getByText(/Recipient name is missing/)).toBeInTheDocument();
  });

  it("saves a recipient name through the draft PATCH endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderSection({
      onChanged: vi.fn(),
      packets: [{ ...packets[0], draft: { ...packets[0].draft, bodyPreview: "Hi [Name],\n\nThanks." } }]
    });

    await user.type(screen.getByLabelText("Recipient name"), "Prof. Hale");
    await user.click(screen.getByRole("button", { name: "Save name" }));

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/email/drafts/draft-1",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ recipientName: "Prof. Hale" }) })
    );
    vi.unstubAllGlobals();
  });

  it("returns once approve & send is queued and restores the packet after Undo", async () => {
    const at = new Date(Date.now() + 10_000).toISOString();
    const send = { id: "s1", draftId: "draft-1", subject: packets[0].subject, sendAt: at, undoUntil: at, state: "pending" as const, completedAt: null };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ queuedSend: send, ownerId: "owner" }), { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    const onChanged = vi.fn();
    const user = userEvent.setup();
    renderSection({ onChanged });

    await user.click(screen.getByRole("button", { name: "Approve & send" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/email/drafts/draft-1/send", expect.objectContaining({ method: "POST" }));
    const sending = await screen.findByRole("button", { name: "Sending…" });
    expect(sending).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    onChanged.mockClear();
    act(() => dispatchEmailSendSettled({ ownerId: "owner", send: { ...send, state: "cancelled" } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve & send" })).toBeEnabled());
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("hides the packet once its queued send completes", async () => {
    const at = new Date(Date.now() + 10_000).toISOString();
    const send = { id: "s1", draftId: "draft-1", subject: packets[0].subject, sendAt: at, undoUntil: at, state: "pending" as const, completedAt: null };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ queuedSend: send, ownerId: "owner" }), { status: 202 })));
    const user = userEvent.setup();
    renderSection({ onChanged: vi.fn() });
    await user.click(screen.getByRole("button", { name: "Approve & send" }));
    await screen.findByRole("button", { name: "Sending…" });
    act(() => dispatchEmailSendSettled({ ownerId: "owner", send: { ...send, state: "completed" } }));
    await waitFor(() => expect(screen.queryByText("Re: graduate-school advisor")).not.toBeInTheDocument());
    vi.unstubAllGlobals();
  });
});
