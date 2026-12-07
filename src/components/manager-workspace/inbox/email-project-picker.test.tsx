import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import { ToastProvider } from "@/components/primitives/Toast";
import messages from "@/messages/en.json";
import { EmailProjectPicker } from "./email-project-picker";

afterEach(() => vi.unstubAllGlobals());

it("links an email from the keyboard and undoes the saved link", async () => {
  const user = userEvent.setup();
  const recent = { id: "recent", updatedAt: "2026-11-06T01:00:00Z", title: "Journal revision", linked: false, canAdd: true };
  const older = { ...recent, id: "older", title: "Course planning" };
  const saved = { ...recent, updatedAt: "2026-11-06T02:00:00Z", linked: true };
  const fetcher = vi.fn(async (_url: string, options?: RequestInit) => {
    const edit = options?.body ? JSON.parse(String(options.body)) : null;
    return Response.json({ projects: [edit?.to ? saved : recent, older] });
  });
  vi.stubGlobal("fetch", fetcher);

  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo">
    <ToastProvider><EmailProjectPicker messageId="email-1" /></ToastProvider>
  </NextIntlClientProvider>);
  const trigger = screen.getByRole("button", { name: "Add to project" });
  await user.click(trigger);
  const menu = screen.getByRole("dialog", { name: "Add to project" });
  const search = within(menu).getByRole("textbox", { name: "Search projects" });
  expect(search).toHaveFocus();
  await user.type(search, "journal");
  expect(within(menu).queryByText("Course planning")).not.toBeInTheDocument();
  await user.keyboard("{ArrowDown}{Enter}");
  const linked = await screen.findByRole("button", { name: "Journal revision" });
  expect(linked).toHaveFocus();
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({
    from: null, to: { id: recent.id, updatedAt: recent.updatedAt }, locale: "en"
  });
  await user.click(linked);
  expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove from project" })).toBeVisible();
  await user.keyboard("{Escape}");
  expect(linked).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Add to project" })).toBeVisible());
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toEqual({
    from: { id: saved.id, updatedAt: saved.updatedAt }, to: null, locale: "en"
  });
});
