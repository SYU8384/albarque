import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UpdatesHighlight } from "./UpdatesHighlight";
import Link from "next/link";
import type { ChatMessage } from "@/lib/types";
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key, useLocale: () => "en" }));
afterEach(cleanup);
function toggleDetails() {
 fireEvent.click(screen.getByRole("button", { name: "messageActions" }));
 fireEvent.click(screen.getByRole("menuitem", { name: "details" }));
}
const message: ChatMessage = { id: "highlight", role: "assistant", body: "Sign the form.\n\nPlease return it.", proactive: { eventId: "event", sourceMessageId: "mail", sender: "Office", receivedAt: "now", highlight: { kind: "attention", summary: "Sign the form.", significance: "Your TA appointment needs this paperwork.", nextStep: "Please return it.", replyAppropriate: true, evidence: [{ messageId: "mail", quote: "Please sign and return." }] } } };
it("folds evidence, exposes draft and source actions without inference", () => {
 const onDraft = vi.fn(); const { container } = render(<UpdatesHighlight message={message} busy={false} actions={<Link href="/inbox?message=mail">View email</Link>} onReply={() => {}} onDraft={onDraft}/>);
 expect(container.querySelector(".updates-evidence")).not.toBeVisible(); expect(screen.getByText("Your TA appointment needs this paperwork.")).not.toBeVisible(); toggleDetails(); expect(screen.getByText("Please sign and return.")).toBeVisible(); fireEvent.click(screen.getByRole("button", { name: "makeDraft" })); expect(onDraft).toHaveBeenCalledOnce(); expect(screen.getByRole("link", { name: "View email" })).toHaveAttribute("href", "/inbox?message=mail"); expect(container.querySelector("article")).toHaveAttribute("id", "update-highlight");
});
it("supports right-click and keyboard reply menus", () => {
 const onReply = vi.fn(); const { container } = render(<UpdatesHighlight message={message} busy={false} actions={null} onReply={onReply} onDraft={() => {}}/>);
 fireEvent.contextMenu(container.querySelector("article")!); expect(screen.getByRole("menuitem", { name: "askAboutThis" })).toHaveFocus(); fireEvent.click(screen.getByRole("menuitem", { name: "askAboutThis" })); expect(onReply).toHaveBeenCalledOnce(); expect(screen.queryByRole("menu")).toBeNull(); fireEvent.click(screen.getByRole("button", { name: "messageActions" })); fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" }); expect(screen.getByRole("button", { name: "messageActions" })).toHaveFocus();
});
it("retains complete legacy text under Details and hides unsupported drafts", () => {
 const legacy = { ...message, proactive: { ...message.proactive!, highlight: undefined }, body: "Legacy summary.\n\nLong explanation.\n\nNext step." };
 const { container } = render(<UpdatesHighlight message={legacy} busy={false} actions={null} onReply={() => {}} onDraft={() => {}}/>); expect(container.querySelector(".updates-evidence")).toHaveTextContent("Legacy summary. Long explanation. Next step."); expect(screen.queryByRole("button", { name: "makeDraft" })).toBeNull();
});

