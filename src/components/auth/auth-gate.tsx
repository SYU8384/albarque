"use client";
import { useProductTransport } from "@/lib/product-transport/context";
import { clearUpdatesDevices } from "@/lib/updates-device-client";

import { Eye, EyeOff, KeyRound, Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import React from "react";
import type { ReactNode } from "react";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";
import { isLocalMode, localUser } from "@/lib/local-user";
import { AuthSessionContext, type ChangePasswordInput } from "./auth-session-context";
import { forgetPendingWritesUnlessOwnedBy } from "@/components/extensions/pending-writes";

const AUTH_SESSION_CHECK_TIMEOUT_MS = 10_000;
function clearStudioRecovery(owner?: string) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith("om-studio:") && (!owner || !key.startsWith(`om-studio:${owner}:`))) sessionStorage.removeItem(key);
      if (key.startsWith("om-mail-compose:") && (!owner || !key.startsWith(`om-mail-compose:${owner}:`))) sessionStorage.removeItem(key);
    }
  } catch { /* Recovery storage may be disabled by the browser. */ }
}

type AuthSessionGateProps = {
  children: (session: { user: User; signOut: () => Promise<void> }) => ReactNode;
  sessionTimeoutMessage?: string;
};

export function AuthSessionGate(props: AuthSessionGateProps) {
  return isLocalMode() ? <LocalSessionGate>{props.children}</LocalSessionGate> : <HostedAuthSessionGate {...props} />;
}

const LOCAL_AUTH_SESSION = {
  changePassword: async () => {
    throw new Error("A local install has no password.");
  }
};

async function noSignOut() {
  // One OS user is one Albarque user: closing the app is the only way out.
}

/** Local mode: one user, signed in for as long as the app runs. */
function LocalSessionGate({ children }: Pick<AuthSessionGateProps, "children">) {
  const user = useMemo(() => localUser(), []);
  return <AuthSessionContext.Provider value={LOCAL_AUTH_SESSION}>{children({ user, signOut: noSignOut })}</AuthSessionContext.Provider>;
}

