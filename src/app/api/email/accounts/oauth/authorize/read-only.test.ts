import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ begin: vi.fn(), load: vi.fn(), readOnly: vi.fn() }));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (handler: (user: { id: string }, request: NextRequest) => Promise<Response>) =>
    (request: NextRequest) => handler({ id: "owner" }, request),
}));
vi.mock("@/lib/server/mail-oauth", async original => ({ ...(await original<typeof import("@/lib/server/mail-oauth")>()), beginMailOAuth: mocks.begin }));
vi.mock("@/lib/server/mail-accounts", async original => ({
  ...(await original<typeof import("@/lib/server/mail-accounts")>()),
  loadMailAccount: mocks.load, mailAccountReadOnly: mocks.readOnly,
}));
import { GET } from "./route";
const ACCOUNT = "11111111-1111-4111-8111-111111111111";
const authorize = (query: string) => GET(new NextRequest(`https://app.albarque.com/api/email/accounts/oauth/authorize?provider=outlook${query}`));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.begin.mockReturnValue({ url: "https://login.microsoftonline.com/authorize", cookie: "state" });
  mocks.load.mockResolvedValue({ id: ACCOUNT, transport: "graph" });
});
it("keeps a stored read-only choice when a reconnect link states none", async () => {
  mocks.readOnly.mockReturnValue(true);
  await authorize(`&accountId=${ACCOUNT}`);
  expect(mocks.begin).toHaveBeenCalledWith("owner", "outlook", "https://app.albarque.com", ACCOUNT, { readOnly: true });
});
it("lets the reconnect form turn read-only off explicitly", async () => {
  mocks.readOnly.mockReturnValue(true);
  await authorize(`&accountId=${ACCOUNT}&readOnly=false`);
  expect(mocks.begin).toHaveBeenCalledWith("owner", "outlook", "https://app.albarque.com", ACCOUNT, undefined);
});
it("passes a new connection's read-only choice", async () => {
  await authorize("&readOnly=true");
  expect(mocks.begin).toHaveBeenCalledWith("owner", "outlook", "https://app.albarque.com", undefined, expect.objectContaining({ readOnly: true }));
  expect(mocks.load).not.toHaveBeenCalled();
});
