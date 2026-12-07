import { describe, expect, it, vi } from "vitest";

const redirectMock = vi.hoisted(() =>
  vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  })
);

vi.mock("next/navigation", () => ({
  redirect: redirectMock
}));

import { redirectWithInvite } from "./invite-redirect";

describe("redirectWithInvite", () => {
  it("does nothing when no invite param is present", () => {
    expect(redirectWithInvite({})).toBeUndefined();
    expect(redirectWithInvite(undefined)).toBeUndefined();
    expect(redirectWithInvite({ invite: "  " })).toBeUndefined();
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("redirects to /today with the invite token", () => {
    expect(() => redirectWithInvite({ invite: "invite_token" })).toThrow(
      "NEXT_REDIRECT:/today?invite=invite_token"
    );
  });

  it("preserves the invited email when present", () => {
    expect(() =>
      redirectWithInvite({ invite: "invite_token", email: "Invited+Test@Example.com" })
    ).toThrow("NEXT_REDIRECT:/today?invite=invite_token&email=Invited%2BTest%40Example.com");
  });

  it("uses the first value when params arrive as arrays", () => {
    expect(() => redirectWithInvite({ invite: ["first", "second"] })).toThrow(
      "NEXT_REDIRECT:/today?invite=first"
    );
  });
});
