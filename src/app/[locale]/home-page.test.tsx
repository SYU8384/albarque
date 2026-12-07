import { beforeEach, describe, expect, it, vi } from "vitest";

const redirectMock = vi.hoisted(() =>
  vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  })
);

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  requireAuthenticatedUser: vi.fn(),
  getWorkspaceForUser: vi.fn(),
  getWorkspaceStartupDestinationForUser: vi.fn(),
  LandingPage: vi.fn(() => null)
}));

vi.mock("next/navigation", () => ({
  redirect: redirectMock
}));

vi.mock("next/headers", () => ({
  headers: mocks.headers
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: mocks.requireAuthenticatedUser
}));

vi.mock("@/lib/server/workspace-store", () => ({
  getWorkspaceForUser: mocks.getWorkspaceForUser,
  getWorkspaceStartupDestinationForUser: mocks.getWorkspaceStartupDestinationForUser
}));

vi.mock("@/components/landing/landing-page", () => ({
  LandingPage: mocks.LandingPage
}));

async function loadHome() {
  const page = await import("./page");
  return page.default;
}

describe("locale home page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.headers.mockResolvedValue(new Headers());
  });

  it("renders the landing page for unauthenticated visitors", async () => {
    mocks.requireAuthenticatedUser.mockRejectedValue(new Error("Auth required."));
    const Home = await loadHome();

    const result = await Home({ searchParams: Promise.resolve({}) });

    expect(redirectMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ type: mocks.LandingPage });
  });

  it("redirects authenticated users with a default startup destination to /inbox", async () => {
    mocks.requireAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mocks.getWorkspaceStartupDestinationForUser.mockResolvedValue({ startupDestination: "inbox" });
    const Home = await loadHome();

    await expect(Home({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT:/inbox");
    expect(mocks.LandingPage).not.toHaveBeenCalled();
    expect(mocks.getWorkspaceForUser).not.toHaveBeenCalled();
    expect(mocks.getWorkspaceStartupDestinationForUser).toHaveBeenCalledWith("user-1");
  });

  it("keeps the TWA versionCode through the authenticated startup redirect", async () => {
    mocks.requireAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mocks.getWorkspaceStartupDestinationForUser.mockResolvedValue({ startupDestination: "inbox" });
    const Home = await loadHome();

    await expect(Home({ searchParams: Promise.resolve({ albarque_vc: "28" }) })).rejects.toThrow(
      "NEXT_REDIRECT:/inbox?albarque_vc=28"
    );
  });

  it("does not forward malformed TWA versionCode values", async () => {
    mocks.requireAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mocks.getWorkspaceStartupDestinationForUser.mockResolvedValue({ startupDestination: "inbox" });
    const Home = await loadHome();

    await expect(Home({ searchParams: Promise.resolve({ albarque_vc: ["28", "29"] }) })).rejects.toThrow(
      "NEXT_REDIRECT:/inbox"
    );
  });

  it("redirects authenticated users with a manager startup destination to /manager", async () => {
    mocks.requireAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mocks.getWorkspaceStartupDestinationForUser.mockResolvedValue({ startupDestination: "manager" });
    const Home = await loadHome();

    await expect(Home({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT:/manager");
    expect(mocks.LandingPage).not.toHaveBeenCalled();
    expect(mocks.getWorkspaceForUser).not.toHaveBeenCalled();
    expect(mocks.getWorkspaceStartupDestinationForUser).toHaveBeenCalledWith("user-1");
  });

  it.each([["today", "/today"], ["briefing", "/updates"], ["last_visited", "/manager"]] as const)(
    "opens the current destination for the saved %s value",
    async (startupDestination, target) => {
      mocks.requireAuthenticatedUser.mockResolvedValue({ id: "owner" });
      mocks.getWorkspaceStartupDestinationForUser.mockResolvedValue({ startupDestination, startupRoutineId: "briefing" });
      const Home = await loadHome();

      await expect(Home({ searchParams: Promise.resolve({}) })).rejects.toThrow(
        new Error("NEXT_REDIRECT:" + target)
      );
    }
  );

  it("falls back to /inbox when the workspace lookup fails", async () => {
    mocks.requireAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    mocks.getWorkspaceStartupDestinationForUser.mockRejectedValue(new Error("workspace store unavailable"));
    const Home = await loadHome();

    await expect(Home({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT:/inbox");
    expect(mocks.LandingPage).not.toHaveBeenCalled();
    expect(mocks.getWorkspaceForUser).not.toHaveBeenCalled();
    expect(mocks.getWorkspaceStartupDestinationForUser).toHaveBeenCalledWith("user-1");
  });

  it("keeps the public host on the landing page without reading an existing app session", async () => {
    mocks.headers.mockResolvedValue(new Headers({ host: "www.albarque.com" }));
    const Home = await loadHome();

    const result = await Home({ searchParams: Promise.resolve({}) });

    expect(result).toMatchObject({ type: mocks.LandingPage });
    expect(mocks.requireAuthenticatedUser).not.toHaveBeenCalled();
  });

  it("sends unauthenticated app-host visitors to app sign-in", async () => {
    mocks.headers.mockResolvedValue(new Headers({ host: "app.albarque.com" }));
    mocks.requireAuthenticatedUser.mockRejectedValue(new Error("Auth required."));
    const Home = await loadHome();

    await expect(Home({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT:/login");
  });
});
