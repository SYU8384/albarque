import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectChat } from "./ProjectChat";
import type { ProjectChatState } from "@/lib/project-chat";
vi.mock("next-intl", () => ({ useLocale: () => "en" }));
const project = { id: "10000000-0000-4000-8000-000000000001", title: "Independent project", summary: "", milestones: [{ id: "milestone", title: "Confirm venue", status: "open" }] };
const empty: ProjectChatState = { messages: [], run: null, updates: [], context: null };
let server: ProjectChatState;
beforeEach(() => { server = structuredClone(empty); sessionStorage.clear(); vi.stubGlobal("fetch", vi.fn(async (_path, options) => {
  if (options?.method === "POST") { server = { ...server, messages: [{ id: "message", role: "user", body: JSON.parse(options.body).message }], run: { id: "run", conversationId: "conversation", clientTurnId: "client", status: "running", updatedAt: "now", retryable: false } }; return Response.json({ run: server.run }, { status: 202 }); }
  return Response.json(server);
})); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const mount = (overrides = {}) => { const onState = vi.fn(), onUpdated = vi.fn(); render(<ProjectChat project={{ ...project, ...overrides } as never} onState={onState} onUpdated={onUpdated} />); return { onState, onUpdated }; };
it("ignores a pre-submission poll that arrives after the accepted run", async () => {
  let stale!: (response: Response) => void, gets = 0;
  const run = { id: "run", conversationId: "conversation", clientTurnId: "client", status: "running", updatedAt: "2026-11-10T01:00:00Z", retryable: false };
  vi.stubGlobal("fetch", vi.fn(async (_path, options) => {
    if (options?.method === "POST") return Response.json({ run });
    if (++gets === 1) return new Promise<Response>(resolve => { stale = resolve; });
    return Response.json({ ...empty, run });
  }));
  const { onState } = mount();
  fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Start work" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(onState).toHaveBeenCalledWith(expect.objectContaining({ run })));
  await act(async () => stale(Response.json(empty)));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Next question" } });
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ run }));
});
it("opens a floating nonmodal window with empty input and project-derived suggestions", async () => {
  mount(); await act(async () => {}); fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" }));
  expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "false");
  expect(screen.getByRole("textbox")).toHaveValue(""); expect(screen.getByText("Independent project")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Update progress on “Confirm venue”/ }));
  expect(screen.getByRole("textbox")).toHaveValue(""); expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "What changed with “Confirm venue”?");
});
it("has generic fallbacks without invented project facts", async () => {
  mount({ milestones: [] }); await act(async () => {}); fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" }));
  expect(screen.getByRole("button", { name: "Add project context" })).toBeVisible();
});
it("dismisses on Escape and outside click while retaining the unsent draft", async () => {
  mount(); await act(async () => {}); fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "An unsent note" } });
  fireEvent.keyDown(document, { key: "Escape" }); expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" })); expect(screen.getByRole("textbox")).toHaveValue("An unsent note");
  fireEvent.pointerDown(document.body); expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(sessionStorage.getItem(`albarque.project-draft.${project.id}`)).toBe("An unsent note");
});
it("keeps polling when closed and refreshes the project after durable completion", async () => {
  vi.useFakeTimers(); const { onUpdated } = mount(); await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "We agreed the next steps." } });
  await act(async () => fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", ctrlKey: true }));
  fireEvent.pointerDown(document.body); expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  server = { ...server, run: { ...server.run!, status: "succeeded" }, updates: [{ id: "update", runId: "run", message: "We agreed the next steps.", createdAt: "now", undoneAt: null, event: { title: "Meeting", summary: "Next steps agreed", occurredAt: "now" }, handoff: null, milestoneChanges: 1 }] };
  await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
  expect(onUpdated).toHaveBeenCalledTimes(1); expect(screen.getByLabelText("New response")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Chat/ })); expect(screen.getByText("Timeline updated · 1 objective change")).toBeVisible();
});
it("reuses request identity after uncertain admission and preserves user text", async () => {
  let attempts = 0; const bodies: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_path, options) => { if (options?.method === "POST") { bodies.push(JSON.parse(options.body)); attempts++; throw new Error("response lost"); } return Response.json(empty); }));
  mount(); await act(async () => {}); fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" })); fireEvent.change(screen.getByRole("textbox"), { target: { value: "A saved context update" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" })); await waitFor(() => expect(screen.getByRole("alert")).toBeVisible());
  expect(screen.getByRole("textbox")).toHaveValue("A saved context update");
  fireEvent.click(screen.getByRole("button", { name: "Send" })); await waitFor(() => expect(attempts).toBe(2)); expect(bodies[0]).toEqual(bodies[1]);
});

it("offers objective intake in the same chat without overwriting or sending a saved draft", async () => {
  server.messages = [{ id: "earlier", role: "assistant", body: "Earlier project discussion" }];
  sessionStorage.setItem(`albarque.project-draft.${project.id}`, "An unsent project note");
  mount(); await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Chat with Mina" }));
  fireEvent.click(screen.getByRole("button", { name: "Add an objective" }));
  expect(screen.getByRole("textbox")).toHaveValue("An unsent project note");
  expect(screen.getByRole("textbox")).toHaveAttribute("placeholder", "Add an objective: what do you want to achieve, and by when?");
  expect(screen.getByRole("textbox")).toHaveFocus();
  expect(vi.mocked(fetch).mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(0);
});
