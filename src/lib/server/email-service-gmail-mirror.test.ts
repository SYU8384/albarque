import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(),
  apply: vi.fn()
}));

vi.mock("./gmail-actions", () => ({
  isGmailActionSyncEnabled: mocks.enabled,
  applyGmailLabelMutation: mocks.apply
}));

import { mirrorEmailMessageCommandToGmail } from "./email-commands";

function gmailMessage(overrides: Record<string, unknown> = {}) {
  return {
    id: "email-1",
    provider: "gmail",
    gmail_message_id: "gmail-1",
    ...overrides
  } as never;
}

describe("mirrorEmailMessageCommandToGmail", () => {
  beforeEach(() => {
    mocks.enabled.mockReset().mockResolvedValue(true);
    mocks.apply.mockReset().mockResolvedValue({ successful: ["gmail-1"], failed: [] });
  });

  it("keeps forwarded Gmail mail local-only when it has no Gmail API message id", async () => {
    await mirrorEmailMessageCommandToGmail("u1", gmailMessage({ gmail_message_id: null }), "mark_trash");

    expect(mocks.enabled).not.toHaveBeenCalled();
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("keeps direct Gmail mail local-only when the opt-in toggle is off", async () => {
    mocks.enabled.mockResolvedValue(false);

    await mirrorEmailMessageCommandToGmail("u1", gmailMessage(), "mark_trash");

    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("fails the command before a local update when Gmail rejects the action", async () => {
    mocks.apply.mockResolvedValue({ successful: [], failed: [{ gmailMessageId: "gmail-1", error: "Reconnect with Google to continue." }] });

    await expect(mirrorEmailMessageCommandToGmail("u1", gmailMessage(), "mark_trash"))
      .rejects.toThrow("Reconnect with Google to continue.");
  });
});
