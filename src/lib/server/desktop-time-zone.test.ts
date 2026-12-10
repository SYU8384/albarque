// @vitest-environment node
import { expect, it, vi } from "vitest";
import { syncDesktopTimeZone } from "./desktop-time-zone";
import { memoryRecallDate } from "@/lib/memory-recall-ranking";

it("stores this computer's zone with the Updates settings when it differs", async () => {
  const neq = vi.fn().mockResolvedValue({ error: null });
  const eq = vi.fn(() => ({ neq }));
  const update = vi.fn(() => ({ eq }));
  const db = { from: vi.fn(() => ({ update })) };
  await expect(syncDesktopTimeZone("user", db as never, "Europe/London")).resolves.toBe("Europe/London");
  expect(db.from).toHaveBeenCalledWith("manager_proactive_settings");
  expect(update).toHaveBeenCalledWith({ time_zone: "Europe/London" });
  expect(eq).toHaveBeenCalledWith("user_id", "user");
  expect(neq).toHaveBeenCalledWith("time_zone", "Europe/London");
});

it("dates memory by the given zone, not Tokyo", () => {
  const lateEvening = new Date("2026-12-10T20:00:00Z");
  expect(memoryRecallDate(lateEvening, "America/New_York")).toBe("2026-12-10");
  expect(memoryRecallDate(lateEvening, "Asia/Tokyo")).toBe("2026-12-11");
});
