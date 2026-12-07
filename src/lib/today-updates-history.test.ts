import { expect, it, vi } from "vitest";
import type { ChatMessage } from "./types";
import { loadTodayUpdatesHistory } from "./today-updates-history";

const now = new Date(2026, 10, 9, 12);
const message = (id: string, day: number, hour = 0) => ({ id, role: "assistant", body: id,
  createdAt: new Date(2026, 10, day, hour).toISOString() }) as ChatMessage;
const page = (messages: ChatMessage[], nextCursor: string | null = null) => ({ messages, nextCursor, conversationId: "updates", readAt: "1970-01-01" });
it("publishes the filtered first page before waiting for older activity", async () => {
  const first = message("new", 9);
  const older = { ...message("unfinished", 8), updateFinding: { importance: { category: "personal_request" } } } as ChatMessage;
  let finishHistory!: (value: ReturnType<typeof page>) => void;
  const pending = new Promise<ReturnType<typeof page>>(resolve => { finishHistory = resolve; });
  const load = vi.fn().mockResolvedValueOnce(page([first, message("tomorrow", 10)], "older"))
    .mockReturnValueOnce(pending);
  const onFirstPage = vi.fn();
  const result = loadTodayUpdatesHistory(load, now, true, onFirstPage);
  await Promise.resolve();

  expect(onFirstPage).toHaveBeenCalledExactlyOnceWith(page([first], "older"));
  expect(load).toHaveBeenLastCalledWith("older");
  finishHistory(page([older]));
  expect((await result).messages).toEqual([first, older]);
});

it("loads beyond fifty entries, deduplicates page overlaps and stops at local midnight", async () => {
  const today = Array.from({ length: 50 }, (_, i) => message(String(i), 9, 10));
  const load = vi.fn().mockResolvedValueOnce(page(today, "next"))
    .mockResolvedValueOnce(page([today[49], message("midnight", 9), message("yesterday", 8, 23)], "older"));
  const result = await loadTodayUpdatesHistory(load, now);
  expect(result.messages).toHaveLength(51);
  expect(result.messages.at(-1)?.id).toBe("midnight");
  expect(load).toHaveBeenCalledTimes(2);
  expect(load).toHaveBeenLastCalledWith("next");
});
it("excludes tomorrow and invalid dates, and handles an empty day", async () => {
  const load = vi.fn().mockResolvedValue(page([message("tomorrow", 10), { ...message("invalid", 9), createdAt: "invalid" }, message("yesterday", 8)], "older"));
  expect((await loadTodayUpdatesHistory(load, now)).messages).toEqual([]);
  expect(load).toHaveBeenCalledTimes(1);
  expect((await loadTodayUpdatesHistory(async () => page([]), now)).messages).toEqual([]);
});
it("surfaces page failures and nonadvancing cursors instead of silently returning a partial day", async () => {
  const load = vi.fn().mockResolvedValueOnce(page([message("today", 9)], "next")).mockRejectedValueOnce(new Error("offline"));
  await expect(loadTodayUpdatesHistory(load, now)).rejects.toThrow("offline");
  await expect(loadTodayUpdatesHistory(async () => page([message("today", 9)], "same"), now)).rejects.toThrow("did not advance");
});

it("loads earlier unfinished structured actions beyond midnight without retaining older FYI",async()=>{
 const pending={...message("conflict",1),updateFinding:{calendarComparison:{kind:"color"}}} as ChatMessage;
 const load=vi.fn().mockResolvedValueOnce(page([message("today",9),message("old-fyi",8)],"next"))
  .mockResolvedValueOnce(page([pending,message("older-fyi",1)]));
 const result=await loadTodayUpdatesHistory(load,now,true);
 expect(result.messages.map(item=>item.id)).toEqual(["today","conflict"]);
 expect(load).toHaveBeenCalledTimes(2);
});

it("loads older personal-request findings so current action state can decide retention",async()=>{
 const pending={...message("personal",7),updateFinding:{importance:{category:"personal_request"}}} as ChatMessage;
 expect((await loadTodayUpdatesHistory(async()=>page([pending]),now,true)).messages).toEqual([pending]);
});
