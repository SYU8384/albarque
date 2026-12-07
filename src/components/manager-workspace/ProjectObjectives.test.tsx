import { NextIntlClientProvider } from "next-intl";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import messages from "@/messages/en.json";
import type { WorkspacePlan } from "@/lib/types";
import { ProjectObjectives } from "./ProjectWorkspaceControls";
const project: WorkspacePlan = { id: "project", title: "Research", kind: "other", status: "active", summary: "", goalIds: [], updatedAt: "2026-11-08T00:00:00Z", milestones: [] };
const objective = { id: "open", projectId: project.id, title: "Review draft", status: "open" as const, sortOrder: 0, updatedAt: project.updatedAt };
afterEach(cleanup);
function mount(patch: Partial<WorkspacePlan> = {}, archived = false) {
  const onViewTimeline = vi.fn();
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectObjectives project={{ ...project, ...patch }} archived={archived} onUpdated={vi.fn()} onViewTimeline={onViewTimeline} /></NextIntlClientProvider>);
  return { onViewTimeline };
}
it("offers one manual action in the empty state without a redundant chat entry or zero badges", () => {
  mount();
  const region = screen.getByRole("region", { name: "Objectives" });
  expect(within(region).getByRole("heading", { name: "Give this project a clear direction" })).toBeVisible();
  expect(within(region).getAllByRole("button", { name: "Add objective" })).toHaveLength(1);
  expect(within(region).queryByRole("button", { name: /Mina/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Current" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Add objective" }));
  expect(screen.getByRole("dialog", { name: "Add objective" })).toBeVisible();
});
it("keeps done items in Current with completion dates and exposes a quiet activity action", () => {
  const { onViewTimeline } = mount({ milestones: [{ ...objective, id: "done", title: "Submit paper", status: "done", completedAt: "2026-11-07T00:00:00Z" }, { ...objective, dueAt: "2026-11-12T00:00:00Z", details: "Agree on revisions" }] });
  expect(screen.getByRole("button", { name: "Current 2" })).toBeVisible();
  expect(screen.getByLabelText("Due Nov 12, 2026").querySelector("time")).toHaveAttribute("datetime", "2026-11-12");
  const rows = screen.getAllByRole("listitem");
  expect(rows[0]).toHaveTextContent("Review draft");
  expect(rows[1]).toHaveTextContent("Completed Nov 7, 2026");
  fireEvent.click(screen.getByRole("button", { name: "View activity" }));
  expect(onViewTimeline).toHaveBeenCalledOnce();
});
it("separates archived objectives and keeps one add action in its empty state", () => {
  mount({ milestones: [{ ...objective, archivedAt: "2026-11-08T00:00:00Z" }] });
  expect(screen.getByRole("heading", { name: "Give this project a clear direction" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Archived 1" }));
  expect(screen.getByText("Review draft")).toBeVisible();
  expect(screen.getByRole("checkbox")).toBeDisabled();
  expect(screen.getAllByRole("button", { name: "Add objective" })).toHaveLength(1);
});
it("does not offer creation in an archived project", () => {
  mount({}, true);
  expect(screen.queryByRole("button", { name: "Add objective" })).toBeNull();
});
it.each(["add", "edit"])("keeps focus while typing an objective in %s mode and restores the opener on close", async mode => {
  const user = userEvent.setup();
  mount(mode === "edit" ? { milestones: [objective] } : {});
  if (mode === "edit") await user.click(screen.getByLabelText("Actions for Review draft"));
  const opener = screen.getByRole("button", { name: mode === "edit" ? "Edit" : "Add objective" });
  await user.click(opener);
  const title = screen.getByRole("textbox", { name: "Objective" });
  await user.clear(title);
  await user.type(title, "Finish the research draft");
  expect(title).toHaveValue("Finish the research draft");
  expect(title).toHaveFocus();
  const details = screen.getByRole("textbox", { name: "Details (optional)" });
  await user.type(details, "Review the evidence and revise the conclusion.");
  expect(details).toHaveValue("Review the evidence and revise the conclusion.");
  expect(details).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(opener).toHaveFocus();
});