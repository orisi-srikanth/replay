"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { signIn } from "next-auth/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { recordCurrentBootId, replayApi, setAuthToken } from "@/lib/api";
import { Brand, ThemeToggle } from "./brand";
import { Icon } from "./icons";

function GoogleGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.3 14.7 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.1-1.6H12z" />
      <path fill="#34A853" d="M3.5 7.4l3.2 2.3C7.6 7.5 9.6 6 12 6c1.9 0 3.1.8 3.9 1.5l2.7-2.6C16.9 3.3 14.7 2.4 12 2.4 8.3 2.4 5.1 4.5 3.5 7.4z" />
      <path fill="#FBBC05" d="M12 21.6c2.6 0 4.8-.9 6.4-2.3l-3-2.4c-.8.6-1.9 1-3.4 1-2.6 0-4.8-1.8-5.6-4.2l-3.2 2.5c1.6 3.1 4.9 5.4 8.8 5.4z" />
      <path fill="#4285F4" d="M21.2 12.2c0-.6-.1-1.1-.1-1.6H12v3.9h5.5c-.3 1.4-1.1 2.4-2.1 3.1l3 2.4c1.8-1.6 2.8-4.1 2.8-7.8z" />
    </svg>
  );
}

export function AuthView({ mode }: { mode: "signin" | "signup" }) {
  const isSignup = mode === "signup";
  const router = useRouter();
  const searchParams = useSearchParams();
  const authErrorCode = searchParams.get("error");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [remember, setRemember] = useState(false);
  const [terms, setTerms] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [messageType, setMessageType] = useState<"error" | "success">("error");
  const [submitting, setSubmitting] = useState(false);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const redirectTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current !== undefined) {
        window.clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);
  const [providers, setProviders] = useState<{ google: boolean; microsoft: boolean }>({
    google: true,
    microsoft: false,
  });

  useEffect(() => {
    if (!authErrorCode) return;
    if (authErrorCode === "AccessDenied" || authErrorCode === "OAuthCallbackError") {
      setMessage("Sign-in was cancelled. Please try again whenever you're ready.");
    } else if (authErrorCode === "OAuthAccountNotLinked") {
      setMessage("This email is already linked with a different sign-in provider.");
    } else {
      setMessage("Could not complete SSO sign-in. Please try again.");
    }
  }, [authErrorCode]);

  useEffect(() => {
    fetch("/api/auth/providers", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: Record<string, unknown> | null) => {
        if (!data) return;
        setProviders({
          google: Boolean(data.google),
          microsoft: Boolean(data["microsoft-entra-id"]),
        });
      })
      .catch(() => {});
  }, []);

  const startProvider = (provider: "google" | "microsoft-entra-id") => {
    setMessage(null);
    setBusyProvider(provider);
    const trimmedEmail = email.trim().toLowerCase();
    const extraParams = trimmedEmail ? { login_hint: trimmedEmail } : undefined;
    void signIn(provider, { callbackUrl: "/" }, extraParams);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setMessageType("error");
    if (isSignup && name.trim().length < 2) {
      setMessage("Please enter your full name.");
      return;
    }
    if (!email.trim().includes("@")) {
      setMessage("Please enter a valid work email.");
      return;
    }
    if (password.length < (isSignup ? 8 : 1)) {
      setMessage(isSignup ? "Password must be at least 8 characters." : "Please enter your password.");
      return;
    }
    if (isSignup && password !== confirmPassword) {
      setMessage("Passwords do not match.");
      return;
    }
    if (isSignup && !terms) {
      setMessage("Please agree to the Terms of Service and Privacy Policy.");
      return;
    }
    setSubmitting(true);
    try {
      if (isSignup) {
        await replayApi.signup(name.trim(), email.trim().toLowerCase(), password);
        setMessageType("success");
        setMessage("Account created successfully! Redirecting to sign in…");
        redirectTimerRef.current = window.setTimeout(() => {
          router.push("/signin");
        }, 2000);
        return;
      }
      const res = await replayApi.login(email.trim().toLowerCase(), password, remember);
      setAuthToken(res.token);
      await recordCurrentBootId();
      router.push("/");
    } catch (err) {
      setMessageType("error");
      setMessage(err instanceof Error ? err.message : "Authentication failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="auth-page">
      <div className="auth-art">
        <div className="auth-art-glow" />
        <Brand light />
        <div className="auth-art-content">
          <div className="auth-quote-mark">“</div>
          <h2>
            See your product
            <br />
            through their eyes.
          </h2>
          <p>Understand the moments that shape every customer experience.</p>
          <div className="auth-art-bottom">
            <div className="auth-dots"><i /><i /><i /></div>
            <span>Brightcone.ai Replay</span>
          </div>
        </div>
      </div>

      <section className="auth-main">
        <Link className="auth-back" href="/">← Back to home</Link>
        <div style={{ position: "absolute", top: "32px", right: "36px" }}>
          <ThemeToggle />
        </div>

        <div className="auth-box">
          <div className="auth-mobile-brand"><Brand /></div>
          <div className="auth-heading">
            <span className="eyebrow">{isSignup ? "START YOUR JOURNEY" : "WELCOME BACK"}</span>
            <h1>{isSignup ? "Create your account" : "Sign in to Brightcone"}</h1>
            <p>{isSignup ? "Get a clearer view of your customer experience." : "Your next insight is just around the corner."}</p>
          </div>

          <form id="auth-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
            {isSignup && (
              <>
                <label className="field-label" htmlFor="full-name">Full name</label>
                <input
                  className="text-input"
                  id="full-name"
                  name="name"
                  autoComplete="name"
                  placeholder="Alex Morgan"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </>
            )}

            <label className="field-label" htmlFor="email">Work email</label>
            <input
              className="text-input"
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />

            <label className="field-label" htmlFor="password">Password</label>
            <div className="password-wrap">
              <input
                className="text-input"
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete={isSignup ? "new-password" : "current-password"}
                placeholder={isSignup ? "At least 8 characters" : "Enter your password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                className="password-toggle"
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                <Icon name="eye" />
              </button>
            </div>

            {isSignup ? (
              <>
                <label className="field-label" htmlFor="confirm-password">Confirm password</label>
                <div className="password-wrap">
                  <input
                    className="text-input"
                    id="confirm-password"
                    name="confirmPassword"
                    type={showConfirm ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder="Re-enter your password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                  <button
                    className="password-toggle"
                    type="button"
                    onClick={() => setShowConfirm((v) => !v)}
                    aria-label={showConfirm ? "Hide confirm password" : "Show confirm password"}
                  >
                    <Icon name="eye" />
                  </button>
                </div>
                <label className="check-row terms-row">
                  <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
                  <span>
                    I agree to the <a href="#terms" onClick={(e) => e.preventDefault()}>Terms of Service</a> and{" "}
                    <a href="#privacy" onClick={(e) => e.preventDefault()}>Privacy Policy</a>.
                  </span>
                </label>
              </>
            ) : (
              <div className="form-options">
                <label className="check-row">
                  <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                  <span>Remember me</span>
                </label>
                <a href="#forgot" onClick={(e) => { e.preventDefault(); setMessage("Use Google SSO below to access your workspace."); }}>
                  Forgot password?
                </a>
              </div>
            )}

            {message && (
              <div className={`form-message ${messageType}`} role="alert" aria-live="polite">
                {message}
              </div>
            )}

            <button className="button button-primary auth-submit" type="submit" disabled={submitting}>
              {submitting
                ? isSignup
                  ? "Creating account…"
                  : "Signing in…"
                : isSignup
                  ? "Create account"
                  : "Sign in"}{" "}
              <Icon name="arrow" />
            </button>

            {(providers.google || providers.microsoft) && (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: "12px", margin: "18px 0 14px" }}>
                  <span style={{ flex: 1, height: "1px", background: "var(--border)" }} />
                  <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: 600 }}>or</span>
                  <span style={{ flex: 1, height: "1px", background: "var(--border)" }} />
                </div>

                <div style={{ display: "grid", gap: "10px" }}>
                  {providers.google && (
                    <button
                      type="button"
                      disabled={busyProvider !== null}
                      onClick={() => startProvider("google")}
                      className="button"
                      style={{
                        width: "100%",
                        minHeight: "44px",
                        borderColor: "var(--border)",
                        background: "var(--surface)",
                        color: "var(--text-primary)",
                        fontSize: "13px",
                        fontWeight: 600,
                      }}
                    >
                      <GoogleGlyph />
                      {busyProvider === "google"
                        ? "Redirecting…"
                        : isSignup
                          ? "Sign up with Google"
                          : "Sign in with Google"}
                    </button>
                  )}

                  {providers.microsoft && (
                    <button
                      type="button"
                      disabled={busyProvider !== null}
                      onClick={() => startProvider("microsoft-entra-id")}
                      className="button button-dark"
                      style={{ width: "100%", minHeight: "44px", fontSize: "13px", fontWeight: 600 }}
                    >
                      {busyProvider === "microsoft-entra-id"
                        ? "Redirecting…"
                        : isSignup
                          ? "Sign up with Microsoft"
                          : "Sign in with Microsoft"}
                    </button>
                  )}
                </div>
              </>
            )}

            <p className="auth-switch">
              {isSignup ? "Already have an account?" : "New to Brightcone?"}{" "}
              <Link href={isSignup ? "/signin" : "/signup"}>
                {isSignup ? "Sign in" : "Create an account"}
              </Link>
            </p>
          </form>
        </div>
      </section>
    </main>
  );
}
