import { describe, expect, it, vi } from "vitest";
import { getOpportunityScoutAvailability } from "./opportunity-scout-access";

function schemaProbe(error: unknown = null) {
  const limit = vi.fn().mockResolvedValue({ error });
  const select = vi.fn().mockReturnValue({ limit });
  return { db: { from: vi.fn().mockReturnValue({ select }) } as never, limit };
}

describe("Opportunity Scout universal availability", () => {
  it("is ready for every authenticated user once the schema and shared gateway are ready", async () => {
    const { db, limit } = schemaProbe();
    await expect(getOpportunityScoutAvailability({
      db,
      probeGateway: async () => ({ status: "ok", checkedAt: "2026-07-14T00:00:00Z" }),
    })).resolves.toEqual({ ready: true, status: "ready" });
    expect(limit).toHaveBeenCalledWith(1);
  });

  it("returns a safe preparing state when either shared dependency is unavailable", async () => {
    const missingSchema = schemaProbe({ message: "relation does not exist" });
    await expect(getOpportunityScoutAvailability({
      db: missingSchema.db,
      probeGateway: async () => ({ status: "ok", checkedAt: "2026-07-14T00:00:00Z" }),
    })).resolves.toMatchObject({ ready: false, status: "preparing" });

    const readySchema = schemaProbe();
    await expect(getOpportunityScoutAvailability({
      db: readySchema.db,
      probeGateway: async () => ({ status: "unavailable", checkedAt: "2026-07-14T00:00:00Z" }),
    })).resolves.toMatchObject({ ready: false, status: "preparing" });
  });
});
