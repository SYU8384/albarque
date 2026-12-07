import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { ChatEmailMessage } from "./ChatEmailMessage";
import { chatEmailParts } from "@/lib/chat-email-previews";

const draft = "Subject: RA hours\nTo: office@example.com\n\nDear Professor,\n\nCould we confirm the weekly hours?\n\nBest regards,\nWen";
const body = `First, confirm your availability.\n\n\`\`\`email\n${draft}\n\`\`\`\n\nThen check the deadline.`;

describe("chat email previews", () => {
 it("folds a complete email and preserves surrounding advice and exact copy", async () => {
   const writeText = vi.fn().mockResolvedValue(undefined);
   Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
   const onRevise = vi.fn();
   const view = renderWithIntl(<ChatEmailMessage body={body} onRevise={onRevise} />);
   expect(screen.getByText("First, confirm your availability.")).toBeVisible();
   expect(screen.getByText("Then check the deadline.")).toBeVisible();
   expect(view.container.querySelector("details")).not.toHaveAttribute("open");
   fireEvent.click(screen.getByRole("button", { name: "Copy" }));
   await screen.findByRole("status");
   expect(writeText).toHaveBeenCalledWith(draft);
   fireEvent.click(screen.getByRole("button", { name: "Shorten" }));
   expect(onRevise).toHaveBeenCalledWith(expect.stringContaining(draft.replace(/\s+/g, " ")));
   fireEvent.click(screen.getByRole("button", { name: "Adjust tone" }));
   expect(onRevise).toHaveBeenLastCalledWith(expect.stringContaining("Ask which tone"));
 });
 it("recognizes the older Japanese draft while leaving the next numbered advice outside", () => {
   const mail = "石田先生\n\nご連絡が遅くなり申し訳ございません。\n本日中に送付いたします。\n\nよろしくお願いいたします。\n\n林文";
   const parts = chatEmailParts(`2. **Holding reply to Ishida**\n\n${mail}\n\n3. **Copy 杉本** to ask the cap.`);
   expect(parts.filter(p => p.kind === "email")).toEqual([{ kind: "email", text: mail }]);
   expect(parts.at(-1)?.text).toContain("3. **Copy 杉本**");
 });
 it("folds complete older emails in unlabeled fences, including subject and multiline signatures", () => {
   const japanese = "件名：勤務時間のご相談\n\n森田先生\n\nいつもお世話になっております。\n\nどうぞよろしくお願いいたします。\n\n署名\n大学院都市科学研究科";
   const fenced = "```\n" + japanese + "\n```\n\nNext steps.";
   expect(chatEmailParts(fenced).filter(p => p.kind === "email")).toEqual([{ kind: "email", text: japanese }]);
   expect(chatEmailParts("```\nSubject: An example\nNot an email\n```\n").filter(p => p.kind === "email")).toHaveLength(0);
 });
 it("leaves ordinary prose and non-email code alone and supports multiple drafts", () => {
   expect(chatEmailParts("Please draft an email to 石田先生.").every(p => p.kind === "markdown")).toBe(true);
   expect(chatEmailParts("```text\nSubject: Example\n```\n").filter(p => p.kind === "email")).toHaveLength(0);
   expect(chatEmailParts(body + "\n" + body).filter(p => p.kind === "email")).toHaveLength(2);
 });
 it("shows a copy failure and disables revisions while busy", async () => {
   Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error("Denied")) } });
   renderWithIntl(<ChatEmailMessage body={body} busy onRevise={vi.fn()} />);
   expect(screen.getByRole("button", { name: "Shorten" })).toBeDisabled();
   fireEvent.click(screen.getByRole("button", { name: "Copy" }));
   await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Could not copy"));
 });
 it("localizes draft controls", () => {
   renderWithIntl(<ChatEmailMessage body={body} onRevise={vi.fn()} />, { locale: "zh-CN" });
   expect(screen.getByRole("button", { name: "精简" })).toBeVisible();
   expect(screen.getByText("未发送")).toBeVisible();
 });
});