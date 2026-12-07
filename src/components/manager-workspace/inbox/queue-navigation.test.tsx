import { render, screen, fireEvent, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import en from "@/messages/en.json";
import zh from "@/messages/zh-CN.json";
import { InboxQueueNavigation } from "./queue-navigation";
const counts = { suggestions: 8, important: 3, waiting: 4, fyi: 5, done: 6, spam: 2, trash: 1 };
const unreadCounts = { suggestions: 2, important: 1, waiting: 0, fyi: 3, done: 1, spam: 0, trash: 0 };
it("selects one queue directly, keeps it selected on repeat, and makes all mail explicit", () => {
  const onSelect = vi.fn(), onIntent = vi.fn();
  render(<NextIntlClientProvider locale="en" messages={en}><InboxQueueNavigation selected={["important"]} counts={counts} unreadCounts={unreadCounts} unreadOnly={false} onSelect={onSelect} onIntent={onIntent}/></NextIntlClientProvider>);
  expect(onSelect).not.toHaveBeenCalled();
  const review = screen.getByRole("button", { name: "For review" });
  expect(review).toHaveAttribute("aria-pressed", "true");
  expect(review).toHaveAccessibleDescription("3 messages. Read first, then decide what to do.");
  fireEvent.focus(review);
  expect(onSelect).not.toHaveBeenCalled();
  expect(within(review).getByLabelText("3 messages")).toBeVisible();
  fireEvent.click(review);
  expect(onSelect).toHaveBeenLastCalledWith(["important"]);
  fireEvent.click(screen.getByRole("button", { name: "Needs action" }));
  expect(onSelect).toHaveBeenLastCalledWith(["suggestions"]);
  fireEvent.click(screen.getByRole("button", { name: "All mail" }));
  expect(onSelect).toHaveBeenLastCalledWith([]);
});
it("preserves a legacy/saved union without falsely selecting a single queue", () => {
  render(<NextIntlClientProvider locale="zh-CN" messages={zh}><InboxQueueNavigation selected={["important", "suggestions"]} counts={counts} unreadCounts={unreadCounts} unreadOnly onSelect={vi.fn()} onIntent={vi.fn()}/></NextIntlClientProvider>);
  expect(screen.getByRole("status")).toHaveTextContent("需要行动 或 待查看 · 3 封未读");
  expect(screen.getByRole("status")).toHaveTextContent("包含任一所选队列");
  for (const button of screen.getAllByRole("button")) expect(button).toHaveAttribute("aria-pressed", "false");
});
it("does not present missing or stale counts as an empty queue", () => {
  render(<NextIntlClientProvider locale="en" messages={en}><InboxQueueNavigation selected={["fyi"]} counts={null} unreadCounts={null} unreadOnly={false} onSelect={vi.fn()} onIntent={vi.fn()}/></NextIntlClientProvider>);
  expect(screen.getByRole("status")).toHaveTextContent("Updating counts…");
  expect(within(screen.getByRole("button", { name: "FYI" })).getByLabelText("Updating counts…")).toHaveTextContent("—");
});

it("composes optional status filters with a modifier without moving mail",()=>{
 const onSelect=vi.fn();
 render(<NextIntlClientProvider locale="en" messages={en}><InboxQueueNavigation selected={["important"]} counts={counts} unreadCounts={unreadCounts} unreadOnly={false} onSelect={onSelect} onIntent={vi.fn()}/></NextIntlClientProvider>);
 fireEvent.click(screen.getByRole("button",{name:"Needs action"}),{ctrlKey:true});
 expect(onSelect).toHaveBeenLastCalledWith(["important","suggestions"]);
});
