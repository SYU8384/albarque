import { expect, it } from "vitest";
import { buildAgentInput, buildNativeAgentMessages } from "./agent-runtime-prompt";
import { initialWorkspace } from "./sample-workspace";

it.each(["native", "openclaw"] as const)("keeps general Q&A concise with current-source limits on %s", backend => {
  const prompt = buildAgentInput({ mode: "chat", locale: "en", workspaceSnapshot: initialWorkspace, userMessage: "what is logistic regression" }, backend);
  expect(prompt).toContain("even when unrelated to workspace functions");
  expect(prompt).toContain("without forcing a task or redirecting the user");
  expect(prompt).toContain("retrieve and verify current sources before stating a current result");
  expect(prompt).toContain("distinguish confirmed results from projections or incomplete counts");
  expect(prompt).toContain("clearly say you cannot verify the current answer; do not guess");
  expect(prompt).toContain("Stable explanations such as logistic regression can be answered directly without browsing");
});

it("does not add conversational Q&A guidance to email triage", () => {
  expect(buildAgentInput({ mode: "triage_email_event", userMessage: "Classify this email", workspaceSnapshot: initialWorkspace }, "native")).not.toContain("General Q&A:");
});

it("separates lasting relationship background from dated source history", () => {
  const prompt = buildAgentInput({ mode: "chat", userMessage: "Tell me about Clara", workspaceSnapshot: initialWorkspace }, "native");
  expect(prompt).toContain("never in relationshipSummary");
  expect(prompt).toContain("Leave it empty when lasting context is not evidenced");
  expect(prompt).toContain("Preserve existing notes and source evidence");
});

it("splits system and user messages for native triage and omits drafting-only boilerplate", () => {
  const messages = buildNativeAgentMessages({ mode: "triage_email_event", userMessage: "Classify this email", workspaceSnapshot: initialWorkspace });
  expect(messages).toHaveLength(2);
  expect(messages[0].role).toBe("system");
  expect(messages[1].role).toBe("user");
  expect(messages[0].content).not.toContain("For Japanese student-to-professor drafts");
  expect(messages[0].content).not.toContain("When drafting email text inside a chat reply");
  expect(messages[0].content).not.toContain("When using web_search or web_fetch");

  const draftMessages = buildNativeAgentMessages({ mode: "process_email_event", userMessage: "Draft reply", workspaceSnapshot: initialWorkspace });
  expect(draftMessages).toHaveLength(2);
  expect(draftMessages[0].content).toContain("For Japanese student-to-professor drafts");

  const chatMessages = buildNativeAgentMessages({ mode: "chat", userMessage: "Hello", workspaceSnapshot: initialWorkspace });
  expect(chatMessages).toHaveLength(1);
  expect(chatMessages[0].role).toBe("user");
  expect(chatMessages[0].content).toContain("For Japanese student-to-professor drafts");
});

it("gives chat saved organizations, earlier mentions and a rule to look up indirect references", () => {
  const icc = { id: "icc", label: "ICC", kind: "other" as const, status: "active" as const, notes: "International office", entityType: "organization" as const, updatedAt: "2026-11-01" };
  const prompt = buildAgentInput({ mode: "chat", userMessage: "I have an ICC shift, and my supervisor wants a summary", recentConversation: ["Earlier text"], workspaceSnapshot: { ...initialWorkspace, contacts: [icc] } }, "native");
  expect(prompt).toContain("International office");
  expect(prompt).toContain("call search_relationships");
});
