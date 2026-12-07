import { describe, expect, it } from "vitest";
import { getWorkspaceStartupDestinationForUser } from "./workspace-store";

function dbWithSettings(row: { startup_destination?: string; startup_routine_id?: string } | null) {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: row, error: null })
  };
  return { from: (table: string) => {
    if (table !== "workspace_settings") throw new Error(`Unexpected table ${table}`);
    return query;
  } };
}

describe("getWorkspaceStartupDestinationForUser", () => {
  it("uses Today before a new account's first workspace row exists", async () => {
    await expect(getWorkspaceStartupDestinationForUser("owner", dbWithSettings(null) as never))
      .resolves.toEqual({ startupDestination: "today", startupRoutineId: undefined });
  });

  it("preserves a saved startup destination", async () => {
    await expect(getWorkspaceStartupDestinationForUser("owner", dbWithSettings({ startup_destination: "inbox" }) as never))
      .resolves.toEqual({ startupDestination: "inbox", startupRoutineId: undefined });
  });
});
