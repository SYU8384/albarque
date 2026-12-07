import { beforeEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MailboxDate } from "./mailbox-date";
import type { PendingEmailDraft } from "@/lib/types";
const locale = vi.hoisted(() => ({ value: "en" }));
vi.mock("next-intl", () => ({ useLocale: () => locale.value }));
const item = { id: "date-test", state: "sent", createdAt: "2024-01-02T00:00:00Z", sentAt: "2025-03-04T00:00:00Z", updatedAt: "2026-10-20T00:00:00Z" } as PendingEmailDraft;
beforeEach(() => { locale.value = "en"; });
it("labels creation dates and includes years for older messages", () => {
 render(<MailboxDate item={item} mailbox="drafts" />);
 const time = document.querySelector("time")!;
 expect(time.dateTime).toBe(item.createdAt); expect(time.textContent).toContain("2024"); expect(time.getAttribute("aria-label")).toMatch(/^Created /);
});
it("uses confirmed send time even after later delivery updates", () => {
 render(<MailboxDate item={{ ...item, state: "delivered" }} mailbox="sent" full />);
 const time = document.querySelector("time")!;
 expect(time.dateTime).toBe(item.sentAt); expect(time.textContent).toMatch(/^Sent /); expect(time.textContent).not.toContain("2026");
});
it.each([undefined, "invalid"])("never substitutes updatedAt when a sent timestamp is %s", value => {
 render(<MailboxDate item={{ ...item, sentAt: value }} mailbox="sent" />);
 expect(screen.getByText("Send date unavailable")).toBeInTheDocument(); expect(document.querySelector("time")).toBeNull();
});
it("never labels an uncertain delivery attempt as sent", () => {
 render(<MailboxDate item={{ ...item, state: "delivery_unknown" }} mailbox="sent" />);
 expect(screen.getByText("Send date unavailable")).toBeInTheDocument(); expect(document.querySelector("time")).toBeNull();
});
it("localizes missing dates in Chinese", () => {
 locale.value = "zh-CN"; render(<MailboxDate item={{ ...item, createdAt: undefined }} mailbox="drafts" />);
 expect(screen.getByText("创建日期未知")).toBeInTheDocument();
});
