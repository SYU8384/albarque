import { beforeEach, afterEach, expect, it, vi } from "vitest";
const save = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server/supabase-server", () => ({ requireAuthenticatedUser: async () => ({ id: "owner" }), authApiErrorResponse: () => null }));
vi.mock("@/lib/server/mail-account-defaults", () => ({ setPrimaryMailAccountId: save }));
import { PATCH } from "./route";
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true"); });
afterEach(() => vi.unstubAllEnvs());
it("saves the primary account for the authenticated user", async () => {
  const accountId="11111111-1111-4111-8111-111111111111";
  save.mockResolvedValue(accountId);
  const response=await PATCH(new Request("https://app.albarque.com/api/email/accounts/primary",{method:"PATCH",body:JSON.stringify({accountId,userId:"foreign"})}) as never);
  expect(response.status).toBe(200);
  expect(save).toHaveBeenCalledWith("owner",accountId);
  expect(await response.json()).toEqual({primaryAccountId:accountId});
});
it("rejects invalid payloads and disabled rollout", async () => {
  for (const body of [{}, {accountId:null}, {accountId:"invalid"}]) {
    const response=await PATCH(new Request("https://app.albarque.com/api/email/accounts/primary",{method:"PATCH",body:JSON.stringify(body)}) as never);
    expect(response.status).toBe(400);
  }
  vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL","false");
  const disabled=await PATCH(new Request("https://app.albarque.com/api/email/accounts/primary",{method:"PATCH",body:"{}"}) as never);
  expect(disabled.status).toBe(503);
  expect(save).not.toHaveBeenCalled();
});
