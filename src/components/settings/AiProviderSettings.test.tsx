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
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com", local: false, modelCount: 4 },
  ...["a", "b", "c", "d", "e", "f"].map((id) => ({ id, name: `Provider ${id.toUpperCase()}`, baseUrl: `https://${id}.example/v1`, local: false, modelCount: 0 })),
];
const RECOMMENDED: Record<string, string> = { deepseek: "deepseek-flash" };
const TRAINING: Record<string, unknown> = {
  a: { policy: "paid", url: "https://a.example/terms" },
  b: { policy: "none", url: "https://b.example/your-data" },
  deepseek: { policy: "ask", url: "https://deepseek.example/terms" },
};
const MODELS: Record<string, unknown[]> = {
  deepseek: [
    { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", toolCall: true, cost: { input: 0.66, output: 1.98 } },
    { id: "deepseek-unpriced", name: "DeepSeek Unpriced", toolCall: true },
    { id: "deepseek-cheap", name: "DeepSeek Cheap", toolCall: true, cost: { input: 0.1, output: 0.2 } },
    { id: "deepseek-flash", name: "DeepSeek V4.1 Flash", toolCall: true, cost: { input: 0.15, output: 0.6 } },
  ],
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
      return json(200, { id, models: MODELS[id] ?? [], ...(RECOMMENDED[id] ? { recommended: RECOMMENDED[id] } : {}), ...(TRAINING[id] ? { training: TRAINING[id] } : {}) });
    }
    if (url === "/api/workspace/ai-provider/catalog") return json(200, { providers });
    if (init?.method === "PUT") return handlers.put?.() ?? json(500, {});
    if (init?.method === "DELETE") return handlers.del?.() ?? json(500, {});
    return json(200, status);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Picks a provider the way a person does: focus the field, type, click the option. */
function chooseProvider(text: string, option: string | RegExp = text) {
  const field = screen.getByRole("combobox", { name: "Provider" });
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(screen.getByRole("option", { name: option }));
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
  chooseProvider("Anthropic");
  expect(screen.getByText(/Address: https:\/\/api.anthropic.com\/v1/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-ant-1234" } });
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "claude-x" } });
  fireEvent.click(await screen.findByRole("checkbox", { name: /exclude my mail/ }));
  fireEvent.click(screen.getByRole("button", { name: "Test and save" }));
  await screen.findByText(/Every AI feature now uses this model/);
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(String(put[1]!.body))).toEqual({ provider: "anthropic", model: "claude-x", apiKey: "sk-ant-1234", noTrainingConfirmed: true, taskModels: {} });
  expect(screen.getByText(/Using Anthropic, model claude-x/)).toBeInTheDocument();
  expect(screen.getByLabelText("API key")).toHaveValue("");
});

it("shows a note instead of the training confirmation for a provider whose terms rule training out", async () => {
  const fetchMock = server({ configured: false }, { put: () => json(200, saved({ provider: "b", providerName: "Provider B", baseUrl: "https://b.example/v1", model: "b-model", noTrainingConfirmed: true })) });
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/No AI provider yet/);
  chooseProvider("Provider B");
  expect(await screen.findByRole("note")).toHaveTextContent("Provider B’s API terms say it doesn’t train its models on what you send unless you opt in.");
  expect(screen.getByRole("link", { name: "Data terms" })).toHaveAttribute("href", "https://b.example/your-data");
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "b-key" } });
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "b-model" } });
  fireEvent.click(screen.getByRole("button", { name: "Test and save" }));
  await screen.findByText(/Every AI feature now uses this model/);
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(String(put[1]!.body))).toEqual({ provider: "b", model: "b-model", apiKey: "b-key", taskModels: {} });
});

it("asks for a paid key where only the paid tier rules training out, and for a check everywhere else", async () => {
  server({ configured: false });
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/No AI provider yet/);
  chooseProvider("Provider A");
  const paid = await screen.findByRole("checkbox", { name: /My Provider A API key is on a paid plan/ });
  expect(paid).toBeRequired();
  expect(screen.getByRole("link", { name: "Data terms" })).toHaveAttribute("href", "https://a.example/terms");
  fireEvent.click(paid);
  // Another model of the same provider keeps the tick; another provider starts unticked.
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "a-other" } });
  expect(paid).toBeChecked();
  chooseProvider("DeepSeek");
  const ask = await screen.findByRole("checkbox", { name: /exclude my mail/ });
  expect(ask).not.toBeChecked();
  expect(screen.getByRole("link", { name: "Data terms" })).toHaveAttribute("href", "https://deepseek.example/terms");
  chooseProvider("Other", /Other address/);
  expect(screen.getByRole("checkbox", { name: /exclude my mail/ })).toBeRequired();
  expect(screen.queryByRole("link", { name: "Data terms" })).toBeNull();
});

it("finds OpenCode Go by search, suggests its models and warns about a model without tool calls", async () => {
  server({ configured: false });
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/No AI provider yet/);
  const field = screen.getByRole("combobox", { name: "Provider" });
  expect(field).toHaveValue("OpenAI");
  fireEvent.focus(field);
  expect(screen.getAllByRole("option")).toHaveLength(providers.length + 1);
  fireEvent.change(field, { target: { value: "go" } });
  const names = screen.getAllByRole("option").map((option) => option.textContent);
  expect(names).toEqual(["OpenCode Go", "Other address (OpenAI-compatible)"]);
  fireEvent.click(screen.getByRole("option", { name: "OpenCode Go" }));
  expect(field).toHaveValue("OpenCode Go");
  expect(screen.getByRole("listbox", { hidden: true })).not.toBeVisible();
  expect(screen.getByRole("link", { name: "Models and prices" })).toHaveAttribute("href", "https://opencode.ai/docs/go");
  await waitFor(() => expect(document.querySelectorAll("#ai-provider-models option")).toHaveLength(2));
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "plain-model" } });
  expect(screen.getByRole("note")).toHaveTextContent(/can't call tools/);
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "glm-5.4" } });
  expect(screen.queryByRole("note")).toBeNull();
});

