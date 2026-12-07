import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { AiProviderSettings } from "./AiProviderSettings";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const providers = [
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", local: false, modelCount: 2 },
  { id: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com/v1", local: false, modelCount: 1 },
  { id: "opencode-go", name: "OpenCode Go", baseUrl: "https://opencode.ai/inference/go/openai/v1", local: false, modelCount: 2, doc: "https://opencode.ai/docs/go" },
  { id: "ollama", name: "Ollama", baseUrl: "http://localhost:11434/v1", local: true, modelCount: 0 },
  ...["a", "b", "c", "d", "e", "f"].map((id) => ({ id, name: `Provider ${id.toUpperCase()}`, baseUrl: `https://${id}.example/v1`, local: false, modelCount: 0 })),
];
const MODELS: Record<string, unknown[]> = {
  openai: [{ id: "gpt-6-luna", name: "GPT-6 Luna", toolCall: true }],
  anthropic: [{ id: "claude-x", name: "Claude X", toolCall: true }],
  "opencode-go": [{ id: "glm-5.4", name: "GLM-5.4", toolCall: true }, { id: "plain-model", name: "Plain", toolCall: false }],
};
const saved = (extra: object = {}) => ({ configured: true, provider: "openai", providerName: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-6-luna", toolCall: true, keyHint: "sk-…abcd", health: "working", checkedAt: null, errorCode: null, ...extra });

/** A fake server: the status, the catalog, and whatever PUT and DELETE return. */
function server(status: unknown, handlers: { put?: () => Response; del?: () => Response } = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/workspace/ai-provider/catalog?provider=")) {
      const id = decodeURIComponent(url.split("=")[1]);
      return json(200, { id, models: MODELS[id] ?? [] });
    }
    if (url === "/api/workspace/ai-provider/catalog") return json(200, { providers });
    if (init?.method === "PUT") return handlers.put?.() ?? json(500, {});
    if (init?.method === "DELETE") return handlers.del?.() ?? json(500, {});
    return json(200, status);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

it("renders nothing outside the desktop app", async () => {
  const fetchMock = vi.fn(async () => json(404, { error: "not_desktop" }));
  vi.stubGlobal("fetch", fetchMock);
  const { container } = renderWithIntl(<AiProviderSettings />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
});

it("tests and saves a provider from the catalog", async () => {
  const fetchMock = server({ configured: false }, { put: () => json(200, saved({ provider: "anthropic", providerName: "Anthropic", baseUrl: "https://api.anthropic.com/v1", model: "claude-x", keyHint: "sk-a…1234" })) });
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/No AI provider yet/);
  fireEvent.change(screen.getByLabelText(/^Provider/), { target: { value: "anthropic" } });
  expect(screen.getByText(/Address: https:\/\/api.anthropic.com\/v1/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-ant-1234" } });
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "claude-x" } });
  fireEvent.click(screen.getByRole("button", { name: "Test and save" }));
  await screen.findByText(/Every AI feature now uses this model/);
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(String(put[1]!.body))).toEqual({ provider: "anthropic", model: "claude-x", apiKey: "sk-ant-1234" });
  expect(screen.getByText(/Using Anthropic, model claude-x/)).toBeInTheDocument();
  expect(screen.getByLabelText("API key")).toHaveValue("");
});

it("finds OpenCode Go by search, suggests its models and warns about a model without tool calls", async () => {
  server({ configured: false });
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/No AI provider yet/);
  fireEvent.change(screen.getByLabelText("Find a provider"), { target: { value: "go" } });
  const select = screen.getByLabelText(/^Provider/) as HTMLSelectElement;
  expect([...select.options].map((option) => option.textContent)).toContain("OpenCode Go");
  expect([...select.options].map((option) => option.textContent)).not.toContain("Anthropic");
  fireEvent.change(select, { target: { value: "opencode-go" } });
  expect(screen.getByRole("link", { name: "Models and prices" })).toHaveAttribute("href", "https://opencode.ai/docs/go");
  await waitFor(() => expect(document.querySelectorAll("#ai-provider-models option")).toHaveLength(2));
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "plain-model" } });
  expect(screen.getByRole("note")).toHaveTextContent(/can't call tools/);
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "glm-5.4" } });
  expect(screen.queryByRole("note")).toBeNull();
});

it("explains a rejected key and keeps the form", async () => {
  server({ configured: false }, { put: () => json(422, { error: "authentication_failed" }) });
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/No AI provider yet/);
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "bad" } });
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "gpt-6-luna" } });
  fireEvent.click(screen.getByRole("button", { name: "Test and save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/rejected this key/);
  expect(screen.getByLabelText(/^Model/)).toHaveValue("gpt-6-luna");
});

it("keeps the saved key, needs no key for a server on this computer, and asks for an address for another", async () => {
  server(saved());
  renderWithIntl(<AiProviderSettings />);
  const key = await screen.findByLabelText("API key");
  expect(key).not.toBeRequired();
  expect(key).toHaveAttribute("placeholder", "Leave blank to keep the saved key");
  expect(screen.queryByLabelText(/^Address/)).toBeNull();
  fireEvent.change(screen.getByLabelText(/^Provider/), { target: { value: "ollama" } });
  expect(screen.getByLabelText("API key")).not.toBeRequired();
  fireEvent.change(screen.getByLabelText(/^Provider/), { target: { value: "anthropic" } });
  expect(screen.getByLabelText("API key")).toBeRequired();
  fireEvent.change(screen.getByLabelText(/^Provider/), { target: { value: "compatible" } });
  expect(screen.getByLabelText(/^Address/)).toBeRequired();
  expect(screen.getByLabelText("API key")).toBeRequired();
  fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: "http://localhost:8080/v1" } });
  expect(screen.getByLabelText("API key")).not.toBeRequired();
});

it("warns when the saved model can't call tools", async () => {
  server(saved({ model: "plain", toolCall: false }));
  renderWithIntl(<AiProviderSettings />);
  expect(await screen.findByRole("note")).toHaveTextContent(/can't call tools/);
});

it("removes the provider after confirmation", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const fetchMock = server(saved({ health: "authentication_failed" }), { del: () => json(200, { configured: false }) });
  renderWithIntl(<AiProviderSettings />);
  expect(await screen.findByRole("alert")).toHaveTextContent(/rejected this key/);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await screen.findByText(/No AI provider yet/);
  expect(fetchMock).toHaveBeenCalledWith("/api/workspace/ai-provider", { method: "DELETE" });
});
