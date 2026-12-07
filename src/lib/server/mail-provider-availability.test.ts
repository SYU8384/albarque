import { afterEach, describe, expect, it, vi } from "vitest";
import { mailProviderAvailability } from "./mail-accounts";
afterEach(() => vi.unstubAllEnvs());
describe("credential-free provider availability", () => {
  it("distinguishes missing Microsoft setup from disabled providers without leaking credentials", () => {
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "true");
    vi.stubEnv("ALBARQUE_ADDITIONAL_EMAIL_PROVIDERS", "true");
    vi.stubEnv("MICROSOFT_CLIENT_ID", "");
    vi.stubEnv("MICROSOFT_CLIENT_SECRET", "");
    vi.stubEnv("GOOGLE_CLIENT_ID", "private-id");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "private-secret");
    const result = mailProviderAvailability();
    expect(result.outlook).toEqual({
      available: false,
      reason: "configuration_required",
    });
    expect(result.gmail).toEqual({ available: true });
    expect(result.yahoo).toEqual({ available: true });
    expect(result.yahoo_japan).toEqual({ available: true });
    expect(JSON.stringify(result)).not.toMatch(/private-id|private-secret/);
    vi.stubEnv("ALBARQUE_ADDITIONAL_EMAIL_PROVIDERS", "false");
    expect(mailProviderAvailability().outlook).toEqual({
      available: false,
      reason: "disabled",
    });
    vi.stubEnv("ALBARQUE_MULTI_ACCOUNT_EMAIL", "false");
    expect(
      Object.values(mailProviderAvailability()).every(
        (value) => !value.available,
      ),
    ).toBe(true);
  });
});
