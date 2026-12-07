import { expect, it } from "vitest";
import { newerChatRun } from "./chat-run-reconciliation";
import type { ManagerChatRun } from "./manager-chat-runs";
const running: ManagerChatRun = { id: "run", conversationId: "chat", clientTurnId: "request", status: "running", updatedAt: "2026-11-10T01:00:00Z", retryable: false };
it("retains newer and terminal runs across late or missing snapshots", () => {
  const done: ManagerChatRun = { ...running, status: "succeeded" };
  expect(newerChatRun(running, undefined)).toBe(running);
  expect(newerChatRun(done, running)).toBe(done);
  expect(newerChatRun(running, done)).toBe(done);
  expect(newerChatRun(running, { ...done, updatedAt: "2026-11-09T01:00:00Z" })).toBe(running);
});
