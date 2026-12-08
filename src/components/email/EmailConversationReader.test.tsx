import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, it, expect, vi } from "vitest";
import en from "@/messages/en.json";
import { EmailConversationReader } from "./EmailConversationReader";
import type { EmailConversationMessage } from "@/lib/types";
vi.mock("next/dynamic", () => ({ default: () => () => null }));
const mail: EmailConversationMessage = { id: "selected", kind: "inbound", source: "stored", fromLabel: "Hale", fromEmail: "hale@example.org", toEmails: ["owner@example.org"], subject: "Lecture", bodyText: "", bodyHtml: "<p>&nbsp;</p>", occurredAt: "2026-10-18T12:00:00Z", attachments: [{ id: "file", filename: "Lecture.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", downloadUrl: "/file" }] };
const host = { messageId: mail.id, fields: ["from", "to", "date", "subject", "cc", "bcc"] as const };
function show(messages = [mail], hosted = true, nextOffset?: number, contentLanguage?: { mode: "source"; language: string }) {
 return render(<NextIntlClientProvider locale="en" messages={en}><EmailConversationReader selectedMessageId={mail.id} items={[]} conversation={{ messages, nextOffset, contentLanguage }} hostMetadata={hosted ? host : undefined} /></NextIntlClientProvider>);
}
describe("email information ownership", () => {
 it("shows attachment-only mail without repeated metadata, original disclosure or blank HTML", () => {
  const { container } = show();
  expect(container.querySelector(".email-conversation-message-heading")).toBeNull();
  expect(container.querySelector(".email-conversation-addresses")).toBeNull();
  expect(container.querySelector(".om-email-thread-html")).toBeNull();
  expect(screen.queryByText("Original email")).toBeNull();
  expect(screen.queryByText("Addresses and recipients")).toBeNull();
  expect(screen.getAllByText("Lecture.docx")).toHaveLength(1);
 });
 it("moves HTML-only history out of the attachment body and into a folded Timeline turn", () => {
  const report = { id: "report", filename: "Report.docx", contentType: "application/octet-stream", downloadUrl: "/report" };
  const { container } = show([{
    ...mail,
    attachments: [...mail.attachments!, report],
    bodyHtml: '<p><br></p><blockquote>Earlier reply</blockquote><ul><li><a href="/file">Lecture.docx</a></li></ul>',
  }]);
  const body = container.querySelector(".email-conversation-body")!;
  const attachments = screen.getByRole("region", { name: "Attachments" });
  expect(body.firstElementChild).toBe(attachments);
  expect(attachments).toHaveTextContent("2");
  expect(screen.getAllByRole("link", { name: "Lecture.docx" })).toHaveLength(1);
  expect(screen.getByRole("link", { name: "Report.docx" })).toHaveAttribute("href", "/report");
  expect(screen.queryByText("Quoted conversation")).toBeNull();
  expect(body).not.toHaveTextContent("Earlier reply");
  const earlier = screen.getByText(/1 earlier message/).closest("details")!;
  earlier.open = true;
  const turn = earlier.querySelector("button")!;
  expect(turn).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(turn);
  expect(screen.getByText("Earlier reply")).toBeVisible();
 });
 it("keeps an ordinary body link and authored text below the attachment block", () => {
  const { container } = show([{ ...mail, bodyHtml: '<p>See <a href="https://example.org">the agenda</a>.</p>' }]);
  const body = container.querySelector(".email-conversation-body")!;
  expect(body.firstElementChild).toBe(screen.getByRole("region", { name: "Attachments" }));
  expect(body.lastElementChild).toHaveTextContent("See the agenda.");
  expect(screen.getByRole("link", { name: "the agenda" })).toHaveAttribute("href", "https://example.org");
  expect(screen.queryByText("Quoted conversation")).toBeNull();
 });
 it("does not leave an empty selected card when all content and metadata are elsewhere", () => {
  const { container } = show([{ ...mail, attachments: [] }]);
  expect(container.querySelector(".email-conversation-message")).toBeNull();
 });
 it("standalone readers retain sender, address, date, subject and recipients once", () => {
  show([mail], false);
  for (const text of ["Hale", "hale@example.org", "owner@example.org", "Lecture"]) expect(screen.getAllByText(text, { exact: true })).toHaveLength(1);
 });
 it("shows an image attachment once, excluding an image already embedded in the body", () => {
  const image = { id: "image", filename: "Diagram.png", contentType: "image/png", downloadUrl: "/image" };
  const { container, unmount } = show([{ ...mail, attachments: [image, image] }]);
  expect(screen.getAllByText("Diagram.png")).toHaveLength(1);
  expect(container.querySelectorAll("img")).toHaveLength(1);
  unmount();
  const view = show([{ ...mail, attachments: [image], bodyHtml: '<img src="/api/email/messages/selected/attachments/image?disposition=inline">' }]);
  expect(view.container.querySelectorAll("img")).toHaveLength(1);
  expect(view.container.querySelector(".om-email-attachment-gallery")).toBeNull();
 });
 it("does not repeat a quoted inline image in the source attachment gallery", () => {
  const image = { id: "image", filename: "Diagram.png", contentType: "image/png", downloadUrl: "/image" };
  const bodyText = "Confirmed\n\nOn Oct 13, 2026, at 1:00 AM, Other <other@example.org> wrote:\n> Earlier source";
  const bodyHtml = '<p>Confirmed</p><blockquote>Earlier source<img src="/api/email/messages/selected/attachments/image?disposition=inline"></blockquote>';
  const { container } = show([{ ...mail, bodyText, bodyHtml, attachments: [image] }]);
  expect(container.querySelector(".om-email-attachment-gallery")).toBeNull();
  expect(container.querySelector(".email-conversation-history")).toBeNull();
  expect(container.querySelector('.email-conversation-earlier [data-source="quoted"]')).not.toBeNull();
 });
 it("keeps earlier metadata and different subjects in one unified earlier timeline", () => {
  const earlier = { ...mail, id: "earlier", subject: "Changed subject", occurredAt: "2026-10-17T12:00:00Z", bodyText: "Earlier source", bodyHtml: undefined, attachments: [] };
  const latest = { ...mail, bodyText: "Confirmed\n\nOn Oct 13, 2026, at 1:00 AM, Other <other@example.org> wrote:\n> Unique quote", bodyHtml: undefined };
  const { container } = show([earlier, latest]);
  fireEvent.click(screen.getByText("2 earlier messages"));
  fireEvent.click(container.querySelector('button.email-conversation-message-heading')!);
  expect(screen.getByText("Changed subject")).toBeVisible();
  expect(container.querySelector('.email-conversation-earlier [data-message-id="quote:selected:quoted-1"]')).not.toBeNull();
  expect(container.querySelectorAll(".email-conversation-history")).toHaveLength(0);
  fireEvent.click(screen.getByRole("tab", { name: "Graph" }));
  expect(container.querySelectorAll(".email-conversation-history")).toHaveLength(0);
  expect(container.querySelector('[data-message-id="selected"] .email-conversation-message-heading')).toBeNull();
 });
 it("keeps a draft's forwarded content without extracting it as saved history", () => {
  const draft = { ...mail, id: "draft", source: "draft" as const, kind: "draft" as const, bodyHtml: undefined, bodyText: "Draft intro\n\nOn Oct 13, 2026, at 1:00 AM, Other <other@example.org> wrote:\n> Forwarded source content", attachments: [] };
  const { container } = show([mail, draft]);
  fireEvent.click(container.querySelector('button.email-conversation-message-heading')!);
  expect(container.querySelector('[data-message-id="draft"] .email-conversation-body')).toHaveTextContent("Forwarded source content");
  expect(container.querySelector(".email-conversation-history")).toBeNull();
 });
 it("deduplicates quoted history after loading its saved source", async () => {
  const latest = { ...mail, bodyText: "Confirmed\n\nOn Oct 13, 2026, at 1:00 AM, Other <other@example.org> wrote:\n> Earlier source", bodyHtml: undefined };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: { conversation: { messages: [{ ...mail, id: "older", fromEmail: "other@example.org", occurredAt: "2026-10-17T00:00:00Z", bodyText: "Earlier source", bodyHtml: undefined }] } } }) }));
  const { container } = show([latest], true, 50);
  expect(container.querySelector('.email-conversation-earlier [data-source="quoted"]')).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
  await waitFor(() => expect(container.querySelector('[data-source="quoted"]')).toBeNull());
  expect(container.querySelector('[data-message-id="older"]')).not.toBeNull();
  vi.unstubAllGlobals();
 });
 it("deduplicates repeated attachment rows and renders only 1 attachment when ghost rows exist", () => {
  const ghost1 = { id: "ghost-1", filename: "Revision.docx", contentType: "application/docx" };
  const stored = { id: "stored-1", filename: "Revision.docx", contentType: "application/docx", downloadUrl: "/api/email/messages/selected/attachments/stored-1" };
  const ghost2 = { id: "ghost-2", filename: "Revision.docx", contentType: "application/docx" };
  const { container } = show([{ ...mail, attachments: [ghost1, stored, ghost2] }]);
  const attachmentSection = container.querySelector(".email-conversation-attachment-block");
  expect(attachmentSection).not.toBeNull();
  expect(attachmentSection?.querySelector(".email-conversation-attachment-title span")?.textContent).toBe("1");
  const rows = container.querySelectorAll(".email-conversation-attachment-row");
  expect(rows).toHaveLength(1);
  expect(rows[0].tagName.toLowerCase()).toBe("a");
  expect(rows[0]).toHaveAttribute("href", "/api/email/messages/selected/attachments/stored-1");
 });
 it("shows Reply/Forward/Related badges, Summary for important folded emails, and allows separating related threads", () => {
  const earlierReply: EmailConversationMessage = {
   ...mail,
   id: "earlier-reply",
   subject: "Re: RA in projects on China",
   occurredAt: "2026-07-09T03:35:00Z",
   inReplyTo: "root@mail",
   summary: "Confirms Oct 10 combined issue hypothesis.",
   bodyText: "10月10日の合併号だったことを確認しました。",
   bodyHtml: undefined,
   attachments: [],
  };
  const earlierForward: EmailConversationMessage = {
   ...mail,
   id: "earlier-fwd",
   subject: "Fwd: RA in projects on China",
   occurredAt: "2026-07-08T13:49:00Z",
   summary: "Forwards database comparison notes.",
   bodyText: "転送します。",
   bodyHtml: undefined,
   attachments: [],
  };
  const laterTopic: EmailConversationMessage = {
   ...mail,
   id: "later-topic",
   subject: "契約条件の変更について",
   occurredAt: "2026-11-16T02:00:00Z",
   relatedTopic: true,
   threadKey: "gmail:contract",
   summary: "Proposes updated RA contract hours from November.",
   bodyText: "森田先生、契約条件の変更についてご相談です。",
   bodyHtml: undefined,
   attachments: [],
  };
  const { container } = show([earlierReply, earlierForward, mail, laterTopic]);
  expect(screen.getByText(/Includes 1 related thread on the same topic/)).toBeVisible();
  fireEvent.click(screen.getByText(/2 earlier messages/));
  expect(container.querySelector('[data-message-id="earlier-reply"]')).toHaveAttribute("data-relation", "reply");
  expect(container.querySelector('[data-message-id="earlier-fwd"]')).toHaveAttribute("data-relation", "forward");
  expect(screen.getByText("Confirms Oct 10 combined issue hypothesis.")).toBeVisible();
  expect(screen.getAllByText("Summary:").length).toBeGreaterThanOrEqual(2);

  const laterDetails = container.querySelector(".email-conversation-later") as HTMLDetailsElement;
  laterDetails.open = true;
  fireEvent(laterDetails, new Event("toggle"));
  expect(container.querySelector('[data-message-id="later-topic"]')).toHaveAttribute("data-relation", "topic");
  expect(screen.getByText("Proposes updated RA contract hours from November.")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Separate thread" }));
  expect(container.querySelector('[data-message-id="later-topic"]')).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show related thread" }));
  expect(container.querySelector('[data-message-id="later-topic"]')).not.toBeNull();
 });

 it("uses selected app language for folded summaries by default and follows source language when configured", () => {
  const japaneseEmail: EmailConversationMessage = {
   ...mail,
   id: "jp-earlier",
   subject: "研究打ち合わせ",
   summary: "Confirmed the People’s Daily database comparison results.",
   occurredAt: "2026-10-17T10:00:00Z",
   bodyText: "森田さん\n人民日報データベースの照合結果を確認しました。",
   bodyHtml: undefined,
   attachments: [],
  };
  window.localStorage.removeItem("albarque-content-language-mode");
  const { unmount } = show([japaneseEmail, mail]);
  fireEvent.click(screen.getByText("1 earlier message"));
  expect(screen.getByText("Confirmed the People’s Daily database comparison results.")).toBeVisible();
  unmount();

  window.localStorage.setItem("albarque-content-language-mode", "product");
  show([japaneseEmail, mail], true, undefined, { mode: "source", language: "en" });
  fireEvent.click(screen.getByText("1 earlier message"));
  // The source-language fallback is the email's own text, so it is not labeled as a summary.
  expect(screen.queryByText("Summary:")).not.toBeInTheDocument();
  expect(screen.getByText("人民日報データベースの照合結果を確認しました。")).toBeVisible();
  window.localStorage.removeItem("albarque-content-language-mode");
 });
});

