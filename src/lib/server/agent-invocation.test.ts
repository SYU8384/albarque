// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import type { AgentRuntime } from "../agent-runtime";
import { initialWorkspace } from "../sample-workspace";
const m = vi.hoisted(() => ({ run: vi.fn(), workspace: vi.fn(), locale: vi.fn(), owner: vi.fn() }));
vi.mock("./ai-capabilities", () => ({ requireAiAccess: async () => {} }));
vi.mock("./workspace-store", () => ({ getWorkspaceForUser: m.workspace }));
vi.mock("./email-account-policy", () => ({ assertEmailAutomationCurrent: async () => {} }));
vi.mock("./email-draft-quality", () => ({ guardGeneratedEmailDrafts: async (result: unknown) => result }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: () => ({ select: () => ({ eq: (...args: unknown[]) => { m.owner(...args); return { maybeSingle: m.locale }; } }) }) }) }));
import { resolveAgentInvocation } from "./agent-invocation";
const runtime = { id: "native", run: m.run } as AgentRuntime;
beforeEach(() => {
  vi.clearAllMocks();
  m.run.mockResolvedValue({ reply: "Saved text", citations: [], proposedMutations: [] });
  m.locale.mockResolvedValue({ data: { locale: "ja" }, error: null });
  m.workspace.mockResolvedValue({ ...initialWorkspace, localePreference: "ja" });
});
it.each(["en", "zh-CN", "ja"] as const)("passes saved %s to future graph summary generation", async locale => {
  const workspace = { ...initialWorkspace, localePreference: locale };
  const before = JSON.stringify(workspace);
  const invocation = await resolveAgentInvocation("owner", { runtime, workspace });
  await invocation.run({ mode: "triage_email_event", userMessage: "Classify Japanese email" });
  expect(m.run.mock.calls[0][0].locale).toBe(locale);
  expect(JSON.stringify(workspace)).toBe(before);
});
it("keeps explicit per-workflow output language", async () => {
  const invocation = await resolveAgentInvocation("owner", { runtime });
  await invocation.run({ mode: "chat", locale: "zh-CN", userMessage: "Summarize" });
  expect(m.run.mock.calls[0][0].locale).toBe("zh-CN");
});
it("resolves language again for new invocations without rewriting prior results", async () => {
  const first = await resolveAgentInvocation("owner", { runtime });
  const saved = await first.run({ mode: "chat", userMessage: "Hello" });
  m.workspace.mockResolvedValue({ ...initialWorkspace, localePreference: "en" });
  const next = await resolveAgentInvocation("owner", { runtime });
  await next.run({ mode: "chat", userMessage: "こんにちは" });
  expect(m.run.mock.calls.map(([payload]) => payload.locale)).toEqual(["ja", "en"]);
  expect(saved.reply).toBe("Saved text");
});

it("uses the owner's last effective browser language for Auto background work", async () => {
  const invocation = await resolveAgentInvocation("owner", { runtime, workspace: { ...initialWorkspace, localePreference: "auto" } });
  await invocation.run({ mode: "manage_memory", userMessage: "Organize" }, { backgroundPrompt: "Organize saved facts." });
  expect(m.owner).toHaveBeenCalledWith("user_id", "owner");
  expect(m.run.mock.calls[0][0].locale).toBe("ja");
  expect(m.run.mock.calls[0][1].backgroundPrompt).toContain("in Japanese, the selected Albarque language");
  expect(m.run.mock.calls[0][1].backgroundPrompt).toContain("Organize saved facts.");
});
it("fails before inference if the Auto language cannot be read", async () => {
  m.locale.mockResolvedValue({ data: null, error: { message: "Unavailable" } });
  const invocation = await resolveAgentInvocation("owner", { runtime, workspace: { ...initialWorkspace, localePreference: "auto" } });
  await expect(invocation.run({ mode: "manage_memory", userMessage: "Organize" })).rejects.toThrow("output language");
  expect(m.run).not.toHaveBeenCalled();
});

it("adds current personal context to contextual manager chats, without changing unrelated background prompts",async()=>{
 const answers={agentName:"Sora",agentNameCustom:"",voicePreset:"calm_operator" as const,voiceInstructions:"",tone:"",workflowStyle:"",folderPreference:"",personalProfile:{preferredName:"Alex",about:"Teacher and photographer",birthdayMonth:9,birthdayDay:10,mbti:"INFJ",friendlyTeasing:false}};
 const invocation=await resolveAgentInvocation("owner",{runtime,workspace:{...initialWorkspace,localePreference:"en",bootstrapAnswers:answers}});
 await invocation.run({mode:"chat",userMessage:"Help me with this project"},{backgroundPrompt:"Project facts",personRecall:true});
 expect(m.run.mock.calls[0][1].backgroundPrompt).toContain("Teacher and photographer");expect(m.run.mock.calls[0][1].backgroundPrompt).toContain("Do not make MBTI or zodiac jokes");
 await invocation.run({mode:"chat",userMessage:"Classify"},{backgroundPrompt:"Unrelated background extraction"});
 expect(m.run.mock.calls[1][1].backgroundPrompt).not.toContain("Teacher and photographer");
});
