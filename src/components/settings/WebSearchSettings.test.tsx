import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";
import { AI_PROVIDER_CHANGED } from "./AiProviderSettings";
import { WebSearchSettings } from "./WebSearchSettings";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function server(statuses: unknown[], handlers: { put?: () => Response; del?: () => Response } = {}) {
  let next = 0;
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "PUT") return handlers.put?.() ?? json(500, {});
    if (init?.method === "DELETE") return handlers.del?.() ?? json(500, {});
    return json(200, statuses[Math.min(next++, statuses.length - 1)]);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

it("renders nothing outside the desktop app", async () => {
  const fetchMock = vi.fn(async () => json(404, { error: "not_desktop" }));
  vi.stubGlobal("fetch", fetchMock);
  const { container } = renderWithIntl(<WebSearchSettings />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
});

it("says plainly when search is unavailable, and refreshes when the AI provider changes", async () => {
  server([{ mode: "none", keyProvider: null, keyHint: null }, { mode: "anthropic", keyProvider: null, keyHint: null }]);
  renderWithIntl(<WebSearchSettings />);
  expect(await screen.findByRole("alert")).toHaveTextContent(/no web search of its own/);
  act(() => { window.dispatchEvent(new Event(AI_PROVIDER_CHANGED)); });
  expect(await screen.findByText(/Anthropic's web search/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Remove key" })).not.toBeInTheDocument();
});

it("tests and saves a key, then can remove it", async () => {
  const fetchMock = server([{ mode: "openai", keyProvider: null, keyHint: null }], {
    put: () => json(200, { mode: "key", keyProvider: "tavily", keyHint: "tvly…1234" }),
    del: () => json(200, { mode: "openai", keyProvider: null, keyHint: null }),
  });
  renderWithIntl(<WebSearchSettings />);
  await screen.findByText(/OpenAI's web search/);
  fireEvent.change(screen.getByLabelText("Search service"), { target: { value: "tavily" } });
  fireEvent.change(screen.getByLabelText(/^API key/), { target: { value: "tvly-1234" } });
  fireEvent.click(screen.getByRole("button", { name: "Test and save key" }));
  expect(await screen.findByText("Search uses Tavily with key tvly…1234.")).toBeInTheDocument();
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(String(put[1]!.body))).toEqual({ provider: "tavily", apiKey: "tvly-1234" });
  expect(screen.getByLabelText(/^API key/)).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Remove key" }));
  expect(await screen.findByText(/OpenAI's web search/)).toBeInTheDocument();
});

it("shows why a key was refused, and keeps what was typed", async () => {
  server([{ mode: "none", keyProvider: null, keyHint: null }], { put: () => json(422, { error: "authentication_failed" }) });
  renderWithIntl(<WebSearchSettings />);
  await screen.findByText(/no web search of its own/);
  fireEvent.change(screen.getByLabelText(/^API key/), { target: { value: "bad-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Test and save key" }));
  expect(await screen.findByText("The search service rejected this key.")).toBeInTheDocument();
  expect(screen.getByLabelText(/^API key/)).toHaveValue("bad-key");
});
