import React from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatPendingEmailSendCard } from "./ChatPendingEmailSendCard";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";

afterEach(() => vi.unstubAllGlobals());

describe("ChatPendingEmailSendCard", () => {
  it("shows external recipient warning and sends only after explicit user click", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ ok: true, sentAt: "2026-11-16T13:38:00Z" }));
    vi.stubGlobal("fetch", fetchMock);

    renderWithIntl(
      <ChatPendingEmailSendCard
        locale="en"
        pending={{
          draftId: "draft-1",
          expectedUpdatedAt: "2026-11-16T13:30:00Z",
          fromEmail: "me@hollin.jp",
          toEmails: ["partner@gmail.com"],
          subject: "Schedule",
          externalDomains: ["gmail.com"],
        }}
      />,
    );

    expect(screen.getByText(/External recipients: gmail\.com/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Confirm & send" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/email/drafts/draft-1/send",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ expectedUpdatedAt: "2026-11-16T13:30:00Z" }),
        }),
      ),
    );
    expect(await screen.findByText("Email sent.")).toBeInTheDocument();
  });
});
