import React from "react";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthSessionGate } from "./auth-gate";
import { useAuthSession } from "./auth-session-context";
import { LOCAL_USER_EMAIL, LOCAL_USER_ID } from "@/lib/local-user";
import { renderWithIntl } from "../../../tests/utils/renderWithIntl";

const getUser = vi.fn();
const onAuthStateChange = vi.fn();
const signInWithPassword = vi.fn();
const signOut = vi.fn();
const updateUser = vi.fn();
const resetPasswordForEmail = vi.fn();
const { createSupabaseBrowserClient } = vi.hoisted(() => ({
  createSupabaseBrowserClient: vi.fn()
}));

vi.mock("@/lib/supabase-browser", () => ({
  createSupabaseBrowserClient
}));

function PasswordChangeConsumer() {
  const { changePassword } = useAuthSession();
  return (
    <button onClick={() => void changePassword({ currentPassword: "current-password", newPassword: "new-password" }).catch(() => undefined)}>
      Change password
    </button>
  );
}

describe("AuthSessionGate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.pushState({}, "", "/en");
    getUser.mockResolvedValue({ data: { user: null } });
    onAuthStateChange.mockReturnValue({
      data: {
        subscription: {
          unsubscribe: vi.fn()
        }
      }
    });
    signInWithPassword.mockResolvedValue({ error: null });
    signOut.mockResolvedValue(undefined);
    updateUser.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
    resetPasswordForEmail.mockResolvedValue({ error: null });
    createSupabaseBrowserClient.mockReturnValue({
      auth: {
        getUser,
        onAuthStateChange,
        resetPasswordForEmail,
        signInWithPassword,
        signOut,
        updateUser
      }
    });
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("clears Studio recovery on sign-out and isolates account switches", async () => {
    sessionStorage.setItem("om-studio:first:draft", "private first draft");
    sessionStorage.setItem("om-studio:second:draft", "private second draft");
    sessionStorage.setItem("unrelated", "keep");
    renderWithIntl(<AuthSessionGate>{() => null}</AuthSessionGate>, { locale: "en" });
    await waitFor(() => expect(onAuthStateChange).toHaveBeenCalled());
    const changed = onAuthStateChange.mock.calls[0][0];
    await act(async () => changed("SIGNED_IN", {user:{id:"second"}}));
    expect(sessionStorage.getItem("om-studio:first:draft")).toBeNull();
    expect(sessionStorage.getItem("om-studio:second:draft")).toBe("private second draft");
    await act(async () => changed("SIGNED_OUT", null));
    expect(sessionStorage.getItem("om-studio:second:draft")).toBeNull();
    expect(sessionStorage.getItem("unrelated")).toBe("keep");
  });

  it("shows an actionable sign-in state when the initial session check never settles", async () => {
    vi.useFakeTimers();
    getUser.mockImplementation(() => new Promise(() => undefined));

    renderWithIntl(<AuthSessionGate>{() => null}</AuthSessionGate>, { locale: "en" });

    expect(screen.getByText("Checking your session...")).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(screen.getByRole("heading", { name: "Sign in to your workspace" })).toBeInTheDocument();
    expect(screen.getByText("Checking your session took too long. Retry to continue.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("rechecks the session when the user retries after a timeout", async () => {
    vi.useFakeTimers();
    getUser.mockImplementationOnce(() => new Promise(() => undefined));

    renderWithIntl(<AuthSessionGate>{() => null}</AuthSessionGate>, { locale: "en" });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    await act(async () => {
      screen.getByRole("button", { name: "Retry" }).click();
      await Promise.resolve();
    });

    expect(getUser).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("keeps the primary auth action disabled until credentials are complete", async () => {
    renderWithIntl(<AuthSessionGate>{() => null}</AuthSessionGate>, { locale: "en" });

    await waitFor(() => expect(screen.getByRole("heading", { name: "Sign in to your workspace" })).toBeInTheDocument());

    const action = screen.getByRole("button", { name: "Sign in" });
    expect(action).toBeDisabled();

    await userEvent.type(screen.getByLabelText("Email"), "user@example.com");
    await userEvent.type(screen.getByLabelText("Password"), "short");
    expect(action).toBeDisabled();

    await userEvent.type(screen.getByLabelText("Password"), "123");
    expect(action).toBeEnabled();
  });

  it("defaults to remembering sign-in but uses a temporary client when disabled", async () => {
    const user = userEvent.setup();
    renderWithIntl(<AuthSessionGate>{() => null}</AuthSessionGate>, { locale: "en" });

    await waitFor(() => expect(screen.getByRole("heading", { name: "Sign in to your workspace" })).toBeInTheDocument());
    const rememberMe = screen.getByRole("checkbox", { name: "Keep me signed in on this device" });
    expect(rememberMe).toBeChecked();

    await user.click(rememberMe);
    await user.type(screen.getByLabelText("Email"), "user@example.com");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() =>
      expect(createSupabaseBrowserClient).toHaveBeenLastCalledWith({ persistSession: false })
    );
  });

  it("lets users reveal and hide the password without changing its value", async () => {
    const user = userEvent.setup();
    renderWithIntl(<AuthSessionGate>{() => null}</AuthSessionGate>, { locale: "en" });

    await waitFor(() => expect(screen.getByRole("heading", { name: "Sign in to your workspace" })).toBeInTheDocument());
    const passwordField = screen.getByLabelText("Password");
    await user.type(passwordField, "password123");

    expect(passwordField).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(passwordField).toHaveAttribute("type", "text");
    expect(passwordField).toHaveValue("password123");

    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(passwordField).toHaveAttribute("type", "password");
  });

  it("redeems invite URLs before signing in", async () => {
    const inviteToken = "abcdefghijklmnopqrstuvwxyzABCDEFGH123456789";
    window.history.pushState({}, "", `/en?invite=${inviteToken}&email=Invited%40Example.com`);
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    renderWithIntl(<AuthSessionGate>{() => null}</AuthSessionGate>, { locale: "en" });

    await waitFor(() => expect(screen.getByRole("heading", { name: /Redeem .* invite/i })).toBeInTheDocument());
    expect(screen.getByLabelText("Email")).toHaveValue("Invited@Example.com");
    expect(screen.queryByRole("checkbox", { name: "Keep me signed in on this device" })).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Password"), "password123");
    await userEvent.click(screen.getByRole("button", { name: "Redeem invite" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/sign-up",
      expect.objectContaining({
        method: "POST"
      })
    ));
    const requestInit = fetchMock.mock.calls[0]?.[1] as unknown as RequestInit;
    expect(JSON.parse(String(requestInit.body))).toEqual({
      email: "Invited@Example.com",
      password: "password123",
      inviteToken
    });
    await waitFor(() =>
      expect(signInWithPassword).toHaveBeenCalledWith({
        email: "Invited@Example.com",
        password: "password123"
      })
    );
  });

  it("changes the password through the persistent active client", async () => {
    const user = userEvent.setup();
    getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    renderWithIntl(<AuthSessionGate>{() => <PasswordChangeConsumer />}</AuthSessionGate>, { locale: "en" });

    await user.click(await screen.findByRole("button", { name: "Change password" }));

    await waitFor(() => expect(updateUser).toHaveBeenCalledWith({
      current_password: "current-password",
      password: "new-password"
    }));
    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ scope: "others" }));
  });

  it("does not revoke other sessions when the password update fails", async () => {
    const user = userEvent.setup();
    getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    updateUser.mockResolvedValue({ data: { user: null }, error: new Error("bad current password") });
    renderWithIntl(<AuthSessionGate>{() => <PasswordChangeConsumer />}</AuthSessionGate>, { locale: "en" });

    await user.click(await screen.findByRole("button", { name: "Change password" }));

    await waitFor(() => expect(updateUser).toHaveBeenCalled());
    expect(signOut).not.toHaveBeenCalled();
  });

  it("changes the password through the temporary client selected at sign-in", async () => {
    const user = userEvent.setup();
    const temporaryUpdateUser = vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
    const temporarySignIn = vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
    const temporaryClient = {
      auth: {
        signInWithPassword: temporarySignIn,
        updateUser: temporaryUpdateUser
      }
    };
    createSupabaseBrowserClient.mockImplementation((options?: { persistSession?: boolean }) =>
      options?.persistSession === false ? temporaryClient : {
        auth: { getUser, onAuthStateChange, signInWithPassword, signOut, updateUser }
      }
    );

    renderWithIntl(<AuthSessionGate>{() => <PasswordChangeConsumer />}</AuthSessionGate>, { locale: "en" });
    await user.click(await screen.findByRole("checkbox", { name: "Keep me signed in on this device" }));
    await user.type(screen.getByLabelText("Email"), "user@example.com");
    await user.type(screen.getByLabelText("Password"), "current-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await user.click(await screen.findByRole("button", { name: "Change password" }));

    await waitFor(() => expect(temporaryUpdateUser).toHaveBeenCalledWith({
      current_password: "current-password",
      password: "new-password"
    }));
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("allows navigating to forgot password view and requesting reset link", async () => {
    const user = userEvent.setup();
    renderWithIntl(<AuthSessionGate>{() => <div>Signed in</div>}</AuthSessionGate>, { locale: "en" });

    const forgotBtn = await screen.findByRole("button", { name: "Forgot password?" });
    await user.click(forgotBtn);

    expect(await screen.findByRole("heading", { name: "Reset your password" })).toBeDefined();

    const emailInput = screen.getByPlaceholderText("you@example.com");
    await user.type(emailInput, "user@example.com");

    const sendLinkBtn = screen.getByRole("button", { name: "Send reset link" });
    await user.click(sendLinkBtn);

    await waitFor(() => expect(resetPasswordForEmail).toHaveBeenCalledWith("user@example.com", expect.objectContaining({
      redirectTo: expect.stringContaining("/en")
    })));

    expect(await screen.findByText(/we've sent a password reset link/i)).toBeDefined();

    const backBtn = screen.getByRole("button", { name: "Back to sign in" });
    await user.click(backBtn);

    expect(await screen.findByRole("heading", { name: "Sign in to your workspace" })).toBeDefined();
  });

  it("handles PASSWORD_RECOVERY event and completes password reset without current password", async () => {
    const user = userEvent.setup();
    let authListener: (event: string, session: any) => void = () => {};
    onAuthStateChange.mockImplementation((listener) => {
      authListener = listener;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });

    renderWithIntl(<AuthSessionGate>{() => <div>Signed in</div>}</AuthSessionGate>, { locale: "en" });

    // Simulate PASSWORD_RECOVERY auth event
    act(() => {
      authListener("PASSWORD_RECOVERY", { user: { id: "user-1", email: "user@example.com" } });
    });

    expect(await screen.findByRole("heading", { name: "Set a new password" })).toBeDefined();

    const inputs = screen.getAllByPlaceholderText("At least 8 characters");
    expect(inputs).toHaveLength(2);

    await user.type(inputs[0], "new-secret-password");
    await user.type(inputs[1], "new-secret-password");

    const submitBtn = screen.getByRole("button", { name: "Update password" });
    await user.click(submitBtn);

    await waitFor(() => expect(updateUser).toHaveBeenCalledWith({
      password: "new-secret-password"
    }));
    await waitFor(() => expect(signOut).toHaveBeenCalledWith({ scope: "others" }));
  });

  it("gives a local install its one user without a sign-in or Supabase client", async () => {
    vi.stubEnv("NEXT_PUBLIC_ALBARQUE_LOCAL", "1");
    try {
      const seen: string[] = [];
      renderWithIntl(<AuthSessionGate>{({ user }) => { seen.push(user.id); return <p>{user.email}</p>; }}</AuthSessionGate>, { locale: "en" });
      expect(screen.getByText(LOCAL_USER_EMAIL)).toBeInTheDocument();
      expect(seen).toContain(LOCAL_USER_ID);
      expect(createSupabaseBrowserClient).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("Password")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