describe("earlier message actions and markers", () => {
 const selected: EmailConversationMessage = { ...mail, attachments: [], bodyHtml: undefined, bodyText: "Latest note.", inReplyTo: "<a@x>", references: ["<a@x>"] };
 const earlier: EmailConversationMessage = {
  id: "earlier", kind: "inbound", source: "stored", fromLabel: "Mina", fromEmail: "mina@example.org",
  toEmails: ["owner@example.org", "bob@example.org"], subject: "Lecture", occurredAt: "2026-10-18T10:00:00Z",
  messageHeaderId: "<a@x>", inReplyTo: "<root@x>", references: ["<root@x>"],
  bodyText: "Can we meet on Friday afternoon?\n\nOn Sat, Oct 17, 2026 at 9:00 AM Ken <ken@example.org> wrote:\n> Please share your availability for next week.",
  attachments: [{ id: "agenda", filename: "Agenda.pdf", contentType: "application/pdf", downloadUrl: "/agenda" }],
 };
 const sent: EmailConversationMessage = {
  id: "sent", kind: "sent", source: "stored", fromLabel: "Owner", fromEmail: "owner@example.org",
  toEmails: ["mina@example.org"], subject: "Lecture", occurredAt: "2026-10-18T11:00:00Z",
  messageHeaderId: "<s@x>", inReplyTo: "<a@x>", references: ["<a@x>"], bodyText: "Friday works for me.",
 };
 function showWithActions(messages: EmailConversationMessage[], onMessageAction = vi.fn()) {
  const view = render(<NextIntlClientProvider locale="en" messages={en}><EmailConversationReader selectedMessageId={selected.id} items={[]} conversation={{ messages }} hostMetadata={host} onMessageAction={onMessageAction} /></NextIntlClientProvider>);
  fireEvent.click(screen.getByText(/earlier messages?/));
  return { ...view, onMessageAction };
 }
 function row(container: HTMLElement, id: string) {
  return container.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
 }

 it("offers reply, reply all and forward on saved inbound mail only", () => {
  window.localStorage.clear();
  const { container, onMessageAction } = showWithActions([earlier, sent, selected]);
  const earlierRow = row(container, "earlier");
  fireEvent.click(within(earlierRow).getByRole("button", { name: "Reply to this message" }));
  fireEvent.click(within(earlierRow).getByRole("button", { name: "Reply all to this message" }));
  fireEvent.click(within(earlierRow).getByRole("button", { name: "Forward this message" }));
  expect(onMessageAction.mock.calls.map(([action]) => [action.kind, action.message.id])).toEqual([
   ["reply", "earlier"], ["reply_all", "earlier"], ["forward", "earlier"],
  ]);
  expect(within(row(container, "sent")).queryByRole("group", { name: "Actions for this message" })).toBeNull();
 });

 it("hides reply all when the earlier email had a single recipient", () => {
  const { container } = showWithActions([{ ...earlier, toEmails: ["owner@example.org"] }, selected]);
  expect(within(row(container, "earlier")).queryByRole("button", { name: "Reply all to this message" })).toBeNull();
 });

 it("replies to a quoted excerpt through the saved email that quotes it", () => {
  const { container, onMessageAction } = showWithActions([earlier, selected]);
  const quoted = container.querySelector<HTMLElement>('[data-source="quoted"]')!;
  expect(quoted).toHaveClass("is-quoted");
  expect(within(quoted).getByText("Quoted excerpt")).toBeInTheDocument();
  expect(within(quoted).getByText(/Quoted in Mina's email/)).toBeInTheDocument();
  fireEvent.click(within(quoted).getByRole("button", { name: "Reply quoting this" }));
  const [action] = onMessageAction.mock.calls[0];
  expect(action.kind).toBe("reply");
  expect(action.message.id).toBe("earlier");
  expect(action.quote?.bodyText).toContain("Please share your availability");
 });

 it("keeps the relation badge and drops the duplicate Reply label", () => {
  const { container } = showWithActions([earlier, sent, selected]);
  const earlierRow = row(container, "earlier");
  expect(within(earlierRow).getByText("↩ Reply")).toHaveClass("email-conversation-relation-badge", "is-reply");
  expect(earlierRow.querySelector("small")!.textContent).not.toMatch(/^Reply ·/);
 });

 it("flags attachments on collapsed rows and expands or collapses every earlier row", () => {
  const { container } = showWithActions([earlier, sent, selected]);
  expect(within(row(container, "earlier")).getByRole("img", { name: "Has attachments" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  for (const id of ["earlier", "sent"]) expect(row(container, id).querySelector(".email-conversation-message-heading")).toHaveAttribute("aria-expanded", "true");
  expect(within(row(container, "earlier")).queryByRole("img", { name: "Has attachments" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
  for (const id of ["earlier", "sent"]) expect(row(container, id).querySelector(".email-conversation-message-heading")).toHaveAttribute("aria-expanded", "false");
 });

 it("reveals trimmed quoted history inside a saved email on request", () => {
  const { container } = showWithActions([earlier, selected]);
  const earlierRow = row(container, "earlier");
  fireEvent.click(earlierRow.querySelector(".email-conversation-message-heading")!);
  expect(earlierRow.querySelector(".email-conversation-body")).not.toHaveTextContent("Please share your availability");
  const visibleBefore = earlierRow.querySelector(".email-conversation-body > .om-email-thread-html, .email-conversation-body > div:not(.email-conversation-trimmed)")?.textContent;
  fireEvent.click(within(earlierRow).getByRole("button", { name: /Show quoted history/ }));
  expect(earlierRow.querySelector(".email-conversation-body")).toHaveTextContent("Please share your availability");
  // The trimmed history opens below the toggle; the visible text and the toggle stay put.
  const toggle = within(earlierRow).getByRole("button", { name: /Hide quoted history/ });
  const trimmed = earlierRow.querySelector(".email-conversation-trimmed")!;
  expect(trimmed).toHaveTextContent("Please share your availability");
  expect(toggle.compareDocumentPosition(trimmed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(toggle.previousElementSibling?.textContent).toBe(visibleBefore);
  fireEvent.click(within(earlierRow).getByRole("button", { name: /Hide quoted history/ }));
  expect(earlierRow.querySelector(".email-conversation-body")).not.toHaveTextContent("Please share your availability");
 });

 it("folds rich history in the current message and groups repeated excerpts until the original is available", () => {
  const venue = 'Please share your availability for next week.';
  const current = { ...selected,
    bodyText: `Latest note.\n\nFrom: Ken <ken@example.org>\nSent: Saturday, October 17, 2026 09:00\nTo: Mina <mina@example.org>\nSubject: Lecture\n\n${venue}`,
    bodyHtml: `<p>Latest note.</p><blockquote><p><strong>${venue}</strong></p></blockquote>`,
  };
  const { container, unmount } = showWithActions([earlier, current]);
  const currentBody = row(container, current.id).querySelector<HTMLElement>(".email-conversation-body")!;
  const toggle = within(currentBody).getByRole("button", { name: "Show quoted history" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(currentBody).not.toHaveTextContent(venue);
  expect(container.querySelectorAll('[data-source="quoted"]')).toHaveLength(1);
  expect(screen.getByText(/Quoted in 2 emails/)).toBeVisible();
  fireEvent.click(toggle);
  expect(currentBody.querySelector(".email-conversation-trimmed strong")).toHaveTextContent(venue);
  unmount();

  const original: EmailConversationMessage = { ...earlier, id: "original", fromEmail: "ken@example.org",
    fromLabel: "Ken", bodyText: venue, messageHeaderId: "<root@x>", inReplyTo: undefined, references: undefined,
    occurredAt: "2026-10-17T00:00:00Z", attachments: [] };
  const withOriginal = showWithActions([original, earlier, current]);
  expect(withOriginal.container.querySelectorAll('[data-source="quoted"]')).toHaveLength(0);
  expect(row(withOriginal.container, original.id)).toBeInTheDocument();
 });

 it("marks mail that arrived after the last visit to this conversation", () => {
  window.localStorage.clear();
  const first = showWithActions([earlier, selected]);
  // First visit records what was seen without marking anything as new.
  expect(screen.queryByText("New")).toBeNull();
  first.unmount();
  const newer = { ...earlier, id: "newer", messageHeaderId: "<n@x>", occurredAt: "2026-10-18T11:30:00Z", bodyText: "One more thing about Friday." };
  window.localStorage.setItem("albarque-conversation-seen:selected", String(Date.parse("2026-10-18T12:00:00Z") - 60 * 60 * 1000));
  const { container } = showWithActions([earlier, newer, selected]);
  expect(within(row(container, "newer")).getByText("New")).toBeInTheDocument();
  expect(within(row(container, "earlier")).queryByText("New")).toBeNull();
  expect(screen.getByText("1 new since your last visit")).toBeInTheDocument();
  window.localStorage.clear();
 });

 it("omits row actions when the host cannot respond", () => {
  render(<NextIntlClientProvider locale="en" messages={en}><EmailConversationReader selectedMessageId={selected.id} items={[]} conversation={{ messages: [earlier, selected] }} hostMetadata={host} /></NextIntlClientProvider>);
  fireEvent.click(screen.getByText(/earlier messages?/));
  expect(screen.queryByRole("group", { name: "Actions for this message" })).toBeNull();
 });
});

describe("hidden remote images", () => {
 it("shows images, and remembers the sender when asked", async () => {
  const hidden = { ...mail, attachments: [], bodyHtml: '<p>News</p><span class="om-email-blocked-image">[image blocked]</span>', hasBlockedRemoteImages: true };
  const fetchMock = vi.fn(async (url: string) => ({ ok: true, json: async () => url.endsWith("/sender-images")
    ? { sender: "hale@example.org" }
    : { message: { conversation: { messages: [{ ...hidden, hasBlockedRemoteImages: false, bodyHtml: '<p>News</p><img src="https://cdn.example.org/a.png">' }] } } } }));
  vi.stubGlobal("fetch", fetchMock);
  show([hidden]);
  expect(screen.getByText("Images in this email are hidden to protect your privacy.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Always show from hale@example.org" }));
  await waitFor(() => expect(screen.getByText("Images from hale@example.org will always show.")).toBeInTheDocument());
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/email/messages/selected/sender-images", "/api/email/messages/selected?thread_offset=0&images=show"]);
  expect(screen.queryByRole("button", { name: "Show images" })).toBeNull();
  vi.unstubAllGlobals();
 });
});
