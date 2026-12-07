import { describe, expect, it } from "vitest";
import { filterLegacyChatMessages } from "./chat-messages-filter";
import type { ChatMessage } from "./types";

const makeMessage = (id: string, body: string, role: ChatMessage["role"] = "assistant"): ChatMessage => ({
  id,
  role,
  body
});

describe("filterLegacyChatMessages", () => {
  it("strips the legacy 'OpenClaw-style' bootstrap message", () => {
    const messages: ChatMessage[] = [
      makeMessage("1", "Hello there!"),
      makeMessage("2", "Initial OpenClaw-style workspace files were created."),
      makeMessage("3", "How can I help?")
    ];
    const filtered = filterLegacyChatMessages(messages);
    expect(filtered.map((m) => m.id)).toEqual(["1", "3"]);
  });

  it("returns the input unchanged when no legacy messages are present", () => {
    const messages: ChatMessage[] = [
      makeMessage("1", "Hello"),
      makeMessage("2", "World")
    ];
    expect(filterLegacyChatMessages(messages)).toEqual(messages);
  });

  it("returns an empty array for undefined input", () => {
    expect(filterLegacyChatMessages(undefined)).toEqual([]);
  });

  it("returns an empty array for empty input", () => {
    expect(filterLegacyChatMessages([])).toEqual([]);
  });

  it("does not match a substring of the legacy body", () => {
    const messages: ChatMessage[] = [
      makeMessage("1", "Initial OpenClaw-style workspace files were created. Welcome!")
    ];
    expect(filterLegacyChatMessages(messages)).toEqual(messages);
  });

  it("strips an internal triage-rule prompt and its paired assistant reply", () => {
    const messages: ChatMessage[] = [
      makeMessage("1", "Real question", "user"),
      makeMessage("2", "The destination is fixed to Important. Translate only the matching part of this request into deterministic conditions: route hollin mail", "user"),
      makeMessage("3", "Drafted a deterministic rule to route hollin mail into Important. No rule is saved until you approve."),
      makeMessage("4", "Real reply")
    ];
    const filtered = filterLegacyChatMessages(messages);
    expect(filtered.map((m) => m.id)).toEqual(["1", "4"]);
  });

  it("strips an unpaired internal triage-rule prompt", () => {
    const messages: ChatMessage[] = [
      makeMessage("1", "The destination is fixed to Hollin. Create one exact condition only when this request clearly names a sender: all hollin.jp mail", "user"),
      makeMessage("2", "Follow-up question", "user")
    ];
    const filtered = filterLegacyChatMessages(messages);
    expect(filtered.map((m) => m.id)).toEqual(["2"]);
  });

  it("does not strip an assistant message that is not the immediate reply to an internal prompt", () => {
    const messages: ChatMessage[] = [
      makeMessage("1", "The destination is fixed to Important. Translate only the matching part of this request into deterministic conditions: x", "user"),
      makeMessage("2", "Another user message", "user"),
      makeMessage("3", "Assistant reply to the second user message")
    ];
    const filtered = filterLegacyChatMessages(messages);
    expect(filtered.map((m) => m.id)).toEqual(["2", "3"]);
  });

  it("strips consecutive internal prompt/reply pairs", () => {
    const messages: ChatMessage[] = [
      makeMessage("1", "The destination is fixed to Important. ...", "user"),
      makeMessage("2", "Drafted a rule."),
      makeMessage("3", "The destination is fixed to Hollin. ...", "user"),
      makeMessage("4", "Routing hollin.jp mail into Hollin."),
      makeMessage("5", "Real message", "user")
    ];
    const filtered = filterLegacyChatMessages(messages);
    expect(filtered.map((m) => m.id)).toEqual(["5"]);
  });
});
