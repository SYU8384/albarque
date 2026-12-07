import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  AlphaInviteRedemptionError,
  PUBLIC_INVITE_REDEMPTION_ERROR,
  hashInviteToken,
  redeemAlphaInvite,
  validateRedeemAlphaInviteInput
} from "./alpha-invitations";

const validInput = {
  email: "Invited@Example.com ",
  password: "password123",
  inviteToken: "abcdefghijklmnopqrstuvwxyzABCDEFGH123456789"
};

describe("alpha invitation redemption", () => {
  it.each(["expired", "revoked", "reused", "wrong-email"])(
    "rejects %s invitations with the same public error",
    async () => {
      const supabase = fakeSupabase(async () => ({ data: [], error: null }));
      const createUser = vi.fn();

      await expect(
        redeemAlphaInvite({
          input: validInput,
          supabase,
          createUser
        })
      ).rejects.toMatchObject({
        name: "AlphaInviteRedemptionError",
        message: PUBLIC_INVITE_REDEMPTION_ERROR,
        status: 400
      });

      expect(createUser).not.toHaveBeenCalled();
    }
  );

  it("rejects malformed bodies before touching invitation state", () => {
    const supabase = fakeSupabase(async () => ({ data: [], error: null }));

    expect(() =>
      validateRedeemAlphaInviteInput({
        email: "not-an-email",
        password: "short",
        inviteToken: "not a token"
      })
    ).toThrow(AlphaInviteRedemptionError);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("allows only one claimant when concurrent redemption attempts race", async () => {
    let claimAttempts = 0;
    const rpc = vi.fn(async (name: string) => {
      if (name === "om_claim_alpha_invite") {
        claimAttempts += 1;
        return claimAttempts === 1
          ? { data: [{ id: "invite-1", email: "invited@example.com" }], error: null }
          : { data: [], error: null };
      }

      return { data: true, error: null };
    });
    const supabase = { rpc } as unknown as SupabaseClient;
    const createUser = vi.fn(async () => ({ id: "user-1" }));

    const results = await Promise.allSettled([
      redeemAlphaInvite({ input: validInput, supabase, createUser }),
      redeemAlphaInvite({ input: validInput, supabase, createUser })
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(createUser).toHaveBeenCalledTimes(1);
  });

  it("releases the invitation claim when Supabase user creation fails", async () => {
    const rpc = vi.fn(async (name: string) => {
      if (name === "om_claim_alpha_invite") {
        return { data: [{ id: "invite-1", email: "invited@example.com" }], error: null };
      }

      return { data: true, error: null };
    });
    const supabase = { rpc } as unknown as SupabaseClient;

    await expect(
      redeemAlphaInvite({
        input: validInput,
        supabase,
        requestId: "11111111-1111-1111-1111-111111111111",
        createUser: async () => {
          throw new Error("auth outage");
        }
      })
    ).rejects.toMatchObject({ status: 400, message: PUBLIC_INVITE_REDEMPTION_ERROR });

    expect(rpc).toHaveBeenCalledWith(
      "om_release_alpha_invite_claim",
      expect.objectContaining({
        p_invite_id: "invite-1",
        p_request_id: "11111111-1111-1111-1111-111111111111",
        p_last_error: "auth outage"
      })
    );
  });

  it("deletes the created user and releases the claim when invite finalization fails", async () => {
    const rpc = vi.fn(async (name: string) => {
      if (name === "om_claim_alpha_invite") {
        return { data: [{ id: "invite-1", email: "invited@example.com" }], error: null };
      }

      if (name === "om_finalize_alpha_invite") {
        return { data: false, error: null };
      }

      return { data: true, error: null };
    });
    const supabase = { rpc } as unknown as SupabaseClient;
    const deleteUser = vi.fn(async () => undefined);

    await expect(
      redeemAlphaInvite({
        input: validInput,
        supabase,
        requestId: "22222222-2222-2222-2222-222222222222",
        createUser: async () => ({ id: "user-1" }),
        deleteUser
      })
    ).rejects.toMatchObject({ status: 500, message: PUBLIC_INVITE_REDEMPTION_ERROR });

    expect(deleteUser).toHaveBeenCalledWith("user-1", supabase);
    expect(rpc).toHaveBeenCalledWith(
      "om_release_alpha_invite_claim",
      expect.objectContaining({
        p_invite_id: "invite-1",
        p_request_id: "22222222-2222-2222-2222-222222222222"
      })
    );
  });

  it("hashes invite tokens before claim lookup", async () => {
    const supabase = fakeSupabase(async () => ({ data: [], error: null }));

    await expect(redeemAlphaInvite({ input: validInput, supabase })).rejects.toThrow(AlphaInviteRedemptionError);

    expect(supabase.rpc).toHaveBeenCalledWith(
      "om_claim_alpha_invite",
      expect.objectContaining({
        p_token_hash: hashInviteToken(validInput.inviteToken)
      })
    );
  });
});

function fakeSupabase(rpc: (...args: unknown[]) => Promise<unknown>) {
  return { rpc: vi.fn(rpc) } as unknown as SupabaseClient;
}
