import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TodayChat, RelationshipChat } from "./TodayChat";
import { AssistantIdentityProvider } from "../primitives/assistant-identity";
import type { TodaySource } from "@/lib/today-context";
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
const id = "10000000-0000-4000-8000-000000000001";
const sources: TodaySource[] = [{ key: "paper", kind: "project", id }];
let fetcher: ReturnType<typeof vi.fn>, running: boolean, completed: boolean;
let submitted: Record<string, unknown> | undefined;
beforeEach(() => {
  running = false; completed = false; submitted = undefined; sessionStorage.clear();
  fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === "/api/manager/conversations" && options?.method === "POST") return Response.json({ conversation: { id } });
    if (url === "/api/manager/chat-runs" && options?.method === "POST") {
      submitted = JSON.parse(String(options.body)); running = true;
      return Response.json({ run: { id: "run", conversationId: id, clientTurnId: submitted!.clientTurnId, status: "running", updatedAt: "now", retryable: false } });
    }
    if (url === "/api/manager/chat-runs") return Response.json({ runs: running || completed ? [{ id: "run", conversationId: id, clientTurnId: submitted?.clientTurnId, status: completed ? "succeeded" : "running", updatedAt: "now", retryable: false }] : [] });
    return Response.json({ messages: completed ? [{ id: "response", role: "assistant", body: "The revised table is the current next step." }] : [] });
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const mount = (owner = "owner") => {
  const updated = vi.fn();
  render(<AssistantIdentityProvider name="Aoi"><TodayChat owner={owner} day="2026-11-07" sources={sources} onUpdated={updated} /></AssistantIdentityProvider>);
  return updated;
};
it("preserves typing while an accepted submission is in flight", async () => {
  let resolve!: (value: Response) => void;
  const original = fetcher.getMockImplementation() as (url: string, options?: RequestInit) => Promise<Response>;
  fetcher.mockImplementation((url: string, options?: RequestInit) => url === "/api/manager/chat-runs" && options?.method === "POST"
    ? new Promise<Response>(r => { resolve = r; }) : original(url, options));
  mount(); fireEvent.click(screen.getByRole("button", { name: "Chat with Aoi" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "First question" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(resolve).toBeDefined());
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "My next question" } });
  await act(async () => resolve(Response.json({ run: { id: "run", conversationId: id, status: "running", updatedAt: "now" } })));
  expect(screen.getByRole("textbox")).toHaveValue("My next question");
  expect(sessionStorage.getItem("albarque.today-chat.owner.2026-11-07.draft")).toBe("My next question");
});
it("appends extracted notes to the latest composer text", async () => {
  let resolve!: (value: Response) => void;
  fetcher.mockImplementation(() => new Promise<Response>(r => { resolve = r; }));
  mount(); fireEvent.click(screen.getByRole("button", { name: "Chat with Aoi" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Before extraction" } });
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(["notes"], "meeting.txt")] } });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Newer edits" } });
  await act(async () => resolve(Response.json({ filename: "meeting.txt", text: "Extracted notes" })));
  expect(screen.getByRole("textbox")).toHaveValue("Newer edits\n\n[meeting.txt]\nExtracted notes");
});
it("does not publish a previous owner's late admission into the next owner's chat", async () => {
  let finish!: (value: Response) => void;
  const original = fetcher.getMockImplementation() as (url: string, options?: RequestInit) => Promise<Response>;
  fetcher.mockImplementation((url: string, options?: RequestInit) => url === "/api/manager/chat-runs" && options?.method === "POST"
    ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, options));
  const content = (owner: string) => <TodayChat owner={owner} day="2026-11-07" sources={sources} onUpdated={vi.fn()} />;
  const { rerender } = render(content("first"));
  fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Private question" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(finish).toBeDefined());
  rerender(content("second"));
  fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Second owner's draft" } });
  await act(async () => finish(Response.json({ run: { id: "private-run", conversationId: id, status: "running", updatedAt: "now" } })));
  expect(screen.getByRole("textbox")).toHaveValue("Second owner's draft");
  expect(screen.queryByText("Private question")).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
});
it("opens with the configured name without any inference or conversation creation", async () => {
  mount(); fireEvent.click(screen.getByRole("button", { name: "Chat with Aoi" }));
  expect(screen.getByRole("dialog", { name: "Aoi" })).toHaveAttribute("aria-modal", "false");
  expect(screen.getByRole("textbox", { name: "Message Aoi" })).toHaveValue("");
  expect(fetcher).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Chat with Aoi" })).toHaveClass("om-button-primary");
  expect(screen.getByRole("heading", { name: "How can I help today?" })).toBeVisible();
  for (const prompt of ["What should I focus on today?", "I have 30 minutes. What should I work on?"]) {
    fireEvent.click(screen.getByRole("button", { name: prompt }));
    expect(screen.getByRole("textbox")).toHaveValue(prompt);
    expect(screen.getByRole("textbox")).toHaveFocus();
    expect(fetcher).not.toHaveBeenCalled();
  }
});
it("preserves a draft through dismissal and isolates it by account/day", () => {
  mount(); fireEvent.click(screen.getByRole("button", { name: "Chat with Aoi" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "An unsent note" } });
  fireEvent.keyDown(document, { key: "Escape" }); expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Chat with Aoi" })); expect(screen.getByRole("textbox")).toHaveValue("An unsent note");
  cleanup(); mount("other"); fireEvent.click(screen.getByRole("button", { name: "Chat with Aoi" })); expect(screen.getByRole("textbox")).toHaveValue("");
});
it("admits a durable contextual request, keeps it running when closed and reveals completion", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const updated = mount();
  fireEvent.click(screen.getByRole("button", { name: "Chat with Aoi" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "What should I do next?" } });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(submitted).toBeDefined());
  expect(submitted).toMatchObject({ mode: "chat", userMessage: "What should I do next?", todayChat: { day: "2026-11-07", sources } });
  expect(submitted).not.toHaveProperty("workspaceSnapshot");
  fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
  completed = true; running = false;
  await act(async () => { await vi.advanceTimersByTimeAsync(12500); });
  expect(updated).toHaveBeenCalled(); expect(screen.getByRole("button", { name: /Chat with Aoi/ })).toHaveTextContent("New response");
  fireEvent.click(screen.getByRole("button", { name: /Chat with Aoi/ }));
  expect(screen.getByText("The revised table is the current next step.")).toBeInTheDocument();
});
it("retries uncertain admission with the same request identity", async () => {
  let firstId: unknown;
  fetcher.mockImplementation(async (url: string, options?: RequestInit) => {
    if (url === "/api/manager/conversations") return Response.json({ conversation: { id } });
    if (url === "/api/manager/chat-runs" && options?.method === "POST") {
      const value = JSON.parse(String(options.body));
      if (!firstId) { firstId = value.clientTurnId; throw new Error("lost response"); }
      expect(value.clientTurnId).toBe(firstId); return Response.json({ run: { id: "run", conversationId: id, status: "running", updatedAt: "now" } });
    }
    return Response.json(url.endsWith("chat-runs") ? { runs: [] } : { messages: [] });
  });
  mount(); fireEvent.click(screen.getByRole("button", { name: "Chat with Aoi" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "A question" } }); fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("alert"); fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue(""));
});

it("submits relationship context through durable chat without a Today scope", async () => {
  render(<RelationshipChat owner="relationship-owner" relationship={{ id: "person-1", name: "Clara Prescott" }} onUpdated={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" }));
  fireEvent.click(screen.getByRole("button", { name: "Summarize our recent interactions" }));
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(submitted).toBeDefined());
  expect(submitted?.userMessage).toBe("[Relationship: Clara Prescott; ID: person-1]\n\nSummarize our recent interactions");
  expect(submitted).not.toHaveProperty("todayChat");
  expect(submitted).not.toHaveProperty("workspaceSnapshot");
});
