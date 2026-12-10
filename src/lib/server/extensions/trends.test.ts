// @vitest-environment node
import { describe, expect, it } from "vitest";
import { diaryExtension } from "@/lib/extensions/bundled/diary";
import { addDays } from "@/lib/extensions/records";
import { computeTrends, moodScores, weekdayOf, type TrendDay } from "./trends";

const TODAY = "2026-12-10"; // a Thursday

describe("diary trends", () => {
  const mood = diaryExtension.collections[0].fields.find((f) => f.name === "mood");

  it("scores the first mood option 5 and the last 1", () => {
    expect([...moodScores(mood)]).toEqual([["great", 5], ["good", 4], ["okay", 3], ["low", 2], ["bad", 1]]);
    expect(weekdayOf("2026-12-07")).toBe(0);
    expect(weekdayOf("2026-12-13")).toBe(6);
  });

  it("averages mood and energy by week, over 12 Monday-based weeks ending this week", () => {
    const days: TrendDay[] = [
      { date: "2026-12-07", mood: 5, energy: 4 }, { date: "2026-12-08", mood: 3, energy: null }, { date: "2026-11-30", mood: 2, energy: 2 },
      { date: "2026-08-01", mood: 1, energy: 1 },
    ];
    const t = computeTrends(days, TODAY);
    expect(t.weeks).toHaveLength(12);
    expect(t.weeks.at(-1)).toEqual({ start: "2026-12-07", mood: 4, energy: 4, days: 2 });
    expect(t.weeks.at(-2)).toEqual({ start: "2026-11-30", mood: 2, energy: 2, days: 1 });
    expect(t.from).toBe("2026-09-21");
    expect(t.weeks.reduce((n, w) => n + w.days, 0)).toBe(3);
    expect(t.written).toEqual({ thisMonth: 2, daysInMonth: 31 });
    expect(t.insights).toEqual([]);
  });

  it("notes busy days, weekdays and energy only with enough days on each side", () => {
    const days: TrendDay[] = [];
    const busy = new Map<string, number>();
    for (let i = 0; i < 70; i++) {
      const date = addDays(TODAY, -i);
      const monday = weekdayOf(date) === 0, friday = weekdayOf(date) === 4;
      const isBusy = i % 2 === 0;
      if (isBusy) busy.set(date, 5);
      days.push({ date, mood: monday ? 2 : friday ? 5 : isBusy ? 3 : 4, energy: isBusy ? 2 : 4 });
    }
    const t = computeTrends(days, TODAY, busy);
    const kinds = t.insights.map((i) => i.kind);
    expect(kinds).toContain("busy");
    expect(kinds).toContain("weekday");
    expect(t.insights.find((i) => i.kind === "weekday")).toMatchObject({ best: 4, worst: 0 });
    expect(computeTrends(days.slice(0, 5), TODAY, busy).insights).toEqual([]);
  });
});
