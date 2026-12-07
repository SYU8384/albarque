import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  get: vi.fn(),
  state: vi.fn(),
  fold: vi.fn(),
  refresh: vi.fn(),
  queued: vi.fn(),
}));
vi.mock("@/lib/server/project-reply-refresh", () => ({ projectReplyRefreshQueued: mocks.queued }));

vi.mock("next/server", async importOriginal => ({ ...await importOriginal<typeof import("next/server")>(), after: mocks.after }));
vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: async () => ({ id: "user-1", email: "user@example.test" }),
  authApiErrorResponse: () => undefined,
}));
vi.mock("@/lib/server/project-correspondence", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/server/project-correspondence")>(),
  getProjectCorrespondence: mocks.get,
  linkedReplyFoldState: mocks.state,
  foldLinkedConversationReplies: mocks.fold,
}));
vi.mock("@/lib/server/project-workspace", () => ({ refreshProjectOverview: mocks.refresh }));

import { GET } from "./route";

const project = "0b8f6a3e-2c1d-4e5f-8a9b-1c2d3e4f5a6b";
const history = { emails: [{ id: "reply", fromLinkedConversation: true }], files: [], milestones: [], handoff: null, unavailableCount: 0 };
const call = (query = "") => GET(new NextRequest("http://localhost/api/projects/" + project + "/correspondence" + query), { params: Promise.resolve({ id: project }) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.get.mockResolvedValue(history);
  mocks.queued.mockResolvedValue(false);
});
const options = (locale?: string) => ({ summarizeLive: true, locale, includeAiPaused: true, deferSummaries: expect.any(Function) });

describe("GET /api/projects/[id]/correspondence", () => {
  it("summarizes live replies in the reader's locale and folds them into the project after responding", async () => {
    mocks.state.mockReturnValue("due");
    mocks.fold.mockResolvedValue("saved_with_overview");

    const response = await call("?locale=ja");

    await expect(response.json()).resolves.toEqual({ correspondence: { ...history, updating: true } });
    expect(mocks.get).toHaveBeenCalledWith("user-1", project, true, options("ja"));
    expect(mocks.fold).not.toHaveBeenCalled();
    await mocks.after.mock.calls[0][0]();
    expect(mocks.fold).toHaveBeenCalledWith("user-1", project, "ja");
    expect(mocks.refresh).toHaveBeenCalledWith("user-1", project, "ja");
  });

  it("reports a fold already running without starting another", async () => {
    mocks.state.mockReturnValue("running");
    const response = await call("?locale=en");
    await expect(response.json()).resolves.toMatchObject({ correspondence: { updating: true } });
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("does not fold without a known locale or when nothing is pending", async () => {
    mocks.state.mockReturnValue(null);
    await expect((await call("?locale=en")).json()).resolves.toEqual({ correspondence: history });
    await expect((await call("?locale=xx")).json()).resolves.toEqual({ correspondence: history });
    expect(mocks.get).toHaveBeenLastCalledWith("user-1", project, true, options(undefined));
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("responds before live summaries finish and completes them after responding", async () => {
    mocks.state.mockReturnValue(null);
    let finish!: () => void;
    const summaries = new Promise<void>(resolve => { finish = resolve; });
    mocks.get.mockImplementation(async (_user, _project, _live, input) => { input.deferSummaries(summaries); return history; });

    const response = await call("?locale=en");

    await expect(response.json()).resolves.toEqual({ correspondence: { ...history, updating: true } });
    expect(mocks.after).toHaveBeenCalledExactlyOnceWith(summaries);
    finish();
  });

  it("leaves a queued arrival to the project-replies drain instead of folding in the request", async () => {
    mocks.state.mockReturnValue("due");
    mocks.queued.mockResolvedValue(true);
    await expect((await call("?locale=en")).json()).resolves.toMatchObject({ correspondence: { updating: true } });
    expect(mocks.queued).toHaveBeenCalledWith("user-1", project);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("keeps reporting a queued refresh while this process backs off from folding", async () => {
    mocks.state.mockReturnValue(null);
    mocks.queued.mockResolvedValue(true);
    await expect((await call("?locale=en")).json()).resolves.toMatchObject({ correspondence: { updating: true } });
    mocks.get.mockResolvedValue({ ...history, emails: [{ id: "saved" }] });
    await expect((await call("?locale=en")).json()).resolves.toEqual({ correspondence: { ...history, emails: [{ id: "saved" }] } });
    expect(mocks.queued).toHaveBeenCalledOnce();
  });

  it("skips the overview reassessment when the fold fails or the project has no saved overview", async () => {
    mocks.state.mockReturnValue("due");
    mocks.fold.mockRejectedValueOnce(new Error("model unavailable")).mockResolvedValueOnce("saved");
    await call("?locale=en");
    await call("?locale=en");
    for (const [task] of mocks.after.mock.calls) await task();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});

describe("GET /api/projects/[id]/correspondence with AI-off replies", () => {
  it("shows them without reporting an update or checking the refresh queue", async () => {
    const paused = { ...history, emails: [{ id: "reply", fromLinkedConversation: true, aiPaused: true }] };
    mocks.get.mockResolvedValue(paused);
    mocks.state.mockReturnValue(null);
    await expect((await call("?locale=en")).json()).resolves.toEqual({ correspondence: paused });
    expect(mocks.queued).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });
});
