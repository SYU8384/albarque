import { beforeEach, describe, expect, it, vi } from "vitest";

const redirectMock = vi.hoisted(() =>
  vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  })
);

const mocks = vi.hoisted(() => ({
  requireAuthenticatedUser: vi.fn(),
  LoginClient: vi.fn(() => null)
}));

vi.mock("next/navigation", () => ({
  redirect: redirectMock
}));

vi.mock("@/lib/server/supabase-server", () => ({
  requireAuthenticatedUser: mocks.requireAuthenticatedUser
}));

vi.mock("./login-client", () => ({
  LoginClient: mocks.LoginClient
}));

async function loadLoginPage() {
  const page = await import("./page");
  return page.default;
}

describe("login page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the login client for unauthenticated visitors", async () => {
    mocks.requireAuthenticatedUser.mockRejectedValue(new Error("Auth required."));
    const LoginPage = await loadLoginPage();

    const result = await LoginPage({ searchParams: Promise.resolve({}) });

    expect(redirectMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ type: mocks.LoginClient });
  });

  it("redirects authenticated users to /", async () => {
    mocks.requireAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const LoginPage = await loadLoginPage();

    await expect(LoginPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT:/");
    expect(mocks.LoginClient).not.toHaveBeenCalled();
  });

  it("rejects protocol-relative, backslash and external post-login redirects", async () => {
    mocks.requireAuthenticatedUser.mockResolvedValue({ id: "user-1" });
    const LoginPage = await loadLoginPage();

    for (const next of ["//evil.example", "/\\evil.example", "https://evil.example/"]) {
      await expect(LoginPage({ searchParams: Promise.resolve({ next }) }))
        .rejects.toThrow("NEXT_REDIRECT:");
      expect(redirectMock).toHaveBeenLastCalledWith("/");
    }
  });

  it("does not pass an unsafe next path to the client redirect", async () => {
    mocks.requireAuthenticatedUser.mockRejectedValue(new Error("Auth required."));
    const LoginPage = await loadLoginPage();

    const result = await LoginPage({ searchParams: Promise.resolve({ next: "/\\evil.example" }) });

    expect(result).toMatchObject({ type: mocks.LoginClient, props: { nextPath: null } });
  });

  it("preserves invite redemption parameters", async () => {
    const LoginPage = await loadLoginPage();

    await expect(
      LoginPage({
        searchParams: Promise.resolve({ invite: "invite_token", email: "Invited+Test@Example.com" })
      })
    ).rejects.toThrow("NEXT_REDIRECT:/today?invite=invite_token&email=Invited%2BTest%40Example.com");
    expect(mocks.requireAuthenticatedUser).not.toHaveBeenCalled();
  });
});
