import { beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { SuggestionsPanel } from "./SuggestionsPanel";
import { ApprovalInbox } from "./ApprovalInbox";
import { SafeMessageMarkdown } from "./BriefingReport";
import { EmailPreviewLink } from "./EmailPreviewLink";
const mocks = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), email: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/work", useSearchParams: () => new URLSearchParams() }));
vi.mock("./ManagerWorkspaceProvider", () => ({ useManagerWorkspace: () => ({ userId: "preview-test", workspace: { proposalBatches: [] }, updateWorkspaceState: vi.fn() }) }));
vi.mock("@/components/manager-desk", () => ({ formatRelativeDate: () => "Today" }));
vi.mock("@/lib/api/approvals", () => ({ listApprovals: mocks.list, getApprovalDetail: mocks.detail }));
vi.mock("@/lib/api/email-messages", () => ({ getEmailMessageDetail: mocks.email }));
vi.mock("@/components/email/EmailConversationReader", () => ({ EmailConversationReader: () => <p>Full source conversation</p> }));
const item = { id: "preview-proposal", kind: "proposal", title: "Research meeting", status: "pending", item_type: "create_calendar_item", reason: "Meeting confirmed", source_label: "Hale", group_key: "calendar", view: "suggested" };
const packet = { id: item.id, title: item.title, summary: "", reason: "", status: "pending", updatedAt: "2026-10-16T00:00:00Z", source: { type: "email", messageId: "source-1", email: { id: "source-1", subject: "Meeting source", sender: "Hale", receivedAt: "2026-10-16T00:00:00Z" } }, mutations: [{ id: "calendar-mutation", kind: "create_calendar_item", calendarItem: { title: "Research meeting", startsAt: "2026-10-17T00:00:00Z" } }], selectedMutationIds: ["calendar-mutation"], dependencies: [], canApproveSelected: true };
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  window.history.replaceState(null, "", "/work?view=calendar");
  mocks.list.mockResolvedValue({ items: [item], total: 1, counts: { suggested: 1, attention: 1, later: 0, history: 0 } });
  mocks.detail.mockReset().mockResolvedValue({ proposal: packet });
  mocks.email.mockResolvedValue({ id: "source-1", subject: "Meeting source", sender: "Hale", receivedAt: "2026-10-16T00:00:00Z", bodyText: "Meeting confirmed", attachments: [], triage: { labels: [] } });
});
it("opens a calendar review email in place and Escape returns to the retained review", async () => {
  renderWithIntl(<ApprovalInbox destination="work" />, { locale: "en" });
  fireEvent.click(await screen.findByRole("button", { name: /Research meeting/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Open email" }));
  expect(await screen.findByText("Full source conversation")).toBeVisible();
  expect(window.location.pathname + window.location.search).toBe("/work?view=calendar");
  expect(screen.queryByRole("button", { name: "Approve selected" })).toBeNull();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.getByRole("button", { name: "Open email" })).toBeVisible();
  expect(screen.queryByText("Full source conversation")).toBeNull();
  expect(window.location.pathname + window.location.search).toBe("/work?view=calendar");
});
it("keeps an unavailable source preview closable on the current page", async () => {
  mocks.email.mockRejectedValueOnce(new Error("Email unavailable"));
  renderWithIntl(<EmailPreviewLink messageId="missing">Source</EmailPreviewLink>, { locale: "en" });
  const trigger = screen.getByRole("button", { name: "Source" });
  trigger.focus(); fireEvent.click(trigger);
  expect(await screen.findByRole("alert")).toHaveTextContent("Email unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Close email" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).toHaveFocus();
  expect(window.location.pathname + window.location.search).toBe("/work?view=calendar");
});

it("returns to a reply review with its unsaved revision instructions intact", async () => {
  const reply = { ...item, id: "reply-preview", kind: "email_reply", item_type: "email_reply", status: "draft" };
  mocks.list.mockResolvedValue({ items: [reply], total: 1, counts: { suggested: 1, attention: 1, later: 0, history: 0 } });
  mocks.detail.mockResolvedValue({ draft: { id: reply.id, message_id: "source-1", suggested_reply: "Draft reply", to_email: "hale@example.com" } });
  renderWithIntl(<ApprovalInbox destination="work" />, { locale: "en" });
  fireEvent.click(await screen.findByRole("button", { name: /Research meeting/ }));
  const feedback = await screen.findByRole("textbox", { name: "Changes for the draft" });
  fireEvent.change(feedback, { target: { value: "Please keep this unsaved revision" } });
  fireEvent.click(screen.getByRole("button", { name: "Open source email and version history" }));
  expect(await screen.findByText("Full source conversation")).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Changes for the draft" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to review" }));
  expect(screen.getByRole("textbox", { name: "Changes for the draft" })).toHaveValue("Please keep this unsaved revision");
  expect(window.location.pathname + window.location.search).toBe("/work?view=calendar");
});

