import { afterEach, describe, expect, it, vi } from "vitest";
import { getComposeContext, saveAccountSignature } from "./email-drafts";
afterEach(() => vi.unstubAllGlobals());
describe("account-bound drafting API", () => {
  it("includes the selected sending account in compose context", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ signature: { signatureName: "Work" } })); vi.stubGlobal("fetch", fetcher);
    await getComposeContext({ accountId: "account-1", query: "colleague" });
    const url = new URL(String(fetcher.mock.calls[0][0]), "https://example.invalid");
    expect(url.searchParams.get("accountId")).toBe("account-1");
    expect(url.searchParams.get("q")).toBe("colleague");
  });
  it("saves only signature fields to that account, without changing shared preferences", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true })); vi.stubGlobal("fetch", fetcher);
    await saveAccountSignature("account-1", { closingPhrase: "Regards", signatureName: "Work" });
    expect(fetcher.mock.calls[0][0]).toBe("/api/email/accounts/account-1");
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ draftingOverrides: { closingPhrase: "Regards", signatureName: "Work" } });
  });
});
