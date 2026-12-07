import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAuthenticatedUserMock = vi.hoisted(() => vi.fn());
const deleteManagerRoutineMock = vi.hoisted(() => vi.fn());
const updateManagerRoutineMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: requireAuthenticatedUserMock,
  authApiErrorResponse: () => null
}));
vi.mock("@/lib/server/manager-routines", () => ({
  getManagerRoutine: vi.fn(),
  deleteManagerRoutine: deleteManagerRoutineMock,
  listManagerRoutineRuns: vi.fn(),
  updateManagerRoutine: updateManagerRoutineMock
}));

describe("PATCH /api/manager/routines/:id", () => {
  beforeEach(() => {
    requireAuthenticatedUserMock.mockReset();
    updateManagerRoutineMock.mockReset();
  });

  it("returns Gone for edits to retired schedules", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "user-1" });
    updateManagerRoutineMock.mockResolvedValue({ id: "routine-1", title: "Daily priorities" });
    const { PATCH } = await import("./route");
    const settings = { cadence: "daily", localTime: "09:00", timeZone: "Asia/Tokyo", scope: "all_recent", detail: "detailed", format: "grouped_inbox" };
    const response = await PATCH(new Request("http://localhost/api/manager/routines/routine-1", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Daily priorities", description: "Review important email.", settings })
    }) as never, { params: Promise.resolve({ id: "routine-1" }) });

    expect(response.status).toBe(410);
    expect(updateManagerRoutineMock).not.toHaveBeenCalled();
  });

  it("rejects an empty update for a retired schedule", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({ id: "user-1" });
    const { PATCH } = await import("./route");
    const response = await PATCH(new Request("http://localhost/api/manager/routines/routine-1", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({})
    }) as never, { params: Promise.resolve({ id: "routine-1" }) });

    expect(response.status).toBe(410);
    expect(updateManagerRoutineMock).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/manager/routines/:id", () => {
  it("deletes only the authenticated owner's schedule", async () => {
    requireAuthenticatedUserMock.mockResolvedValue({id:"owner"});
    deleteManagerRoutineMock.mockResolvedValue(true);
    const {DELETE}=await import("./route");
    const response=await DELETE(new Request("http://localhost/api/manager/routines/briefing",{method:"DELETE"}),{params:Promise.resolve({id:"briefing"})});
    expect(response.status).toBe(200);
    expect(deleteManagerRoutineMock).toHaveBeenCalledWith("owner","briefing");
  });
  it("returns not found for another owner's schedule", async () => {
    deleteManagerRoutineMock.mockResolvedValue(false);
    const {DELETE}=await import("./route");
    const response=await DELETE(new Request("http://localhost/api/manager/routines/other",{method:"DELETE"}),{params:Promise.resolve({id:"other"})});
    expect(response.status).toBe(404);
  });
  it("asks the user to wait rather than deleting an executing briefing", async () => {
    deleteManagerRoutineMock.mockRejectedValue(new Error("This briefing is running or has changed. Wait for it to finish and try again."));
    const {DELETE}=await import("./route");
    const response=await DELETE(new Request("http://localhost/api/manager/routines/briefing",{method:"DELETE"}),{params:Promise.resolve({id:"briefing"})});
    expect(response.status).toBe(409);
  });
});
