import { useState, type FormEvent } from "react";
import { ApiClientError, login, setAuthToken, signup } from "../api/client";
import type { AuthResponse } from "../../../shared/api";
import type { ThemeMode } from "../App";

type Mode = "login" | "signup";

type Props = {
  onAuthed: (auth: AuthResponse) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
};

function firstFieldError(errors: Record<string, string[]> | undefined, field: string): string | undefined {
  const value = errors?.[field];
  return Array.isArray(value) ? value[0] : undefined;
}

export function AuthScreen({ onAuthed, theme, onToggleTheme }: Props) {
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    setBusy(true);

    try {
      const auth =
        mode === "signup"
          ? await signup({ username: username.trim(), password })
          : await login({ username: username.trim(), password });

      if (auth.token) {
        setAuthToken(auth.token);
      }
      onAuthed(auth);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        setFieldErrors(err.fieldErrors ?? {});
      } else {
        setError("Could not reach the server. Check the API URL and try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  const usernameError = firstFieldError(fieldErrors, "username");
  const passwordError = firstFieldError(fieldErrors, "password");

  return (
    <main className="auth-page">
      <section className="auth-hero" aria-label="FaceText preview">
        <div className="auth-hero-top">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div className="auth-brand-mark" aria-hidden="true">
              <span className="material-symbols-outlined filled" style={{ fontSize: 26 }}>videocam</span>
            </div>
            <p className="auth-wordmark">FaceText</p>
          </div>
          <h2 className="auth-hero-title">FaceTime energy. Texting speed.</h2>
          <p className="auth-hero-sub">
            Instagram-style DMs with instant video-only Live rooms. See reactions and live drafts as your friends type.
          </p>

          <div className="auth-hero-card" aria-hidden="true">
            <div className="auth-hero-card-media">
              <div className="auth-hero-card-overlay" />
              <div className="auth-hero-card-top">
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span className="auth-hero-pill"><span className="dot" />Zayd · Live</span>
                  <span className="auth-hero-pill"><span className="material-symbols-outlined" style={{ fontSize: 14 }}>mic_off</span>VIDEO ONLY</span>
                </div>
                <div className="auth-hero-pip">
                  <div style={{ width: "100%", height: "100%", background: "linear-gradient(135deg,#434655,#1D1F27)", display: "flex", alignItems: "center", justifyContent: "center", color: "#C3C6D7", fontSize: 11, fontFamily: "var(--font-mono)" }}>You</div>
                </div>
              </div>
              <div className="auth-hero-card-bottom">
                <div className="auth-hero-bubble">pulling up in 5, keep it live</div>
                <div className="auth-hero-bubble draft">
                  <span className="draft-label"><span className="dot green" style={{ width: 6, height: 6, borderRadius: "50%", background: "#16A34A", display: "inline-block" }} />ZAYD TYPING</span>
                  bet, just grabbed the...
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="auth-hero-footer">
          <span>SELF-HOSTED</span>
          <span aria-hidden="true">·</span>
          <span>WEBRTC P2P</span>
          <span aria-hidden="true">·</span>
          <span>VIDEO-ONLY BY DESIGN</span>
        </div>
      </section>

      <section className="auth-panel" aria-labelledby="auth-title">
        <div className="auth-panel-inner">
          <div className="auth-mobile-brand">
            <div className="auth-brand-mark" aria-hidden="true">
              <span className="material-symbols-outlined filled" style={{ fontSize: 22 }}>videocam</span>
            </div>
            <p className="auth-wordmark">FaceText</p>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
            <span className="auth-badge">SELF-HOSTED · WEBRTC P2P</span>
            <button type="button" className="icon-btn theme-toggle" onClick={onToggleTheme} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} title={theme === "dark" ? "Light mode" : "Dark mode"}>
              <span key={theme} className="material-symbols-outlined theme-toggle-icon">{theme === "dark" ? "light_mode" : "dark_mode"}</span>
            </button>
          </div>

          <h1 id="auth-title" className="auth-title">
            {mode === "login" ? "Sign in" : "Create your account"}
          </h1>
          <p className="auth-subtitle">
            {mode === "login"
              ? "Hop back into your DMs and Live rooms."
              : "Pick a username to start messaging."}
          </p>

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            <label className="field">
              <span className="field-label">Username</span>
              <input
                className="field-input"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="arkan.dev"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                aria-invalid={Boolean(usernameError)}
                aria-describedby={usernameError ? "username-error" : undefined}
              />
              {usernameError && (
                <span id="username-error" className="field-error" role="alert">
                  {usernameError}
                </span>
              )}
            </label>

            <label className="field">
              <span className="field-label">Password</span>
              <input
                className="field-input"
                name="password"
                type="password"
                placeholder="Enter password"
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                aria-invalid={Boolean(passwordError)}
                aria-describedby={passwordError ? "password-error" : undefined}
              />
              {passwordError && (
                <span id="password-error" className="field-error" role="alert">
                  {passwordError}
                </span>
              )}
            </label>

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <div className="auth-actions">
              <button className="primary-button" type="submit" disabled={busy}>
                {busy ? "Please wait..." : mode === "login" ? "Sign in" : "Create account"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => setMode(mode === "login" ? "signup" : "login")}
              >
                {mode === "login" ? "Create account" : "Sign in instead"}
              </button>
            </div>
          </form>

          <p className="auth-footnote">
            {mode === "login" ? "No account?" : "Already have an account?"}{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => setMode(mode === "login" ? "signup" : "login")}
            >
              {mode === "login" ? "Create one" : "Sign in"}
            </button>
          </p>

          <div className="auth-panel-footer">
            <span>Video-only by design. No mic. No audio.</span>
            <span>v0.1 web</span>
          </div>
        </div>
      </section>
    </main>
  );
}
