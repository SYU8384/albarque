import { expect, it } from "vitest";
import { classifyLlmFailure, effectiveLlmHealth } from "./llm-admin";
import { resolveOpenClawSessionKeyForTest } from "./agent-runtime";

it("distinguishes an exhausted account from an unreachable provider", () => {
  expect(classifyLlmFailure(402)).toBe("insufficient_balance");
  expect(classifyLlmFailure(502, "insufficient_balance")).toBe("insufficient_balance");
});

it("keeps independent background analyses out of the previous email session", () => {
  const payload = { mode: "propose_workspace_updates_from_email", inboundEmailEvent: { messageId: "mail" } } as Parameters<typeof resolveOpenClawSessionKeyForTest>[0];
  const context = { userId: "user-a" };
  expect(resolveOpenClawSessionKeyForTest(payload, context)).not.toBe(resolveOpenClawSessionKeyForTest(payload, context));
  expect(resolveOpenClawSessionKeyForTest({...payload, mode: "chat", conversationId: "chat-a"}, context)).toBe("user:user-a:chat:chat-a");
});