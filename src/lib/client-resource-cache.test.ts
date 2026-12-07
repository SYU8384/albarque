import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearClientResourceCacheForUser,
  loadClientResource,
  updateClientResource,
  readClientResource,
  invalidateClientResource
} from "./client-resource-cache";

afterEach(() => {
  clearClientResourceCacheForUser("user-a");
  clearClientResourceCacheForUser("user-b");
});

describe("client resource cache", () => {
  it("invalidates one resource and fences its old request without clearing other users or resources", async () => {
    await loadClientResource("user-a", "keep", async () => "keep");
    await loadClientResource("user-b", "review", async () => "other owner");
    let finish!: (value: string) => void;
    const old = loadClientResource("user-a", "review", () => new Promise<string>(resolve => { finish = resolve; }));
    invalidateClientResource("user-a", "review");
    await loadClientResource("user-a", "review", async () => "current");
    finish("outdated"); await old;
    expect(readClientResource("user-a", "review")).toBe("current");
    expect(readClientResource("user-a", "keep")).toBe("keep");
    expect(readClientResource("user-b", "review")).toBe("other owner");
  });
  it("deduplicates concurrent reads and keeps values isolated by user", async () => {
    const loader = vi.fn(async () => ({ packets: ["packet-1"] }));

    const [first, second] = await Promise.all([
      loadClientResource("user-a", "review", loader),
      loadClientResource("user-a", "review", loader)
    ]);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
    expect(readClientResource("user-a", "review")).toEqual(first);
    expect(readClientResource("user-b", "review")).toBeUndefined();
  });
});

it("does not repopulate a cleared user cache from an old request", async () => {
  let finish!: (value: string) => void;
  const pending = loadClientResource("user-a", "review", () => new Promise<string>(resolve => { finish = resolve; }));
  clearClientResourceCacheForUser("user-a");
  finish("old value");
  await pending;
  expect(readClientResource("user-a", "review")).toBeUndefined();
});

it("does not replace a newer request or remove its deduplication after invalidation", async () => {
  let finishOld!: (value: string) => void;
  let finishNew!: (value: string) => void;
  const old = loadClientResource("user-a", "review", () => new Promise<string>(resolve => { finishOld = resolve; }));
  clearClientResourceCacheForUser("user-a");
  const current = loadClientResource("user-a", "review", () => new Promise<string>(resolve => { finishNew = resolve; }));
  finishOld("old value");
  await old;
  const duplicateLoader = vi.fn(async () => "duplicate");
  const duplicate = loadClientResource("user-a", "review", duplicateLoader);
  expect(duplicateLoader).not.toHaveBeenCalled();
  finishNew("new value");
  expect(await current).toBe("new value");
  expect(await duplicate).toBe("new value");
  expect(readClientResource("user-a", "review")).toBe("new value");
});
it("keeps a draft mutation when an older detail refresh completes", async () => {
  await loadClientResource("user-a", "detail", async () => ({ body: "original" }));
  let finish!: (value: { body: string }) => void;
  const refresh = loadClientResource("user-a", "detail", () => new Promise<{ body: string }>(resolve => { finish = resolve; }), { force: true });
  updateClientResource<{ body: string }>("user-a", "detail", value => ({ ...value, body: "edited draft" }));
  finish({ body: "stale draft" });
  expect(await refresh).toEqual({ body: "edited draft" });
  expect(readClientResource("user-a", "detail")).toEqual({ body: "edited draft" });
  expect(readClientResource("user-b", "detail")).toBeUndefined();
});
it("a leaving subscriber cannot abort a shared request used by another reader", async () => {
  const subscriber = new AbortController(); let finish!: (value: string) => void; let transport!: AbortSignal;
  const first = loadClientResource("user-a", "shared", signal => { transport = signal; return new Promise<string>(resolve => { finish = resolve; }); }, { signal: subscriber.signal });
  const second = loadClientResource("user-a", "shared", async () => "duplicate");
  subscriber.abort(); await expect(first).rejects.toThrow();
  expect(transport.aborted).toBe(false); finish("rich message");
  await expect(second).resolves.toBe("rich message");
  expect(readClientResource("user-a", "shared")).toBe("rich message");
});
