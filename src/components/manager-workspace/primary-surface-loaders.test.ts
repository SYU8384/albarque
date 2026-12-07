import { beforeEach, expect, it, vi } from "vitest";
const loads = vi.hoisted(() => ({ inbox: vi.fn(), review: vi.fn(), workspace: vi.fn(), chat: vi.fn(), projects: vi.fn() }));
vi.mock("./InboxRouteSurface", () => { loads.inbox(); return { InboxRouteSurface: () => null }; });
vi.mock("./LegacyReviewRedirect", () => { loads.review(); return { LegacyReviewRedirect: () => null }; });
vi.mock("./route-surfaces", () => { loads.workspace(); return {}; });
vi.mock("./ChatRouteSurface", () => { loads.chat(); return { ChatRouteSurface: () => null }; });
vi.mock("./ProjectsSurface", () => { loads.projects(); return { ProjectsSurface: () => null }; });
beforeEach(() => { vi.resetModules(); Object.values(loads).forEach(mock => mock.mockReset()); });
it("prefetches Inbox independently without downloading other workspace surfaces", async () => {
  const { prefetchPrimarySurface } = await import("./primary-surface-loaders");
  prefetchPrimarySurface("/inbox?view=important");
  prefetchPrimarySurface("/inbox");
  await vi.waitFor(() => expect(loads.inbox).toHaveBeenCalledOnce());
  expect(loads.workspace).not.toHaveBeenCalled();
});
it("prefetches all review aliases and deduplicates their shared module", async () => {
  const { prefetchPrimarySurface } = await import("./primary-surface-loaders");
  ["/proposals?proposal=one", "/approvals", "/review"].forEach(prefetchPrimarySurface);
  await vi.waitFor(() => expect(loads.review).toHaveBeenCalledOnce());
  expect(loads.workspace).not.toHaveBeenCalled();
});
it("contains prefetch errors and allows another intent to retry", async () => {
  loads.chat.mockImplementationOnce(() => { throw new Error("Temporary chunk failure"); });
  const { prefetchPrimarySurface } = await import("./primary-surface-loaders");
  prefetchPrimarySurface("/manager");
  await vi.waitFor(() => expect(loads.chat).toHaveBeenCalledOnce());
  await new Promise(resolve => setTimeout(resolve, 0));
  prefetchPrimarySurface("/manager");
  await vi.waitFor(() => expect(loads.chat).toHaveBeenCalledTimes(2));
});

it("prefetches Projects on navigation intent without loading other surfaces", async () => {
  const { prefetchPrimarySurface } = await import("./primary-surface-loaders");
  prefetchPrimarySurface("/projects?view=archived");
  await vi.waitFor(() => expect(loads.projects).toHaveBeenCalledOnce());
  expect(loads.workspace).not.toHaveBeenCalled();
});
