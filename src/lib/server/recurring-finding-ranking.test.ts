// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseRankedFindings, rankRecurringFindings } from "./recurring-finding-ranking";
import { searchAgentMemoryDetailed } from "./agent-memory";
import { searchKnowledgeFilePassages } from "./knowledge-file-context";
import { callDirectModel, resolveDirectConnection } from "./direct-provider";
import { invokeProductWebTool } from "./product-web-tools";

const db = vi.hoisted(() => ({ rpc: vi.fn(), select: vi.fn(), eq: vi.fn(), or: vi.fn(), order: vi.fn(), limit: vi.fn() }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => db }));
vi.mock("./agent-memory", () => ({ searchAgentMemoryDetailed: vi.fn() }));
vi.mock("./knowledge-file-context", () => ({ searchKnowledgeFilePassages: vi.fn() }));
vi.mock("./direct-provider", () => ({ callDirectModel: vi.fn(), resolveDirectConnection: vi.fn() }));
vi.mock("./product-web-tools", () => ({ invokeProductWebTool: vi.fn() }));
vi.mock("./llm-routing", () => ({
  runWithLlmRouting: async (options: { invoke: Function }) => options.invoke({
    connection: { runtime_ref: "owned", applied_version: 2 }, model: { model_key: "model" },
  }),
}));

beforeEach(() => {
  for (const method of [db.rpc, db.select, db.eq, db.or, db.order]) method.mockReturnValue(db);
  db.limit.mockResolvedValue({ data: [], error: null });
});
afterEach(() => vi.resetAllMocks());
const hit = { title: "Faculty opening", url: "https://university.example/job", snippet: "" };
const page = { hit, sourceRead: "page" as const, text: "Faculty position in comparative urbanism." };
const context = { kind: "file" as const, id: "cv", title: "CV.docx", text: "Comparative institutions" };
const notice = { page: 0, summary: "Faculty opening in comparative urbanism.", recommendation: "Review the position details.",
  quote: "Faculty position", context: [{ index: 0, quote: "Comparative institutions" }] };
const input = { userId: "owner", runId: "run", query: "Find openings that match my CV", signal: new AbortController().signal };

it("retrieves owned knowledge for a public search and uses it only in a tool-free ranking call", async () => {
  vi.mocked(invokeProductWebTool).mockResolvedValue({ text: page.text });
  vi.mocked(searchAgentMemoryDetailed).mockResolvedValue({ sources: [], semantic: "disabled" });
  vi.mocked(searchKnowledgeFilePassages).mockResolvedValue([context]);
  vi.mocked(resolveDirectConnection).mockResolvedValue({ baseUrl: "https://fixture.example", apiKey: "test" });
  vi.mocked(callDirectModel).mockResolvedValue({ stopReason: "stop", text: JSON.stringify({ findings: [notice], excluded: [] }), toolCalls: [] });
  const [ranked] = await rankRecurringFindings(input, [hit]);
  expect(ranked).toMatchObject({ summary: notice.summary, recommendation: notice.recommendation, contextSources: [
    { kind: "file", id: "cv", title: "CV.docx", quote: "Comparative institutions" },
  ] });
  expect(searchAgentMemoryDetailed).toHaveBeenCalledWith("owner", input.query, 20);
  expect(db.rpc).toHaveBeenCalledWith("om_agent_memory_index_sources", { p_user_id: "owner" });
  // PostgREST uses the projected record to apply filters and ordering on this table-valued RPC.
  expect(db.select).toHaveBeenCalledWith("source_id,title,body,source_kind,observed_at");
  expect(db.order).toHaveBeenCalledWith("observed_at", { ascending: false });
  expect(db.eq).toHaveBeenCalledWith("source_kind", "note");
  expect(searchKnowledgeFilePassages).toHaveBeenCalledWith("owner", expect.stringContaining("CV"));
  const publicRequest = vi.mocked(invokeProductWebTool).mock.calls[0][0];
  expect(publicRequest.args).toEqual({ url: hit.url, maxChars: 4500 });
  expect(JSON.stringify(publicRequest)).not.toContain(context.text);
  const privateCall = vi.mocked(callDirectModel).mock.calls[0][0];
  expect(privateCall.tools).toBeUndefined();
  expect(privateCall.messages[1].content).toContain(context.text);
});

it("accepts ranked order and verified exclusions and rejects fabricated evidence", () => {
  const pages = [page, page, page];
  const encode = (findings: unknown[], excluded: number[]) => JSON.stringify({ findings, excluded });
  expect(parseRankedFindings(encode([{ ...notice, page: 2 }, notice], [1]), pages, [context])).toHaveLength(2);
  expect(parseRankedFindings(encode([], [2, 0, 1]), pages, [context])).toEqual([]);
  for (const row of [{ ...notice, page: 3 }, { ...notice, quote: "imagined" }, { ...notice, context: [{ index: 0, quote: "invented" }] }]) {
    expect(parseRankedFindings(encode([row], [1, 2]), pages, [context])).toBeUndefined();
  }
  expect(parseRankedFindings(encode([notice], [0, 2]), pages, [context])).toBeUndefined();
});

it("skips empty searches and refuses to publish a failed read as an empty run", async () => {
  expect(await rankRecurringFindings(input, [])).toEqual([]);
  expect(searchKnowledgeFilePassages).not.toHaveBeenCalled();
  vi.mocked(searchAgentMemoryDetailed).mockResolvedValue({ sources: [], semantic: "disabled" });
  vi.mocked(searchKnowledgeFilePassages).mockResolvedValue([]);
  vi.mocked(invokeProductWebTool).mockRejectedValue(new Error("unavailable"));
  await expect(rankRecurringFindings(input, [hit])).rejects.toThrow("RECURRING_SOURCE_UNAVAILABLE");
  expect(callDirectModel).not.toHaveBeenCalled();
});
it("uses the owner's search instructions without adding a career profile", async () => {
  const query = "Track new park opening dates";
  vi.mocked(searchAgentMemoryDetailed).mockResolvedValue({ sources: [], semantic: "disabled" });
  vi.mocked(searchKnowledgeFilePassages).mockResolvedValue([]);
  vi.mocked(invokeProductWebTool).mockRejectedValue(new Error("unavailable"));
  await expect(rankRecurringFindings({ ...input, query }, [hit])).rejects.toThrow();
  expect(searchKnowledgeFilePassages).toHaveBeenCalledWith("owner", query);
  expect(db.rpc).not.toHaveBeenCalled();
});