it("keeps loading, claim evidence, and source email inside one Suggestions panel and restores both scroll positions", async () => {
  window.history.replaceState(null, "", "/relationships");
  const contact = { ...item, id: "panel-contact", title: "Hale Ruo", item_type: "create_contact",
    review_payload: { contact: { label: "Hale Ruo", email: "hale@example.com" } } };
  const contactPacket = {
    ...packet, id: contact.id, title: contact.title,
    mutations: [{ id: "contact-1", kind: "create_contact", contact: { label: "Hale Ruo", email: "hale@example.com" } }],
    selectedMutationIds: ["contact-1"],
    proposalSources: [
      { id: "source-row", type: "email", sourceKey: "email:source-1", relation: "source", label: "Hale", subject: "Meeting source", emailMessageId: "source-1" },
      { id: "other-row", type: "email", sourceKey: "email:other", relation: "source", label: "Office", subject: "Other email", emailMessageId: "other" },
    ],
    fieldEvidence: [{ id: "evidence", proposalId: contact.id, mutationId: "contact-1", field: "contact.email", value: "hale@example.com", excerpt: "Hale Ruo <hale@example.com>", sourceId: "source-row" }],
  };
  mocks.list.mockResolvedValue({ items: [contact], total: 1, counts: { suggested: 1 } });
  let finish!: (value: unknown) => void;
  mocks.detail.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  renderWithIntl(<SuggestionsPanel destination="relationships" />, { locale: "en" });
  fireEvent.click(screen.getByRole("button", { name: /Suggestions/ }));
  const panel = screen.getByRole("dialog", { name: "Suggestions" });
  const row = await within(panel).findByRole("button", { name: /Hale Ruo/ });
  const list = row.closest<HTMLElement>('[data-page="list"]')!;
  list.scrollTop = 177;
  row.focus();
  fireEvent.click(row);
  expect(within(panel).getByRole("status", { hidden: false })).toHaveTextContent("Loading review");
  expect(screen.getAllByRole("dialog")).toEqual([panel]);
  await act(async () => finish({ item: contact, proposal: contactPacket }));

  const evidence = within(panel).getByText("Source evidence").closest("details")!;
  fireEvent.click(evidence.querySelector("summary")!);
  const claim = within(evidence).getByText("Email address").closest("article")!;
  expect(within(claim).getByText("Hale Ruo <hale@example.com>")).toBeVisible();
  expect(within(claim).queryByText("Other email")).toBeNull();
  const source = within(claim).getByRole("button", { name: /Meeting source/ });
  const review = evidence.closest<HTMLElement>('[data-page="review"]')!;
  review.scrollTop = 253;
  source.focus();
  fireEvent.click(source);
  expect(await within(panel).findByText("Full source conversation")).toBeVisible();
  expect(mocks.email).toHaveBeenCalledWith("source-1", expect.anything(), expect.anything());
  expect(screen.getAllByRole("dialog")).toEqual([panel]);
  review.scrollTop = 0;
  fireEvent.click(within(panel).getByRole("button", { name: "Back to review" }));
  expect(review.scrollTop).toBe(253);
  expect(evidence).toHaveAttribute("open");
  expect(source).toHaveFocus();
  list.scrollTop = 0;
  fireEvent.click(within(panel).getByRole("button", { name: "Back to suggestions" }));
  expect(list.scrollTop).toBe(177);
  expect(row).toHaveFocus();
});

it("opens email references in Markdown help on the same page", async () => {
  renderWithIntl(<SafeMessageMarkdown>{"[Source email](/en/inbox?message=source-1)"}</SafeMessageMarkdown>, { locale: "en" });
  fireEvent.click(screen.getByRole("button", { name: "Source email" }));
  expect(await screen.findByText("Full source conversation")).toBeVisible();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(window.location.pathname + window.location.search).toBe("/work?view=calendar");
});