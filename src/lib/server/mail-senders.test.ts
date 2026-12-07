import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { gmailMailSenders, listMailSenderGroups, requireMailSender } from "./mail-senders";
import { MailAccountError, type StoredMailAccount } from "./mail-accounts";
const mocks = vi.hoisted(() => ({ token: vi.fn(), list: vi.fn(), load: vi.fn() }));
vi.mock("./mail-accounts", async original => ({ ...await original<typeof import("./mail-accounts")>(), mailAccessToken: mocks.token, listMailAccounts: mocks.list, loadMailAccount: mocks.load }));
const account: StoredMailAccount = { id: "10000000-0000-4000-8000-000000000001", user_id: "owner", email: "owner@gmail.com", provider: "gmail", transport: "gmail_api", status: "connected", enabled: true, sync_actions: false, import_since: "2026-01-01", last_sync_at: null, retry_at: null, last_error: null, generation: 1, encrypted_credentials: "private", lease_id: null, lease_until: null, legacy_connector_id: null };
const primary = { sendAsEmail: account.email, isPrimary: true };
const accepted = { sendAsEmail: "alias@example.org", displayName: "Owner", verificationStatus: "accepted", isDefault: true, smtpMsa: { password: "never expose" } };
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { mocks.token.mockResolvedValue("secret-token"); mocks.list.mockResolvedValue([account]); mocks.load.mockResolvedValue(account); fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ sendAs: [primary, accepted, { sendAsEmail: "pending@example.org", verificationStatus: "pending" }] }))); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
it("loads actual metadata, disables pending aliases, and drops provider secrets", async () => {
  const senders = await gmailMailSenders(account);
  expect(senders).toEqual([{ email: account.email, displayName: "", isPrimary: true, isDefault: false, verified: true }, { email: accepted.sendAsEmail, displayName: "Owner", isPrimary: false, isDefault: true, verified: true }, { email: "pending@example.org", displayName: "", isPrimary: false, isDefault: false, verified: false }]);
  expect(JSON.stringify(senders)).not.toContain("never expose");
  expect(fetchMock.mock.calls[0][0]).toContain("fields=sendAs(");
});
it("keeps primary sending available without a provider lookup", async () => { expect(await requireMailSender(account, "OWNER@gmail.com")).toBe(account.email); expect(fetchMock).not.toHaveBeenCalled(); });
it("accepts only a currently verified alias of the bound account", async () => { expect(await requireMailSender(account, "ALIAS@example.org")).toBe("alias@example.org"); await expect(requireMailSender(account, "pending@example.org")).rejects.toThrow("not verified"); await expect(requireMailSender(account, "foreign@example.org")).rejects.toThrow("not verified"); });
it.each(["x@example.org\r\nBcc: victim@example.org", "A <alias@example.org>", "", null, 7])("rejects malformed sender %s", async email => { await expect(requireMailSender(account, email)).rejects.toBeInstanceOf(MailAccountError); expect(fetchMock).not.toHaveBeenCalled(); });
it("rejects cross-provider aliases and paused accounts", async () => { await expect(requireMailSender({ ...account, provider: "outlook", transport: "graph" }, accepted.sendAsEmail)).rejects.toThrow("not available"); await expect(requireMailSender({ ...account, enabled: false }, account.email)).rejects.toThrow("enable"); });
it("rejects an OAuth identity mismatch", async () => { fetchMock.mockResolvedValue(new Response(JSON.stringify({ sendAs: [{ sendAsEmail: "different@gmail.com", isPrimary: true }, accepted] }))); await expect(requireMailSender(account, accepted.sendAsEmail)).rejects.toThrow("identity"); });
it("does not treat provider failure as an empty successful alias list", async () => { fetchMock.mockResolvedValue(new Response("", { status: 403 })); expect(await listMailSenderGroups("owner")).toEqual([{ accountId: account.id, accountEmail: account.email, senders: [{ email: account.email, displayName: "", isPrimary: true, isDefault: false, verified: true }], error: "reconnect" }]); expect(mocks.load).toHaveBeenCalledWith("owner", account.id); });
it("does not expose disabled or disconnected accounts", async () => { mocks.list.mockResolvedValue([{ ...account, enabled: false }, { ...account, status: "disconnected" }]); expect(await listMailSenderGroups("owner")).toEqual([]); expect(fetchMock).not.toHaveBeenCalled(); });
it("rechecks removed aliases before sending", async () => { await requireMailSender(account, accepted.sendAsEmail); fetchMock.mockResolvedValue(new Response(JSON.stringify({ sendAs: [primary] }))); await expect(requireMailSender(account, accepted.sendAsEmail)).rejects.toThrow("unavailable"); });
it("explains why SMTP-only Gmail needs Google sign-in for alias discovery", async () => { mocks.list.mockResolvedValue([{ ...account, transport: "legacy_smtp" }]); expect((await listMailSenderGroups("owner"))[0].error).toBe("reconnect"); expect(fetchMock).not.toHaveBeenCalled(); });

it("bounds provider discovery to three requests and preserves account order", async () => {
  const accounts = Array.from({ length: 7 }, (_, i) => ({ ...account, id: String(i), email: `owner${i}@gmail.com` }));
  mocks.list.mockResolvedValue(accounts); mocks.load.mockImplementation(async (_owner, id) => accounts.find(a => a.id === id)); mocks.token.mockImplementation(async a => a.email);
  let active = 0, peak = 0;
  fetchMock.mockImplementation(async (_url, options) => {
    active++; peak = Math.max(active, peak); await new Promise(resolve => setTimeout(resolve, 5)); active--;
    return Response.json({ sendAs: [{ sendAsEmail: options.headers.authorization.slice(7), isPrimary: true }] });
  });
  expect((await listMailSenderGroups("owner")).map(group => group.accountId)).toEqual(accounts.map(a => a.id));
  expect(peak).toBe(3);
});
it("offers no From address for a read-only Outlook account", async () => {
  const outlook = { ...account, id: "20000000-0000-4000-8000-000000000002", provider: "outlook" as const, transport: "graph" as const, email: "owner@outlook.com" };
  mocks.list.mockResolvedValue([{ ...outlook, capabilities: { send: false } }, { ...outlook, id: "full", email: "full@outlook.com", capabilities: { send: true } }]);
  expect((await listMailSenderGroups("owner")).map(group => group.accountEmail)).toEqual(["full@outlook.com"]);
});
