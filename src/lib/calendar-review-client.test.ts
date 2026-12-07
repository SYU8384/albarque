import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  announceCalendarReviewDecision, CalendarReviewError, createHttpCalendarReview,
  type PreparedMerge,
} from "./calendar-review-client";
import { contextualReviewChangedEvent } from "./contextual-review-events";

const id = "10000000-0000-4000-8000-000000000001";
const route = "/api/manager/updates/calendar-review?id=" + id;
const colorReview = { comparison: { kind: "color", events: [{ id: "e1" }] }, revision: "r1", dismissed: false };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const adapter = createHttpCalendarReview();
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => { fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher); });
afterEach(() => { vi.unstubAllGlobals(); });
const sent = () => { const [url, init] = fetcher.mock.calls.at(-1)!; return { url: String(url), init: init as RequestInit, body: init?.body ? JSON.parse(String(init.body)) : undefined }; };

describe("loading a color review", () => {
  it("reads the finding fresh and returns it", async () => {
    fetcher.mockResolvedValue(reply(colorReview));
    const signal = new AbortController().signal;
    expect(await adapter.loadColor(id, signal)).toEqual(colorReview);
    expect(sent()).toMatchObject({ url: route, init: { cache: "no-store", signal } });
    expect(sent().init.method).toBeUndefined();
  });

  it("encodes the finding id", async () => {
    fetcher.mockResolvedValue(reply(colorReview));
    await adapter.loadColor("a b&c");
    expect(sent().url).toBe("/api/manager/updates/calendar-review?id=a%20b%26c");
  });

  it("rejects an unavailable review and anything that is not a color review", async () => {
    fetcher.mockResolvedValueOnce(reply({ error: "down" }, 502));
    await expect(adapter.loadColor(id)).rejects.toBeInstanceOf(CalendarReviewError);
    fetcher.mockResolvedValueOnce(reply({ ...colorReview, comparison: { kind: "overlap", events: [] } }));
    await expect(adapter.loadColor(id)).rejects.toBeInstanceOf(CalendarReviewError);
  });
});

describe("deciding a color", () => {
  it.each(["color_applied", "color_kept"] as const)("sends the reviewed revision and returns %s", async status => {
    fetcher.mockResolvedValue(reply({ status }));
    expect(await adapter.decideColor(id, status === "color_applied" ? "apply_color" : "keep_color", "r1")).toBe(status);
    expect(sent()).toMatchObject({ url: route, body: { action: status === "color_applied" ? "apply_color" : "keep_color", revision: "r1" } });
    expect(sent().init.method).toBe("POST");
  });

  it("does not count an unrecognised status or a failed response as a decision", async () => {
    fetcher.mockResolvedValueOnce(reply({ status: "running" }));
    await expect(adapter.decideColor(id, "apply_color", "r1")).rejects.toBeInstanceOf(CalendarReviewError);
    fetcher.mockResolvedValueOnce(reply({ status: "color_applied" }, 409));
    await expect(adapter.decideColor(id, "apply_color", "r1")).rejects.toBeInstanceOf(CalendarReviewError);
  });

  it("does not retry a lost response", async () => {
    fetcher.mockRejectedValue(new Error("network"));
    await expect(adapter.decideColor(id, "apply_color", "r1")).rejects.toThrow("network");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("preparing a combined event", () => {
  const prepared = { ...colorReview, comparison: { kind: "overlap", events: [] }, preview: { retainedId: "e1" }, previewKey: "k", previewRevision: "p1" };

  it("asks in the User's language and returns the preview to review", async () => {
    fetcher.mockResolvedValue(reply(prepared));
    const result = await adapter.prepareMerge(id, "ja");
    expect(sent().body).toEqual({ action: "prepare", locale: "ja" });
    expect(result).toEqual({ review: prepared });
  });

  it("reports a concern that is already resolved", async () => {
    fetcher.mockResolvedValue(reply({ ...colorReview, resolution: "resolved", dismissed: true }));
    expect(await adapter.prepareMerge(id, "en")).toEqual({ resolution: "resolved" });
  });

  it("rejects a failure and a reply with no preview to review", async () => {
    fetcher.mockResolvedValueOnce(reply({ error: "no" }, 500));
    await expect(adapter.prepareMerge(id, "en")).rejects.toBeInstanceOf(CalendarReviewError);
    fetcher.mockResolvedValueOnce(reply(colorReview));
    await expect(adapter.prepareMerge(id, "en")).rejects.toBeInstanceOf(CalendarReviewError);
  });
});

describe("deciding a combined event", () => {
  const review = { revision: "r1", preview: { retainedId: "e1" }, previewKey: "k", previewRevision: "p1" } as unknown as PreparedMerge;

  it("sends the reviewed preview and its tokens with the decision", async () => {
    fetcher.mockResolvedValue(reply({ status: "completed" }));
    expect(await adapter.decideMerge(id, "apply", review)).toEqual({ status: "completed" });
    expect(sent().body).toEqual({ action: "apply", revision: "r1", retainedId: "e1", applyColor: false,
      acknowledgeReminders: true, previewKey: "k", previewRevision: "p1" });
  });

  it("says when the review moved on, and when the result cannot be confirmed", async () => {
    fetcher.mockResolvedValueOnce(reply({ error: "changed" }, 409));
    await expect(adapter.decideMerge(id, "apply", review)).rejects.toMatchObject({ kind: "changed", message: "changed" });
    fetcher.mockResolvedValueOnce(reply({ error: "boom" }, 500));
    await expect(adapter.decideMerge(id, "keep_both", review)).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("hands back a status it does not recognise for the caller to treat as unconfirmed", async () => {
    fetcher.mockResolvedValue(reply({ status: "partial", message: "One copy remains." }));
    expect(await adapter.decideMerge(id, "apply", review)).toEqual({ status: "partial", message: "One copy remains." });
  });
});

it("announces a decision to Updates, Today and open reviews", () => {
  const updates = vi.fn(), review = vi.fn();
  window.addEventListener("albarque:updates-changed", updates);
  window.addEventListener(contextualReviewChangedEvent, review);
  try {
    announceCalendarReviewDecision();
    expect(updates).toHaveBeenCalledTimes(1);
    expect(review).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener("albarque:updates-changed", updates);
    window.removeEventListener(contextualReviewChangedEvent, review);
  }
});
