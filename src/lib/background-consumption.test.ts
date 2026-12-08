import { expect, it } from "vitest";
import { effectiveLlmHealth } from "./llm-admin";
import { openClawGatewayFailure } from "./openclaw-gateway";
import { resolveOpenClawSessionKeyForTest } from "./agent-runtime";

it("distinguishes an exhausted account from an unreachable provider", () => {
  expect(openClawGatewayFailure({ status: 402, code: undefined, beforeInference: true }, false).code).toBe("insufficient_balance");
  expect(openClawGatewayFailure({ status: 502, code: "insufficient_balance", beforeInference: true }, false).code).toBe("insufficient_balance");
});

it("keeps independent background analyses out of the previous email session", () => {
  const payload = { mode: "propose_workspace_updates_from_email", inboundEmailEvent: { messageId: "mail" } } as Parameters<typeof resolveOpenClawSessionKeyForTest>[0];
  const context = { userId: "user-a" };
  expect(resolveOpenClawSessionKeyForTest(payload, context)).not.toBe(resolveOpenClawSessionKeyForTest(payload, context));
  expect(resolveOpenClawSessionKeyForTest({...payload, mode: "chat", conversationId: "chat-a"}, context)).toBe("user:user-a:chat:chat-a");
});