import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const insert = vi.hoisted(() => vi.fn());
vi.mock("./supabase-admin", () => ({
  createSupabaseAdmin: () => ({ from: () => ({ insert }) })
}));

import { recordDraftFailureEvent } from "./draft-failure-telemetry";

const event = { userId: "user-1", messageId: "msg-1", stage: "draft_generation" } as const;

describe("recordDraftFailureEvent", () => {
  beforeEach(() => {
    insert.mockReset();
    insert.mockResolvedValue({ error: null });
  });

  afterEach(() => vi.restoreAllMocks());

  it("stores approved error details and omits mail, prompts, and stack traces", async () => {
    const error = new Error("Synthetic private subject and model prompt");
    error.name = "DraftingUnavailableError";
    error.stack = "Synthetic body and provider response";
    await recordDraftFailureEvent({ ...event, error, requestId: "11111111-1111-4111-8111-111111111111" });

    expect(insert).toHaveBeenCalledExactlyOnceWith({
      user_id: "user-1",
      message_id: "msg-1",
      draft_id: null,
      stage: "draft_generation",
      error_class: "DraftingUnavailableError",
      error_message: "The drafting service was unavailable.",
      request_id: "11111111-1111-4111-8111-111111111111",
      connector_id: null
    });
  });

  it.each([
    "Synthetic quoted mail",
    Object.assign(new Error("Synthetic model prompt"), { name: "Synthetic sensitive name" })
  ])("records unclassified errors using a fixed summary", async (error) => {
    await recordDraftFailureEvent({ ...event, error, requestId: "Synthetic private subject" });
    expect(insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      error_class: "UnknownError",
      error_message: "The draft operation failed.",
      request_id: null
    }));
  });

  it.each([false, true])("keeps telemetry errors out of logs when the insert throws %s", async (throws) => {
    const error = new Error("Synthetic database error with draft content");
    if (throws) insert.mockRejectedValue(error);
    else insert.mockResolvedValue({ error });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(recordDraftFailureEvent({ ...event, error })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith("[draft-failures] could not record the diagnostic event.");
  });
});
