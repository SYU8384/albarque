import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ load: vi.fn(), from: vi.fn() }));
vi.mock("./mail-accounts", async original => ({ ...await original<typeof import("./mail-accounts")>(), loadMailAccount: mocks.load }));
vi.mock("./supabase-admin", () => ({ createSupabaseAdmin: () => ({ from: mocks.from }) }));
import { getPrimaryMailAccountId, setPrimaryMailAccountId } from "./mail-account-defaults";
beforeEach(() => vi.clearAllMocks());
it("reads the user's primary sender without choosing a substitute", async () => {
  const chain = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { primary_email_account_id: "work" }, error: null }) };
  mocks.from.mockReturnValue(chain);
  expect(await getPrimaryMailAccountId("owner")).toBe("work");
  expect(chain.eq).toHaveBeenCalledWith("user_id", "owner");
  chain.maybeSingle.mockResolvedValue({ data: null as never, error: null });
  expect(await getPrimaryMailAccountId("owner")).toBeNull();
});
it("saves only an owned, enabled, connected account and preserves other settings", async () => {
  mocks.load.mockResolvedValue({ id: "work", status: "connected", enabled: true });
  const upsert = vi.fn().mockResolvedValue({ error: null });
  mocks.from.mockReturnValue({ upsert });
  await expect(setPrimaryMailAccountId("owner", "work")).resolves.toBe("work");
  expect(mocks.load).toHaveBeenCalledWith("owner", "work");
  expect(upsert).toHaveBeenCalledWith({ user_id: "owner", primary_email_account_id: "work", updated_at: expect.any(String) }, { onConflict: "user_id" });
});
it.each([{status:"disconnected",enabled:true},{status:"connected",enabled:false}])("rejects an unavailable primary account: %j", async account => {
  mocks.load.mockResolvedValue({ id: "work", ...account });
  await expect(setPrimaryMailAccountId("owner", "work")).rejects.toThrow("Connect and enable");
  expect(mocks.from).not.toHaveBeenCalled();
});
it("does not write if the account is missing or belongs to another owner", async () => {
  mocks.load.mockRejectedValue(new Error("Account not found."));
  await expect(setPrimaryMailAccountId("owner", "foreign")).rejects.toThrow("Account not found");
  expect(mocks.from).not.toHaveBeenCalled();
});
it("surfaces persistence failures", async () => {
  mocks.load.mockResolvedValue({ id: "work", status: "connected", enabled: true });
  mocks.from.mockReturnValue({ upsert: async () => ({ error: { message: "failure" } }) });
  await expect(setPrimaryMailAccountId("owner", "work")).rejects.toThrow("Unable to save");
});
