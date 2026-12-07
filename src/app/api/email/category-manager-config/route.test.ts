import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listRulesMock = vi.hoisted(() => vi.fn());
const listRuleSetsMock = vi.hoisted(() => vi.fn());
const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/email-triage-rules", () => ({
  listEmailTriageRules: listRulesMock,
  listEmailTriageRuleSets: listRuleSetsMock
}));
vi.mock("@/lib/server/email-api-error", () => ({
  emailApiErrorResponse: (error: unknown) => ({ status: 500, body: { error: error instanceof Error ? error.message : String(error) } })
}));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: () => undefined
}));

describe("/api/email/category-manager-config", () => {
  beforeEach(() => {
    requireAuthenticatedUserMock.mockReset().mockResolvedValue({ id: "user-1" });
    listRulesMock.mockReset().mockResolvedValue([{ id: "rule-1" }]);
    listRuleSetsMock.mockReset().mockResolvedValue([{ id: "set-1" }]);
  });

  it("returns rule configuration together without blocking labels", async () => {
    const { GET } = await import("./route");
    const response = await GET(new NextRequest("http://localhost"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      rules: [{ id: "rule-1" }],
      ruleSets: [{ id: "set-1" }]
    });
    expect(response.headers.get("cache-control")).toBe("private, max-age=30, stale-while-revalidate=60");
    expect(response.headers.get("server-timing")).toMatch(/category-manager-config;dur=/);
    expect(listRulesMock).toHaveBeenCalledWith("user-1");
    expect(listRuleSetsMock).toHaveBeenCalledWith("user-1");
  });
});
