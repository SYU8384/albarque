import { NextIntlClientProvider } from "next-intl";
import { render, screen, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import messages from "@/messages/en.json";
import { ProjectsSurface } from "./ProjectsSurface";

vi.mock("next/navigation", () => ({ usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search) }));

afterEach(() => vi.unstubAllGlobals());

it("archives, undoes to the original status, restores, and confirms permanent deletion", async () => {
  window.history.replaceState(null, "", "/projects");
  const id = "11111111-1111-4111-8111-111111111111";
  const title = "Research";
  const endpoint = "/api/projects/" + id;
  let project = { id, title, summary: "Paper revisions", status: "paused", updatedAt: "2026-11-06T00:00:00Z" };
  let revision = 0;
  const fetcher = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === "/api/projects?summary=1") return Response.json({ projects: [project] });
    if (path === endpoint && options?.method === "PATCH") {
      const input = JSON.parse(String(options.body));
      expect(input.expectedUpdatedAt).toBe(project.updatedAt);
      project = { ...project, status: input.status, updatedAt: new Date(++revision * 1000).toISOString() };
      return Response.json({ status: project.status, updatedAt: project.updatedAt });
    }
    if (path === endpoint && options?.method === "DELETE") return Response.json({ deleted: true });
    throw new Error("Unexpected request: " + path);
  });
  vi.stubGlobal("fetch", fetcher);
  const user = userEvent.setup();
  const actions = () => screen.findByRole("button", { name: "Actions for Research" });
  const choose = async (name: string) => {
    await user.click(await actions());
    await user.click(screen.getByRole("button", { name }));
  };
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);

  await choose("Archive project");
  expect(await screen.findByRole("status")).toHaveTextContent("Project archived.");
  expect(screen.queryByText(title)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByText("Paused")).toBeVisible();

  await choose("Archive project");
  await user.click(await screen.findByRole("button", { name: "Archived 1" }));
  expect(screen.getByRole("heading", { name: "Archived projects" })).toBeVisible();
  await choose("Restore project");
  expect(await screen.findByText("No archived projects")).toBeVisible();

  await user.click(screen.getByRole("button", { name: "Active projects" }));
  await choose("Delete project…");
  const confirm = screen.getByRole("dialog", { name: "Delete project?" });
  expect(within(confirm).getByText(title)).toBeVisible();
  await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(await actions()).toHaveFocus();
  expect(fetcher.mock.calls.some(([, options]) => options?.method === "DELETE")).toBe(false);

  await choose("Delete project…");
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete project" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Project deleted.");
  expect(screen.queryByText(title)).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: "DELETE" }));
});

it("shows accessible row placeholders until the lightweight list resolves", async () => {
  window.history.replaceState(null, "", "/projects");
  let finish!: (response: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetcher);
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
  const loading = screen.getByRole("status", { name: messages.projects.loading });
  expect(loading.querySelectorAll('[aria-hidden="true"] > div')).toHaveLength(4);
  expect(screen.queryByText(messages.projects.emptyTitle)).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledWith("/api/projects?summary=1", expect.objectContaining({ signal: expect.any(AbortSignal) }));
  await act(async () => finish(Response.json({ projects: [{ id: "p", title: "Research", summary: "Paper", status: "active", updatedAt: "now" }] })));
  expect(await screen.findByText("Research")).toBeVisible();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("offers retry after a failed list load and replaces placeholders with the empty state", async () => {
  window.history.replaceState(null, "", "/projects");
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ projects: [] }));
  vi.stubGlobal("fetch", fetcher);
  render(<NextIntlClientProvider locale="en" messages={messages} timeZone="Asia/Tokyo"><ProjectsSurface active /></NextIntlClientProvider>);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { name: messages.projects.emptyTitle })).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
