import { afterEach, expect, it, vi } from "vitest";
import { createHttpTransport } from "@/lib/product-transport/http";
import { loadInboxCategorySettings } from "../inbox-cache";
import { inboxChipStorageKey, startInboxPreferences, takeInboxPreferences, waitForInboxFirstPage } from "./inbox-startup";

/** The product transport the Inbox caches read through: the HTTP adapter, so the existing request stubs still apply. */
const apis = createHttpTransport("test-owner");

vi.mock("../inbox-cache", () => ({ loadInboxCategorySettings: vi.fn(async () => []) }));

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("uses the same preference request when the Inbox mounts after signed-in startup", async () => {
  const fetchMock = vi.fn(async () => Response.json({ ownerId: "owner", filters: ["q:important"] }));
  vi.stubGlobal("fetch", fetchMock);
  const dispose = startInboxPreferences(apis, "owner", new URLSearchParams());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const request = takeInboxPreferences(apis, "owner");
  expect(request.includesFirstPage).toBe(true);
  expect(await request.result).toMatchObject({ filters: ["q:important"] });
  expect(loadInboxCategorySettings).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  dispose?.();
});

it("starts category migration alongside standalone preferences for a search link", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ filters: [] })));
  const dispose = startInboxPreferences(apis, "owner", new URLSearchParams("q=meeting"));
  expect(loadInboxCategorySettings).toHaveBeenCalledWith(apis, "owner");
  const request = takeInboxPreferences(apis, "owner");
  expect(request.includesFirstPage).toBe(false);
  await request.result;
  dispose?.();
});

it("leaves explicit URL filters and saved browser filters in control", () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  expect(startInboxPreferences(apis, "owner", new URLSearchParams("workflow=waiting"))).toBeUndefined();
  expect(startInboxPreferences(apis, "owner", new URLSearchParams("accountId=mailbox"))).toBeUndefined();
  window.localStorage.setItem(inboxChipStorageKey("owner", ""), JSON.stringify({ statuses: [], categories: [] }));
  expect(startInboxPreferences(apis, "owner", new URLSearchParams())).toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("retries preferences without using a different account's preloaded response", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ ownerId: "previous", filters: ["q:trash"] }))
    .mockResolvedValueOnce(Response.json({ filters: ["q:important"] }));
  vi.stubGlobal("fetch", fetchMock);
  const dispose = startInboxPreferences(apis, "owner", new URLSearchParams());
  expect(await takeInboxPreferences(apis, "owner").result).toEqual({ filters: ["q:important"] });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  dispose?.();
});

it("gives only a matching first-page request a bounded head start", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
  const dispose = startInboxPreferences(apis, "owner", new URLSearchParams());
  try {
    expect(waitForInboxFirstPage("other")).toBeUndefined();
    const settled = vi.fn();
    void waitForInboxFirstPage("owner")?.then(settled);
    await vi.advanceTimersByTimeAsync(2499);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledOnce();
  } finally {
    dispose?.();
    vi.useRealTimers();
  }
});
