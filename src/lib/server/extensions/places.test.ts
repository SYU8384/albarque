import { describe, expect, it, vi } from "vitest";
import { diaryExtension } from "@/lib/extensions/bundled/diary";
import type { RecordData } from "@/lib/extensions/records";
import type { ExtensionContext } from "./runtime";
import type { StoredRecord } from "./store";
import { geocode, hidePlace, lookUpPlaces, pinsOf, placeKey, waitingPlaces } from "./places";

const record = (id: string, data: RecordData): StoredRecord => ({ id, collection: "mentions", data, source: null, createdAt: "", updatedAt: "" });
const deps = (answers: Record<string, unknown[]>) => ({
  version: "test",
  wait: vi.fn(async () => undefined),
  fetch: vi.fn(async (url: URL) => new Response(JSON.stringify(answers[url.searchParams.get("q") ?? ""] ?? []), { status: 200 })) as unknown as typeof fetch,
});

function context(mentions: StoredRecord[]) {
  const updates: [string, RecordData][] = [];
  const records = {
    list: async () => mentions,
    update: async (_c: string, id: string, patch: RecordData) => {
      updates.push([id, patch]);
      const m = mentions.find((x) => x.id === id)!;
      m.data = { ...m.data, ...patch };
      return m;
    },
  };
  return { ctx: { manifest: diaryExtension, records } as unknown as ExtensionContext, updates };
}

describe("diary places", () => {
  it("treats spellings that differ only in case, spaces or end punctuation as one place", () => {
    expect(placeKey("  Kamakura. ")).toBe(placeKey("kamakura"));
    expect(placeKey("「鎌倉」")).toBe("鎌倉");
  });

  it("pins found places once, with every shown entry that mentions them", () => {
    const mentions = [
      record("m1", { kind: "place", label: "Kamakura", entry: "e1", geo: "found", lat: 35.3, lon: 139.5 }),
      record("m2", { kind: "place", label: "kamakura", entry: "e2", geo: "found", lat: 35.3, lon: 139.5 }),
      record("m3", { kind: "place", label: "Kamakura", entry: "gone", geo: "found", lat: 35.3, lon: 139.5 }),
      record("m4", { kind: "place", label: "Somewhere", entry: "e1", geo: "none" }),
      record("m5", { kind: "person", label: "Ken", entry: "e1" }),
    ];
    expect(pinsOf(mentions, new Set(["e1", "e2"]))).toEqual([{ key: "kamakura", label: "Kamakura", lat: 35.3, lon: 139.5, entries: ["e1", "e2"] }]);
  });

  it("asks Nominatim with the place name only, and reads its answer", async () => {
    const d = deps({ Kamakura: [{ lat: "35.319225", lon: "139.546687" }] });
    expect(await geocode("Kamakura", "ja", d)).toEqual({ lat: 35.31923, lon: 139.54669 });
    const url = (d.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as URL;
    expect(url.origin + url.pathname).toBe("https://nominatim.openstreetmap.org/search");
    expect(url.searchParams.get("q")).toBe("Kamakura");
    expect(url.searchParams.get("accept-language")).toBe("ja");
    expect(await geocode("Nowhere at all", "en", d)).toBeNull();
  });

  it("looks each name up once, a second apart, and keeps the answer on every mention of it", async () => {
    const mentions = [
      record("m1", { kind: "place", label: "Kamakura", entry: "e1" }),
      record("m2", { kind: "place", label: "kamakura ", entry: "e2" }),
      record("m3", { kind: "place", label: "The bakery by the beach", entry: "e2" }),
      record("m4", { kind: "place", label: "Kyoto", entry: "e3", geo: "found", lat: 35, lon: 135 }),
    ];
    const { ctx, updates } = context(mentions);
    const d = deps({ Kamakura: [{ lat: "35.3", lon: "139.5" }] });
    expect(await lookUpPlaces(ctx, "en", d)).toEqual({ looked: 2, waiting: 0 });
    expect((d.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
    expect(d.wait).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([["m1", { geo: "found", lat: 35.3, lon: 139.5 }], ["m2", { geo: "found", lat: 35.3, lon: 139.5 }], ["m3", { geo: "none" }]]);
    expect(waitingPlaces(mentions).size).toBe(0);
  });

  it("takes a pin off for every spelling of the name", async () => {
    const mentions = [record("m1", { kind: "place", label: "Kamakura", entry: "e1", geo: "found", lat: 1, lon: 1 }), record("m2", { kind: "place", label: "KAMAKURA", entry: "e2", geo: "found", lat: 1, lon: 1 })];
    const { ctx } = context(mentions);
    expect(await hidePlace(ctx, placeKey("Kamakura"))).toBe(2);
    expect(mentions.every((m) => m.data.geo === "hidden")).toBe(true);
  });
});