function HostedAuthSessionGate({ children, sessionTimeoutMessage }: AuthSessionGateProps) {
  const { app } = useProductTransport();
  const t = useTranslations("auth");
  const resolvedTimeout = sessionTimeoutMessage ?? t("sessionTimeout");
  const supabase = useMemo(() => {
    try {
      return createSupabaseBrowserClient();
    } catch {
      return undefined;
    }
  }, []);
  const [user, setUser] = useState<User | null>(null);
  // Extension writes kept across reloads belong to one account; drop them when another signs in.
  useEffect(() => { forgetPendingWritesUnlessOwnedBy(user?.id ?? null); }, [user]);
  const [loading, setLoading] = useState(true);
  const [inviteToken, setInviteToken] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [sessionCheckAttempt, setSessionCheckAttempt] = useState(0);
  const [sessionCheckTimedOut, setSessionCheckTimedOut] = useState(false);
  const [authView, setAuthView] = useState<"signin" | "forgot" | "recovery">("signin");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [newPasswordVisible, setNewPasswordVisible] = useState(false);
  const [confirmPasswordVisible, setConfirmPasswordVisible] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [mfaChallengeFactorId, setMfaChallengeFactorId] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const isInviteRedemption = inviteToken.length > 0;
  const activeSupabaseRef = useRef(supabase);

  useEffect(() => {
    activeSupabaseRef.current = supabase;
  }, [supabase]);

  useEffect(() => {
    const client = activeSupabaseRef.current ?? supabase;
    if (!user || !client?.auth?.mfa?.getAuthenticatorAssuranceLevel) {
      setMfaChallengeFactorId(null);
      return;
    }
    let active = true;
    void (async () => {
      try {
        const { data } = await client.auth.mfa.getAuthenticatorAssuranceLevel();
        if (!active) return;
        if (data?.nextLevel === "aal2" && data.currentLevel !== "aal2") {
          const factors = await client.auth.mfa.listFactors();
          const verified = factors.data?.totp?.find((f) => f.status === "verified");
          if (active && verified) {
            setMfaChallengeFactorId(verified.id);
            return;
          }
        }
        if (active) setMfaChallengeFactorId(null);
      } catch {
        if (active) setMfaChallengeFactorId(null);
      }
    })();
    return () => { active = false; };
  }, [user, supabase]);

  useEffect(() => {
    if (!supabase) {
      setStatus(t("supabaseNotConfigured"));
      setLoading(false);
      return;
    }

    let mounted = true;
    let sessionCheckActive = true;
    setLoading(true);
    setSessionCheckTimedOut(false);

    const timeoutId = window.setTimeout(() => {
      if (mounted && sessionCheckActive) {
        sessionCheckActive = false;
        setUser(null);
        setStatus(resolvedTimeout);
        setSessionCheckTimedOut(true);
        setLoading(false);
      }
    }, AUTH_SESSION_CHECK_TIMEOUT_MS);

    function finishSessionCheck() {
      window.clearTimeout(timeoutId);
      sessionCheckActive = false;
    }

    getCurrentUserWithRetry(supabase)
      .then(({ data }) => {
        if (mounted && sessionCheckActive) {
          finishSessionCheck();
          setUser(data.user);
          setLoading(false);
        }
      })
      .catch((error) => {
        if (mounted && sessionCheckActive) {
          finishSessionCheck();
          setStatus(error instanceof Error ? error.message : String(error));
          setUser(null);
          setLoading(false);
        }
      });

    const { data: subscription } = supabase.auth.onAuthStateChange((event, session) => {
      clearStudioRecovery(session?.user.id);
      finishSessionCheck();
      if (event === "PASSWORD_RECOVERY") {
        setAuthView("recovery");
        setUser(session?.user ?? null);
        setLoading(false);
        return;
      }
      setUser(session?.user ?? null);
      setLoading(false);
    });

    return () => {
      mounted = false;
      finishSessionCheck();
      subscription.subscription.unsubscribe();
    };
  }, [sessionCheckAttempt, resolvedTimeout, supabase, t]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("invite")?.trim() ?? "";
    const inviteEmail = params.get("email")?.trim() ?? "";

    if (token) {
      setInviteToken(token);
      if (inviteEmail) {
        setEmail(inviteEmail);
      }
    }
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) {
      return;
    }
    setBusy(true);
    setStatus(isInviteRedemption ? t("redeemingInvite") : t("signingIn"));

    try {
      if (isInviteRedemption) {
        const response = await app.auth.signUp({ email, password, inviteToken });
        const payload = await readAuthResponse(response);

        if (!response.ok) {
          throw new Error(payload.error ?? "Could not redeem invite.");
        }
      }

      setStatus(t("signingIn"));
      const signInClient = !isInviteRedemption && !rememberMe
        ? createSupabaseBrowserClient({ persistSession: false })
        : supabase;
      const { data, error } = await signInClient.auth.signInWithPassword({ email, password });

      if (error) {
        throw error;
      }

      activeSupabaseRef.current = signInClient;
      if (data?.user) {
        setUser(data.user);
        setLoading(false);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const changePassword = useCallback(async ({ currentPassword, newPassword }: ChangePasswordInput) => {
    const activeSupabase = activeSupabaseRef.current ?? supabase;
    if (!activeSupabase) {
      throw new Error(t("supabaseNotConfigured"));
    }

    const { error } = await activeSupabase.auth.updateUser({
      current_password: currentPassword,
      password: newPassword
    });
    if (error) {
      throw error;
    }

    // Keep this device signed in but revoke every other session. The password is
    // already changed, so a revocation failure must not be reported as a failed change.
    try {
      await activeSupabase.auth.signOut({ scope: "others" });
    } catch {
      // Best effort: stale sessions expire with their refresh tokens.
    }
  }, [supabase, t]);

  const signOutOtherSessions = useCallback(async () => {
    const activeSupabase = activeSupabaseRef.current ?? supabase;
    if (!activeSupabase) {
      throw new Error(t("supabaseNotConfigured"));
    }
    const { error } = await activeSupabase.auth.signOut({ scope: "others" });
    if (error) throw error;
  }, [supabase, t]);

  const mfa = useMemo(() => ({
    listFactors: async () => {
      const activeSupabase = activeSupabaseRef.current ?? supabase;
      if (!activeSupabase) throw new Error(t("supabaseNotConfigured"));
      const { data, error } = await activeSupabase.auth.mfa.listFactors();
      if (error) throw error;
      return (data?.totp ?? []).map((factor) => ({
        id: factor.id,
        friendlyName: factor.friendly_name ?? null,
        status: factor.status === "verified" ? ("verified" as const) : ("unverified" as const),
      }));
    },
    enrollTotp: async (friendlyName = "Albarque") => {
      const activeSupabase = activeSupabaseRef.current ?? supabase;
      if (!activeSupabase) throw new Error(t("supabaseNotConfigured"));
      const { data, error } = await activeSupabase.auth.mfa.enroll({ factorType: "totp", friendlyName });
      if (error) throw error;
      return {
        factorId: data.id,
        qrCode: data.totp.qr_code,
        secret: data.totp.secret,
        uri: data.totp.uri,
      };
    },
    verifyTotp: async ({ factorId, code }: { factorId: string; code: string }) => {
      const activeSupabase = activeSupabaseRef.current ?? supabase;
      if (!activeSupabase) throw new Error(t("supabaseNotConfigured"));
      const { error } = await activeSupabase.auth.mfa.challengeAndVerify({ factorId, code });
      if (error) throw error;
    },
    unenrollFactor: async (factorId: string) => {
      const activeSupabase = activeSupabaseRef.current ?? supabase;
      if (!activeSupabase) throw new Error(t("supabaseNotConfigured"));
      const { error } = await activeSupabase.auth.mfa.unenroll({ factorId });
      if (error) throw error;
    },
  }), [supabase, t]);

  const authSessionValue = useMemo(() => ({ changePassword, signOutOtherSessions, mfa }), [changePassword, signOutOtherSessions, mfa]);

  async function sendPasswordResetEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase) {
      setStatus(t("supabaseNotConfigured"));
      return;
    }
    setBusy(true);
    setStatus("");
    try {
      const redirectTo = typeof window !== "undefined" ? window.location.href : undefined;
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) {
        throw error;
      }
      setResetSent(true);
      setStatus(t("resetLinkSent"));
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function completePasswordRecovery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const activeSupabase = activeSupabaseRef.current ?? supabase;
    if (!activeSupabase) {
      setStatus(t("supabaseNotConfigured"));
      return;
    }
    if (newPassword.length < 8) {
      setStatus(t("passwordTooShort"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setStatus(t("passwordMismatch"));
      return;
    }

    setBusy(true);
    setStatus("");
    try {
      const { data, error } = await activeSupabase.auth.updateUser({ password: newPassword });
      if (error) {
        throw error;
      }
      try {
        await activeSupabase.auth.signOut({ scope: "others" });
      } catch {
        // Best effort session revocation
      }
      if (data?.user) {
        setUser(data.user);
      }
      setAuthView("signin");
      setStatus(t("resetPasswordSuccess"));
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    if (!supabase) {
      return;
    }
    const activeSupabase = activeSupabaseRef.current ?? supabase;
    await clearUpdatesDevices();
    await activeSupabase.auth.signOut();
    clearStudioRecovery();
    activeSupabaseRef.current = supabase;
    setUser(null);
  }

  function retrySessionCheck() {
    if (!supabase) {
      return;
    }
    setStatus("");
    setSessionCheckTimedOut(false);
    setLoading(true);
    setSessionCheckAttempt((attempt) => attempt + 1);
  }

  if (loading) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <p className="quiet">{t("checkingSession")}</p>
        </section>
      </main>
    );
  }

  if (authView === "recovery") {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="brand-header">
            <div className="brand-mark">
              <KeyRound size={22} aria-hidden />
            </div>
            <div>
              <p className="eyebrow">{t("eyebrow")}</p>
              <h1>{t("resetPasswordTitle")}</h1>
            </div>
          </div>
          <p className="auth-hint">{t("resetPasswordInstructions")}</p>
          <form className="auth-form" onSubmit={completePasswordRecovery}>
            <div className="auth-field">
              <label htmlFor="recovery-new-password">{t("newPasswordLabel")}</label>
              <span className="auth-password-field">
                <input
                  autoComplete="new-password"
                  id="recovery-new-password"
                  onChange={(event) => setNewPassword(event.target.value)}
                  placeholder={t("passwordPlaceholder")}
                  required
                  type={newPasswordVisible ? "text" : "password"}
                  value={newPassword}
                />
                <button
                  aria-controls="recovery-new-password"
                  aria-label={newPasswordVisible ? t("hidePassword") : t("showPassword")}
                  aria-pressed={newPasswordVisible}
                  className="auth-password-toggle"
                  onClick={() => setNewPasswordVisible((v) => !v)}
                  type="button"
                >
                  {newPasswordVisible ? <EyeOff aria-hidden size={18} /> : <Eye aria-hidden size={18} />}
                </button>
              </span>
            </div>
            <div className="auth-field">
              <label htmlFor="recovery-confirm-password">{t("confirmPasswordLabel")}</label>
              <span className="auth-password-field">
                <input
                  autoComplete="new-password"
                  id="recovery-confirm-password"
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder={t("passwordPlaceholder")}
                  required
                  type={confirmPasswordVisible ? "text" : "password"}
                  value={confirmPassword}
                />
                <button
                  aria-controls="recovery-confirm-password"
                  aria-label={confirmPasswordVisible ? t("hidePassword") : t("showPassword")}
                  aria-pressed={confirmPasswordVisible}
                  className="auth-password-toggle"
                  onClick={() => setConfirmPasswordVisible((v) => !v)}
                  type="button"
                >
                  {confirmPasswordVisible ? <EyeOff aria-hidden size={18} /> : <Eye aria-hidden size={18} />}
                </button>
              </span>
            </div>
            <button className="connect-button" disabled={busy || newPassword.length < 8 || newPassword !== confirmPassword} type="submit">
              {busy ? t("resetPasswordSubmitting") : t("resetPasswordSubmit")}
            </button>
          </form>
          {status ? <p className="agent-status">{status}</p> : null}
        </section>
      </main>
    );
  }

  if (authView === "forgot") {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="brand-header">
            <div className="brand-mark">
              <KeyRound size={22} aria-hidden />
            </div>
            <div>
              <p className="eyebrow">{t("eyebrow")}</p>
              <h1>{t("forgotPasswordTitle")}</h1>
            </div>
          </div>
          <p className="auth-hint">{t("forgotPasswordInstructions")}</p>
          <form className="auth-form" onSubmit={sendPasswordResetEmail}>
            <label>
              {t("emailLabel")}
              <input
                autoComplete="email"
                disabled={busy || resetSent}
                onChange={(event) => setEmail(event.target.value)}
                placeholder={t("emailPlaceholder")}
                required
                type="email"
                value={email}
              />
            </label>
            <button className="connect-button" disabled={busy || !EMAIL_REGEX.test(email)} type="submit">
              {busy ? t("sendingResetLink") : t("sendResetLink")}
            </button>
            <button
              className="secondary-button"
              disabled={busy}
              onClick={() => {
                setAuthView("signin");
                setStatus("");
                setResetSent(false);
              }}
              type="button"
            >
              {t("backToSignIn")}
            </button>
          </form>
          {status ? <p className="agent-status">{status}</p> : null}
        </section>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="brand-header">
            <div className="brand-mark">
              <Lock size={22} aria-hidden />
            </div>
            <div>
              <p className="eyebrow">{t("eyebrow")}</p>
              <h1>{isInviteRedemption ? t("redeemInviteTitle") : t("signInTitle")}</h1>
            </div>
          </div>
          <form className="auth-form" onSubmit={submit}>
            <label>
              {t("emailLabel")}
              <input
                autoComplete="email"
                onChange={(event) => setEmail(event.target.value)}
                placeholder={t("emailPlaceholder")}
                type="email"
                value={email}
              />
            </label>
            {isInviteRedemption ? (
              <p className="auth-hint">
                {t.rich("inviteTip", {
                  strong: (chunks) => <strong>{chunks}</strong>
                })}
              </p>
            ) : null}
            <div className="auth-field">
              <label htmlFor="auth-password">{t("passwordLabel")}</label>
              <span className="auth-password-field">
                <input
                  autoComplete={isInviteRedemption ? "new-password" : "current-password"}
                  id="auth-password"
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={t("passwordPlaceholder")}
                  type={passwordVisible ? "text" : "password"}
                  value={password}
                />
                <button
                  aria-controls="auth-password"
                  aria-label={passwordVisible ? t("hidePassword") : t("showPassword")}
                  aria-pressed={passwordVisible}
                  className="auth-password-toggle"
                  onClick={() => setPasswordVisible((visible) => !visible)}
                  type="button"
                >
                  {passwordVisible ? <EyeOff aria-hidden size={18} /> : <Eye aria-hidden size={18} />}
                </button>
              </span>
            </div>
            {!isInviteRedemption ? (
              <div className="auth-row-between">
                <label className="auth-remember-me">
                  <input checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} type="checkbox" />
                  {t("rememberMe")}
                </label>
                <button
                  className="auth-text-button"
                  onClick={() => {
                    setAuthView("forgot");
                    setStatus("");
                  }}
                  type="button"
                >
                  {t("forgotPassword")}
                </button>
              </div>
            ) : null}
            <button className="connect-button" disabled={busy || !email || password.length < 8} type="submit">
              {busy
                ? isInviteRedemption
                  ? t("submittingRedeem")
                  : t("submittingSignIn")
                : isInviteRedemption
                  ? t("submitRedeem")
                  : t("submitSignIn")}
            </button>
          </form>
          {sessionCheckTimedOut ? (
            <button className="secondary-button" onClick={retrySessionCheck} type="button">
              {t("retrySessionCheck")}
            </button>
          ) : null}
          {!isInviteRedemption ? (
            <button
              className="secondary-button"
              disabled={busy || !EMAIL_REGEX.test(email)}
              onClick={async () => {
                setStatus(t("submittingAccess"));
                try {
                  const response = await app.auth.requestAccess({ email });
                  const payload = (await response.json().catch(() => ({}))) as {
                    ok?: boolean;
                    error?: string;
                  };
                  if (!response.ok || !payload.ok) {
                    setStatus(payload.error ?? t("accessRequestFailed"));
                    return;
                  }
                  setStatus(t("accessRequestSuccess"));
                } catch (err) {
                  setStatus(err instanceof Error ? err.message : t("accessRequestFailed"));
                }
              }}
              type="button"
            >
              {t("requestAccess")}
            </button>
          ) : null}
          {status ? <p className="agent-status">{status}</p> : null}
        </section>
      </main>
    );
  }

  if (user && mfaChallengeFactorId) {
    return (
      <main className="auth-shell">
        <section className="auth-card" aria-labelledby="mfa-challenge-title">
          <div className="eyebrow">Albarque</div>
          <h1 id="mfa-challenge-title">Two-factor verification</h1>
          <p className="muted">Enter the 6-digit code from your authenticator app to continue.</p>
          <form
            className="auth-form"
            onSubmit={async (event) => {
              event.preventDefault();
              const client = activeSupabaseRef.current ?? supabase;
              if (!client || !mfaChallengeFactorId) return;
              setBusy(true);
              setStatus("");
              try {
                const { error } = await client.auth.mfa.challengeAndVerify({
                  factorId: mfaChallengeFactorId,
                  code: mfaCode.trim(),
                });
                if (error) throw error;
                setMfaChallengeFactorId(null);
                setMfaCode("");
              } catch (err) {
                setStatus(err instanceof Error ? err.message : "Invalid verification code.");
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              Verification code
              <input
                autoComplete="one-time-code"
                inputMode="numeric"
                maxLength={6}
                pattern="[0-9]{6}"
                required
                value={mfaCode}
                onChange={(event) => setMfaCode(event.target.value)}
              />
            </label>
            <button className="primary-button" disabled={busy || mfaCode.trim().length < 6} type="submit">
              {busy ? "Verifying..." : "Verify"}
            </button>
            <button className="secondary-button" disabled={busy} onClick={() => void signOut()} type="button">
              Sign out
            </button>
          </form>
          {status ? <p className="agent-status">{status}</p> : null}
        </section>
      </main>
    );
  }

  return (
    <AuthSessionContext.Provider value={authSessionValue}>
      {children({ user, signOut })}
    </AuthSessionContext.Provider>
  );
}


async function readAuthResponse(response: Response): Promise<{ error?: string }> {
  const text = await response.text();

  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text) as { error?: string };
  } catch {
    return { error: text };
  }
}

type SupabaseBrowserClient = ReturnType<typeof createSupabaseBrowserClient>;

async function getCurrentUserWithRetry(supabase: SupabaseBrowserClient, attempts = 3) {
  let lastResult: Awaited<ReturnType<SupabaseBrowserClient["auth"]["getUser"]>> | undefined;
  let lastThrown: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const result = await supabase.auth.getUser();
      lastResult = result;
      if (!isTransientSupabaseError(result.error?.message)) {
        return result;
      }
      lastThrown = new Error(result.error?.message ?? "Could not check session.");
    } catch (error) {
      lastThrown = error;
      if (!isTransientSupabaseError(error instanceof Error ? error.message : String(error))) {
        throw error;
      }
    }

    if (attempt < attempts) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, attempt * 500));
    }
  }

  if (lastResult) return lastResult;
  throw lastThrown instanceof Error ? lastThrown : new Error("Could not check session.");
}

function isTransientSupabaseError(message: string | undefined) {
  return Boolean(message && /fetch failed|connect timeout|und_err_connect_timeout|network/i.test(message));
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
