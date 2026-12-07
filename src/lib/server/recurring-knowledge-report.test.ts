// @vitest-environment node
import { expect, it, vi } from "vitest";
import { recurringKnowledgeReport, parseKnowledgeFindings } from "./recurring-knowledge-report";

const mocks = vi.hoisted(() => ({ memory: vi.fn(), files: vi.fn(), model: vi.fn(), route: vi.fn(), encrypt: vi.fn(), decrypt: vi.fn() }));
vi.mock("./agent-memory", () => ({ searchAgentMemoryDetailed: mocks.memory }));
vi.mock("./knowledge-file-context", () => ({ searchKnowledgeFilePassages: mocks.files }));
vi.mock("./direct-provider", () => ({ callDirectModel: mocks.model, resolveDirectConnection: vi.fn() }));
vi.mock("./llm-routing", () => ({ runWithLlmRouting: mocks.route }));
vi.mock("./user-data-keys", () => ({ encryptForUser: mocks.encrypt, decryptForUser: mocks.decrypt }));

it("requires real source indices and exact evidence from the selected source", () => {
  const passages = [{ kind: "note" as const, id: "note", title: "Research notes", text: "The paper is due Friday." }];
  expect(parseKnowledgeFindings('{"findings":[{"source":1,"quote":"Friday","summary":"Deadline."}]}', passages)).toBeUndefined();
  expect(parseKnowledgeFindings('{"findings":[{"source":0,"quote":"Monday","summary":"Deadline."}]}', passages)).toBeUndefined();
  expect(parseKnowledgeFindings('{"findings":[{"source":0,"quote":"Friday","summary":"Deadline."}]}', passages))
    .toEqual([{ url: "/knowledge?view=notes&note=note", title: "Research notes", snippet: "Friday", summary: "Deadline." }]);
});

it("uses owned Knowledge and encrypts private findings before inference caching", async () => {
  const db = {} as never;
  const query = "Summarize fieldwork notes";
  mocks.memory.mockResolvedValue({ sources: [
    { source_kind: "conversation", source_id: "chat", title: "Unselected chat", excerpt: "Private chat history." },
    { source_kind: "memory", source_id: "saved", title: "Saved memory", excerpt: "Transit fieldwork", temporal_status: "historical" },
  ] });
  mocks.files.mockResolvedValue([{ id: "file", title: "File", text: "Interview notes" }]);
  mocks.route.mockImplementation(async ({ invoke }) => invoke({ model: { model_key: "example" }, connection: {} }));
  mocks.model.mockResolvedValue({ toolCalls: [], stopReason: "stop",
    text: '{"findings":[{"source":0,"quote":"Transit fieldwork","summary":"Past fieldwork."}]}' });
  const expected = [{ url: "/knowledge?view=memory&memoryEntry=saved", title: "Saved memory", snippet: "Transit fieldwork", summary: "Past fieldwork." }];
  mocks.encrypt.mockResolvedValue("om_enc:v1:knowledge");
  mocks.decrypt.mockResolvedValue(JSON.stringify(expected));
  const signal = new AbortController().signal;
  await expect(recurringKnowledgeReport({ userId: "owner", runId: "run", query, signal }, db)).resolves.toEqual(expected);
  expect(mocks.memory).toHaveBeenCalledWith("owner", query, 20, db);
  expect(mocks.files).toHaveBeenCalledWith("owner", query, db);
  const request = mocks.model.mock.calls[0][0];
  expect(request.messages[1].content).toContain('"historical":true');
  expect(request.messages[1].content).not.toContain("Private chat history");
  expect(mocks.encrypt).toHaveBeenCalledWith("owner", JSON.stringify(expected), db);
  expect(mocks.decrypt).toHaveBeenCalledWith("owner", "om_enc:v1:knowledge", db);
});
