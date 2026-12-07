import { describe, expect, it } from "vitest";
import { chatMessageKey, pendingUserMessage, reconcileManagerChatMessages } from "./manager-chat-messages";
import type { ChatMessage } from "./types";
const pending: ChatMessage = { id: "pending-turn-1", clientTurnId: "turn-1", role: "user", body: "Same question" };
const saved: ChatMessage = { id: "saved-1", chatRunId: "run-1", role: "user", body: "Same question" };
const runs = [{ id: "run-1", clientTurnId: "turn-1" }];
describe("Manager sent turn reconciliation", () => {
  it("keeps an unacknowledged message through empty history reads", () => {
    expect(reconcileManagerChatMessages([pending], [], runs)).toEqual([pending]);
  });
  it("replaces only the storage identity while preserving the render identity", () => {
    const result = reconcileManagerChatMessages([pending], [saved], runs);
    expect(result).toEqual([{ ...saved, clientTurnId: "turn-1" }]);
    expect(chatMessageKey(result[0])).toBe(chatMessageKey(pending));
    expect(result[0].id).toBe("saved-1"); // reply/actions use the real server ID
  });
  it("does not confuse repeated text or assistant messages with the pending turn", () => {
    const assistant: ChatMessage = { ...saved, id: "answer", role: "assistant" };
    const unrelated = { ...saved, chatRunId: "different-run" };
    expect(reconcileManagerChatMessages([pending], [unrelated, assistant], runs)).toEqual([unrelated, assistant, pending]);
  });
  it("preserves a previously reconciled key when a run leaves the polling window", () => {
    expect(reconcileManagerChatMessages([{ ...saved, clientTurnId: "turn-1" }], [saved], [])[0].clientTurnId).toBe("turn-1");
  });
  it("reconciles multiple identical questions by their own run IDs", () => {
    const second = { ...pending, id: "pending-turn-2", clientTurnId: "turn-2" };
    const secondSaved = { ...saved, id: "saved-2", chatRunId: "run-2" };
    const result = reconcileManagerChatMessages([pending, second], [saved, secondSaved], [...runs, { id: "run-2", clientTurnId: "turn-2" }]);
    expect(result.map(chatMessageKey)).toEqual(["turn:turn-1", "turn:turn-2"]);
  });
  it("retains a failed turn alongside unrelated saved history", () => {
    const old: ChatMessage = { id: "old", role: "assistant", body: "Earlier response" };
    expect(reconcileManagerChatMessages([old, pending], [old], [])).toEqual([old, pending]);
  });
});

describe("an unconfirmed sent turn", () => {
  it("is a user turn that reconciliation keeps until the server acknowledges it", () => {
    const turn = pendingUserMessage("turn-9", "Is the room free?", { chatAttachmentNames: ["plan.pdf"] });
    expect(turn).toEqual({ id: "pending-turn-9", clientTurnId: "turn-9", role: "user", body: "Is the room free?", chatAttachmentNames: ["plan.pdf"] });
    expect(reconcileManagerChatMessages([turn], [], [])).toEqual([turn]);
    expect(reconcileManagerChatMessages([turn], [{ id: "s", role: "user", body: "Is the room free?", chatRunId: "r" }], [{ id: "r", clientTurnId: "turn-9" }]))
      .toEqual([{ id: "s", role: "user", body: "Is the room free?", chatRunId: "r", clientTurnId: "turn-9" }]);
  });
  it("shares a render identity with its saved copy", () => {
    expect(chatMessageKey(pendingUserMessage("turn-9", "Hi"))).toBe("turn:turn-9");
  });
});
