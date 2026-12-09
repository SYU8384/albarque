import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { onInboxMailboxRequest, setSidebarMailbox } from "./sidebar-inbox-slot";
import { SidebarMailboxes } from "./SidebarMailboxes";

afterEach(() => act(() => setSidebarMailbox(null)));

it("lists the mailbox's places, marks the one shown, and hands a pick to the Inbox page", () => {
  const picked = vi.fn();
  const stop = onInboxMailboxRequest(picked);
  renderWithIntl(<SidebarMailboxes spamUnread={7} />, { locale: "en" });
  const group = screen.getByRole("group", { name: "Mailboxes" });
  expect(Array.from(group.querySelectorAll("button.om-sidebar-mailbox")).map(button => button.textContent))
    .toEqual(["Drafts", "Sent", "Snoozed", "Muted", "Spam7", "Trash"]);
  act(() => setSidebarMailbox("sent"));
  expect(screen.getByRole("button", { name: "Sent" })).toHaveAttribute("aria-current", "page");
  fireEvent.click(screen.getByRole("button", { name: "Trash" }));
  expect(picked).toHaveBeenCalledWith("trash");
  stop();
});