it("lists names starting with the typed text first, picks with the keyboard and says when nothing matches", async () => {
  server({ configured: false });
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/No AI provider yet/);
  const field = screen.getByRole("combobox", { name: "Provider" });
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: "open" } });
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["OpenAI", "OpenCode Go", "Other address (OpenAI-compatible)"]);
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(field).toHaveValue("OpenCode Go");
  expect(field).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("link", { name: "Models and prices" })).toBeInTheDocument();
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.change(field, { target: { value: "zzz" } });
  expect(screen.getByText("No provider matches “zzz”.")).toBeInTheDocument();
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Other address (OpenAI-compatible)"]);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(field).toHaveValue("OpenCode Go");
  fireEvent.blur(field);
  expect(field).toHaveAttribute("aria-expanded", "false");
});

it("fills in the recommended model and lists prices, recommended then cheapest first", async () => {
  server({ configured: false });
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/No AI provider yet/);
  chooseProvider("DeepSeek");
  await waitFor(() => expect(screen.getByLabelText(/^Model/)).toHaveValue("deepseek-flash"));
  const options = [...document.querySelectorAll("#ai-provider-models option")];
  expect(options.map((option) => option.getAttribute("value"))).toEqual(["deepseek-flash", "deepseek-cheap", "deepseek-v4-pro", "deepseek-unpriced"]);
  expect(options[0].textContent).toBe("DeepSeek V4.1 Flash · $0.15 in · $0.60 out per 1M tokens · recommended");
  expect(options[3].textContent).toBe("DeepSeek Unpriced");
  expect(screen.getByText("DeepSeek V4.1 Flash", { selector: "strong" })).toBeInTheDocument();
  expect(screen.getByText("In use")).toBeInTheDocument();
  expect(screen.getAllByText("$0.15 in · $0.60 out per 1M tokens")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Use this model" })).toBeNull();
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "deepseek-v4-pro" } });
  expect(screen.getByText("$0.66 in · $1.98 out per 1M tokens")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Use this model" }));
  expect(screen.getByLabelText(/^Model/)).toHaveValue("deepseek-flash");
});

it("keeps a saved model rather than the recommended one", async () => {
  server(saved({ provider: "deepseek", providerName: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-v4-pro" }));
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/Using DeepSeek, model deepseek-v4-pro/);
  await screen.findByRole("button", { name: "Use this model" });
  expect(screen.getByLabelText(/^Model/)).toHaveValue("deepseek-v4-pro");
});

it("saves a model for some tasks under Advanced and names a task whose model failed", async () => {
  let reply = json(400, { error: "unreachable", task: "manager" });
  const fetchMock = server(saved(), { put: () => reply });
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/Using OpenAI, model gpt-6-luna/);
  fireEvent.click(screen.getByText("Model for each task"));
  expect(screen.getByText("All tasks use the model above")).toBeInTheDocument();
  expect(screen.getByLabelText("Sorting mail and categories")).toHaveAttribute("placeholder", "Same as above · gpt-6-luna");
  fireEvent.change(screen.getByLabelText("Chat with the manager"), { target: { value: "gpt-6.2-sol" } });
  expect(screen.getByText("1 task uses its own model")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: /exclude my mail/ }));
  fireEvent.click(screen.getByRole("button", { name: "Test and save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Chat with the manager: Could not reach the provider/);
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(String(put[1]!.body)).taskModels).toEqual({ manager: "gpt-6.2-sol" });
  reply = json(200, saved({ taskModels: { manager: "gpt-6.2-sol" } }));
  fireEvent.click(screen.getByRole("button", { name: "Test and save" }));
  await screen.findByText(/Some tasks use their own model: Chat with the manager gpt-6.2-sol/);
});

it("opens Advanced when tasks already have their own model", async () => {
  server(saved({ taskModels: { inbox: "gpt-cheap" } }));
  renderWithIntl(<AiProviderSettings />);
  await waitFor(() => expect(screen.getByLabelText("Sorting mail and categories")).toHaveValue("gpt-cheap"));
  expect(screen.getByText("Model for each task").closest("details")).toHaveAttribute("open");
});

it("explains a rejected key and keeps the form", async () => {
  server({ configured: false }, { put: () => json(422, { error: "authentication_failed" }) });
  renderWithIntl(<AiProviderSettings />);
  await screen.findByText(/No AI provider yet/);
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "bad" } });
  fireEvent.change(screen.getByLabelText(/^Model/), { target: { value: "gpt-6-luna" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /exclude my mail/ }));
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
  chooseProvider("oll", "Ollama (this computer)");
  expect(screen.getByLabelText("API key")).not.toBeRequired();
  chooseProvider("Anthropic");
  expect(screen.getByLabelText("API key")).toBeRequired();
  chooseProvider("", "Other address (OpenAI-compatible)");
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
