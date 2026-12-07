import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ apply: vi.fn() }));
vi.mock("@/lib/server/route-envelope", () => ({
  withRouteAuth: (handler: unknown) => (request: NextRequest, context: unknown) =>
    (handler as (user: { id: string }, request: NextRequest, context: unknown) => unknown)({ id: "owner" }, request, context),
}));
vi.mock("@/lib/server/workspace-domain-store", () => ({ getRelationshipDetail: vi.fn() }));
vi.mock("@/lib/server/workspace-mutation-store", () => ({ applyWorkspaceMutationAction: mocks.apply }));

import { PATCH } from "./route";

function request(body: unknown) {
  return new NextRequest("https://app.example.invalid/api/relationships/contact", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("relationship color PATCH", () => {
  beforeEach(() => mocks.apply.mockReset().mockResolvedValue({ saved: true }));
  const patchColor = (color: unknown) => PATCH(request({ color }), { params: Promise.resolve({ id: "contact" }) });

  it("saves palette swatches, bare palette names, hex codes and reset", async () => {
    for (const [input, stored] of [["--green", "--green"], ["blue", "--blue"], ["#1a7f5a", "#1a7f5a"], [null, null]] as const) {
      expect((await patchColor(input)).status).toBe(200);
      expect(mocks.apply).toHaveBeenLastCalledWith("owner", { action: "update_contact", contactId: "contact", patch: { color: stored } });
    }
  });

  it("rejects colors that are neither hex nor a token without writing", async () => {
    expect((await patchColor("chartreuse!")).status).toBe(400);
    expect((await patchColor(12)).status).toBe(400);
    expect(mocks.apply).not.toHaveBeenCalled();
  });
});

describe("relationship follow-up PATCH", () => {
  beforeEach(() => mocks.apply.mockReset().mockResolvedValue({ saved: true }));

  it("saves date-only intent through the existing contact mutation", async () => {
    const response = await PATCH(request({ nextFollowUpAt: "2026-11-14" }), { params: Promise.resolve({ id: "contact" }) });
    expect(response.status).toBe(200);
    expect(mocks.apply).toHaveBeenCalledWith("owner", {
      action: "apply",
      mutation: { kind: "update_contact", contactId: "contact", patch: { nextFollowUpAt: "2026-11-14T12:00:00.000Z" } },
    });
  });

  it("clears a follow-up and rejects invalid or non-date input without writing", async () => {
    await PATCH(request({ nextFollowUpAt: null }), { params: Promise.resolve({ id: "contact" }) });
    expect(mocks.apply).toHaveBeenLastCalledWith("owner", expect.objectContaining({ mutation: expect.objectContaining({ patch: { nextFollowUpAt: null } }) }));
    const invalid = await PATCH(request({ nextFollowUpAt: "2026-02-30" }), { params: Promise.resolve({ id: "contact" }) });
    expect(invalid.status).toBe(400);
    const timestamp = await PATCH(request({ nextFollowUpAt: "2026-11-14T18:00:00Z" }), { params: Promise.resolve({ id: "contact" }) });
    expect(timestamp.status).toBe(400);
    expect(mocks.apply).toHaveBeenCalledTimes(1);
  });
});
