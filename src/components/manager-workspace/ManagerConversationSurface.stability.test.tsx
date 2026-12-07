import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { initialWorkspace } from "@/lib/sample-workspace";
import { ManagerWorkspaceContext, type ManagerWorkspaceValue } from "./ManagerWorkspaceProvider";
vi.mock("next/navigation", () => ({ usePathname: () => "/en/manager", useSearchParams: () => new URLSearchParams(window.location.search) }));
import { ManagerConversationSurface } from "./ManagerConversationSurface";
function response(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }
function deferred() { let resolve!: (value: Response) => void; const promise = new Promise<Response>(done => { resolve = done; }); return { promise, resolve }; }
const conversation = { id: "stable-chat", title: "New chat", titleSource: "pending", createdAt: "2026-11-08T00:00:00Z", updatedAt: "2026-11-08T00:00:00Z" };
function mount() {
  const manager = { userId: "owner", workspace: { ...initialWorkspace, chatMessages: [], canonicalMemoryEntries: [] }, assistantName: "Kei", checklistCollapsed: true, effectiveOnboardingTodos: [], handleChecklistCollapse: vi.fn(), handleChecklistItemClick: vi.fn(), handleChecklistReopen: vi.fn(), handleInlineMessageAction: vi.fn() } as unknown as ManagerWorkspaceValue;
  return renderWithIntl(<ManagerWorkspaceContext.Provider value={manager}><ManagerConversationSurface /></ManagerWorkspaceContext.Provider>);
}
describe("sent message stability", () => {
  beforeEach(() => { window.history.replaceState(null, "", "/manager"); sessionStorage.clear(); });
  it.each(["success", "admission failure", "history failure"])("retains the original bubble through %s", async outcome => {
    const fail = outcome === "admission failure";
    const create = deferred(); const admit = deferred(); const history = deferred();
    let clientTurnId = "";
    vi.stubGlobal("fetch", vi.fn(async (input, init) => {
      const url = String(input);
      if (url === "/api/manager/conversations" && init?.method === "POST") return create.promise;
      if (url === "/api/manager/conversations") return response({ conversations: [] });
      if (url === "/api/manager/routines?includeDeleted=1") return response({ routines: [] });
      if (url === "/api/manager/tasks") return response({ tasks: [], canStart: false });
      if (url === "/api/manager/chat-runs" && init?.method === "POST") { clientTurnId = JSON.parse(String(init.body)).clientTurnId; return admit.promise; }
      if (url === "/api/manager/chat-runs") return response({ runs: [] });
      if (url === "/api/manager/conversations/stable-chat") return history.promise;
      throw new Error(`Unexpected fetch: ${url}`);
    }));
    const view = mount();
    const shell = view.container.querySelector(".chat-surface");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Keep my sent message" } });
    fireEvent.submit(view.container.querySelector("form")!);
    const bubble = (await screen.findByText("Keep my sent message")).closest("article")!;
    await act(async () => { create.resolve(response({ conversation }, 201)); });
    await waitFor(() => expect(clientTurnId).not.toBe(""));
    expect(bubble).toBeInTheDocument();
    expect(view.container.querySelector(".chat-surface")).toBe(shell);
    await act(async () => { admit.resolve(fail ? response({ error: "Try again" }, 503) : response({ run: { id: "run", conversationId: "stable-chat", clientTurnId, status: "queued", updatedAt: "2026-11-08T00:00:00Z" } }, 202)); });
    expect(bubble).toBeInTheDocument();
    if (fail) {
      expect(screen.getByRole("textbox")).toHaveValue("Keep my sent message");
    } else {
      await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/manager/conversations/stable-chat", expect.anything()));
      const historyReads = vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/manager/conversations/stable-chat");
      expect(historyReads).toHaveLength(1);
      expect(bubble).toBeInTheDocument();
      await act(async () => { history.resolve(outcome === "history failure" ? response({ error: "History unavailable" }, 503) : response({ conversation, messages: [{ id: "server-user", chatRunId: "run", role: "user", body: "Keep my sent message" }] })); });
      expect(bubble).toBeInTheDocument();
      expect(view.container.querySelectorAll("article.message.user")).toHaveLength(1);
      expect(screen.getByRole("textbox")).toHaveValue("");
    }
  });
});


it("reconciles a fast acknowledgment before the run state rerenders", async () => {
  let clientTurnId = "";
  vi.stubGlobal("fetch", vi.fn(async (input, init) => {
    const url = String(input);
    if (url === "/api/manager/conversations" && init?.method === "POST") return response({ conversation }, 201);
    if (url === "/api/manager/conversations") return response({ conversations: [] });
    if (url === "/api/manager/routines?includeDeleted=1") return response({ routines: [] });
    if (url === "/api/manager/tasks") return response({ tasks: [], canStart: false });
    if (url === "/api/manager/chat-runs" && init?.method === "POST") {
      clientTurnId = JSON.parse(String(init.body)).clientTurnId;
      return response({ run: { id: "fast-run", conversationId: "stable-chat", clientTurnId, status: "succeeded", updatedAt: "2026-11-08T00:00:00Z" } });
    }
    if (url === "/api/manager/chat-runs") return response({ runs: [] });
    if (url === "/api/manager/conversations/stable-chat") return response({ conversation, messages: [{ id: "fast-user", chatRunId: "fast-run", role: "user", body: "Fast question" }, { id: "fast-answer", role: "assistant", body: "Fast answer" }] });
    throw new Error(`Unexpected fetch: ${url}`);
  }));
  const view = mount();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Fast question" } });
  fireEvent.submit(view.container.querySelector("form")!);
  await screen.findByText("Fast answer");
  expect(screen.getAllByText("Fast question")).toHaveLength(1);
});
