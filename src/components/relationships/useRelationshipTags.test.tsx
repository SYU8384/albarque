import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { clearClientResourceCacheForUser } from "@/lib/client-resource-cache";
import { notifyRelationshipTagsChanged, useRelationshipTags } from "./useRelationshipTags";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); for (const user of ["owner", "other"]) clearClientResourceCacheForUser(user); });

it("refreshes once per mutation and ignores older reads that arrive last", async () => {
  const resolve: Array<(value: Response) => void> = [];
  const fetcher = vi.fn(() => new Promise<Response>(r => resolve.push(r)));
  vi.stubGlobal("fetch", fetcher);
  const { result } = renderHook(() => useRelationshipTags("owner"));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  act(() => notifyRelationshipTagsChanged());
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  await act(async () => resolve[1](Response.json({ tags: [{ id: "new", name: "Current" }], suggestions: [] })));
  await act(async () => resolve[0](Response.json({ tags: [{ id: "old", name: "Outdated" }], suggestions: [{ id: "removed" }] })));
  expect(result.current.tags[0].id).toBe("new");
  expect(result.current.suggestions).toEqual([]);
});
it("does not publish another account's in-flight result after an owner switch", async () => {
  let old!: (value: Response) => void;
  vi.stubGlobal("fetch", vi.fn().mockImplementationOnce(() => new Promise<Response>(r => { old = r; })).mockResolvedValue(Response.json({ tags: [], suggestions: [] })));
  const { result, rerender } = renderHook(({ user }) => useRelationshipTags(user), { initialProps: { user: "owner" } });
  rerender({ user: "other" });
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => old(Response.json({ tags: [{ id: "private" }], suggestions: [] })));
  expect(result.current.tags).toEqual([]);
});