it("preserves legacy next steps and separately stored details", () => {
 const legacy = { ...message, proactive: { ...message.proactive!, highlight: undefined, details: "Weekly work limit explanation." }, body: "Reduce your TA hours.\n\nAgree hours with your supervisor and reply." };
 const { container } = render(<UpdatesHighlight message={legacy} busy={false} actions={null} onReply={() => {}} onDraft={() => {}}/>);
 expect(screen.getAllByText("Agree hours with your supervisor and reply.").some(element => !element.closest(".updates-evidence"))).toBe(true);
 expect(container.querySelector(".updates-evidence")).toHaveTextContent("Weekly work limit explanation.");
 expect(container.querySelector(".updates-evidence")).toHaveTextContent("Agree hours with your supervisor and reply.");
});
it("folds a precise sent attachment reference with the existing follow-up draft button",()=>{
 const sent={...message,proactive:{...message.proactive!,highlight:{...message.proactive!.highlight!,postSendReview:true,attachmentEvidence:[{messageId:"mail",attachmentId:"file",filename:"TA form.pdf",sha256:"hash",location:"Page 1, Application date",quote:"April 14, 2026"}]}}};
 const onDraft=vi.fn();const {container}=render(<UpdatesHighlight message={sent} busy={false} actions={null} onReply={()=>{}} onDraft={onDraft}/>);
 expect(screen.getByText("April 14, 2026")).not.toBeVisible();toggleDetails();expect(screen.getByText("April 14, 2026")).toBeVisible();expect(screen.getByRole("link",{name:"TA form.pdf"})).toHaveAttribute("href","/api/email/messages/mail/attachments/file?disposition=inline");expect(container.querySelector(".updates-evidence")).toHaveTextContent("Page 1, Application date");fireEvent.click(screen.getByRole("button",{name:"makeDraft"}));expect(onDraft).toHaveBeenCalledOnce();
});
it("discloses unreadable files only inside folded Details",()=>{
 const sent={...message,proactive:{...message.proactive!,highlight:{...message.proactive!.highlight!,postSendReview:true,attachmentCoverage:[{filename:"scanned form.pdf",status:"unreadable"}]}}};
 render(<UpdatesHighlight message={sent} busy={false} actions={null} onReply={()=>{}} onDraft={()=>{}}/>);expect(screen.getByText(/scanned form.pdf/)).not.toBeVisible();toggleDetails();expect(screen.getByText(/scanned form.pdf/)).toBeVisible();
});
it("keeps manager questions in the menu and omits empty primary rows", () => {
 const onReply = vi.fn(); const { container } = render(<UpdatesHighlight message={message} busy={false} actions={null} showDraftButton={false} onReply={onReply} onDraft={() => {}}/>);
 expect(screen.queryByRole("button", { name: "replyToMessage" })).toBeNull();
 expect(screen.queryByRole("button", { name: "askAboutThis" })).toBeNull();
 expect(container.querySelector(".updates-highlight-primary")).toBeNull();
 fireEvent.click(screen.getByRole("button", { name: "messageActions" }));
 fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
 expect(screen.getByRole("menuitem", { name: "details" })).toHaveFocus();
 fireEvent.click(screen.getByRole("menuitem", { name: "askAboutThis" }));
 expect(onReply).toHaveBeenCalledOnce();
});
it("keeps busy manager questions disabled", () => {
 const onReply = vi.fn(); render(<UpdatesHighlight message={message} busy actions={null} showDraftButton={false} onReply={onReply} onDraft={() => {}}/>);
 fireEvent.click(screen.getByRole("button", { name: "messageActions" }));
 expect(screen.getByRole("menuitem", { name: "askAboutThis" })).toBeDisabled();
 fireEvent.click(screen.getByRole("menuitem", { name: "askAboutThis" }));
 expect(onReply).not.toHaveBeenCalled();
});

it("keeps publication time outside prose and sender inside folded source context", () => {
  const published = { ...message, createdAt: "2026-10-19T02:00:00Z" };
  const { container } = render(<UpdatesHighlight message={published} busy={false} actions={<div className="updates-message-actions">View email</div>} onReply={() => {}} onDraft={() => {}}/>);
  expect(container.querySelector(".updates-highlight-meta")).not.toHaveTextContent("Office");
  expect(screen.getByText("Office")).not.toBeVisible();
  expect(container.querySelector(".updates-highlight-content time")).toBeNull();
  expect(container.querySelector(".updates-highlight-meta time")).toHaveAttribute("dateTime", published.createdAt);
  expect(container.querySelector(".updates-message-actions time")).toBeNull();
});

it("cycles menu actions and focuses expanded evidence without changing the reply target", () => {
 const onAction = vi.fn().mockResolvedValue(undefined);
 render(<UpdatesHighlight message={message} busy={false} actions={null} onReply={() => {}} onDraft={() => {}} onAction={onAction}/>);
 fireEvent.click(screen.getByRole("button", {name:"messageActions"}));
 const menu = screen.getByRole("menu");
 expect(screen.getByRole("menuitem", {name:"askAboutThis"})).toHaveFocus();
 fireEvent.keyDown(menu, {key:"ArrowDown"});
 expect(screen.getByRole("menuitem", {name:"details"})).toHaveFocus();
 fireEvent.keyDown(menu, {key:"End"}); expect(screen.getByRole("menuitem", {name:"muteSender"})).toHaveFocus();
 fireEvent.keyDown(menu, {key:"Home"}); expect(screen.getByRole("menuitem", {name:"askAboutThis"})).toHaveFocus();
 fireEvent.click(screen.getByRole("menuitem", {name:"details"}));
 expect(screen.getByRole("region", {name:"details"})).toHaveFocus();
 expect(onAction).not.toHaveBeenCalled();
 toggleDetails(); expect(screen.queryByRole("region", {name:"details"})).toBeNull();
});
it("does not turn generated URLs or images into active content", () => {
 const unsafe = {...message, proactive:{...message.proactive!,highlight:{...message.proactive!.highlight!,summary:"Check [official login](https://invented.test) ![tracker](https://invented.test/pixel)."}}};
 const {container}=render(<UpdatesHighlight message={unsafe} busy={false} actions={null} onReply={()=>{}} onDraft={()=>{}}/>);
 expect(screen.getByText("official login")).toBeVisible(); expect(container.querySelector("a, img")).toBeNull();
});
