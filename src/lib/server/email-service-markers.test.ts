import { describe, expect, it } from "vitest";
import { buildEmailMessageMarkerPatch } from "./email-commands";

const now = "2026-07-14T00:00:00.000Z";

function markerState(overrides: Partial<{
  triage_disposition: "inbox" | "archived" | "spam" | "trash";
  user_flagged_at: string | null;
  user_pinned_at: string | null;
}> = {}) {
  return {
    triage_disposition: "inbox" as const,
    user_flagged_at: null,
    user_pinned_at: null,
    ...overrides
  };
}

describe("buildEmailMessageMarkerPatch", () => {
  it("creates independent flag and pin timestamps", () => {
    expect(buildEmailMessageMarkerPatch(markerState(), "flag", now)).toEqual({ user_flagged_at: now });
    expect(buildEmailMessageMarkerPatch(markerState(), "pin", now)).toEqual({ user_pinned_at: now });
  });

  it("is idempotent without changing the original marker timestamp", () => {
    expect(buildEmailMessageMarkerPatch(markerState({ user_flagged_at: now }), "flag", "later")).toBeNull();
    expect(buildEmailMessageMarkerPatch(markerState({ user_pinned_at: now }), "pin", "later")).toBeNull();
    expect(buildEmailMessageMarkerPatch(markerState(), "unflag", now)).toBeNull();
    expect(buildEmailMessageMarkerPatch(markerState(), "unpin", now)).toBeNull();
  });

  it("clears only the requested marker", () => {
    const current = markerState({ user_flagged_at: now, user_pinned_at: now });
    expect(buildEmailMessageMarkerPatch(current, "unflag", now)).toEqual({ user_flagged_at: null });
    expect(buildEmailMessageMarkerPatch(current, "unpin", now)).toEqual({ user_pinned_at: null });
  });

  it.each(["archived", "spam", "trash"] as const)("rejects pinning %s mail", (triage_disposition) => {
    expect(() => buildEmailMessageMarkerPatch(markerState({ triage_disposition }), "pin", now))
      .toThrow("Only active Inbox messages can be pinned.");
  });

  it.each(["archived", "spam", "trash"] as const)("still permits flagging %s mail", (triage_disposition) => {
    expect(buildEmailMessageMarkerPatch(markerState({ triage_disposition }), "flag", now))
      .toEqual({ user_flagged_at: now });
  });
});
