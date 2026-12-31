import { useState, type FormEvent } from "react";
import { ApiClientError, login, setAuthToken, signup } from "../api/client";
import type { AuthResponse } from "../../../shared/api";

type Mode = "login" | "signup";

type Props = {
  onAuthed: (auth: AuthResponse) => void;
};

function firstFieldError(errors: Record<string, string[]> | undefined, field: string): string | undefined {
  const value = errors?.[field];
  return Array.isArray(value) ? value[0] : undefined;
}

export function AuthScreen({ onAuthed }: Props) {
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
      <div className="auth-shell">
        <section className="auth-card" aria-labelledby="auth-title">
          <p className="auth-brand">FaceText</p>
          <h1 id="auth-title" className="auth-title">
            {mode === "login" ? "Sign in" : "Create your account"}
          </h1>
          <p className="auth-subtitle">
            {mode === "login"
              ? "Direct messages, with live video when you both want it."
              : "Pick a username to start messaging."}
          </p>

          <div className="auth-tabs" role="tablist" aria-label="Authentication">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={mode === "login" ? "auth-tab active" : "auth-tab"}
              onClick={() => setMode("login")}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "signup"}
              className={mode === "signup" ? "auth-tab active" : "auth-tab"}
              onClick={() => setMode("signup")}
            >
              Create account
            </button>
          </div>

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            <label className="field">
              <span className="field-label">Username</span>
              <input
                className="field-input"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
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

            <button className="primary-button" type="submit" disabled={busy}>
              {busy ? "Please wait..." : mode === "login" ? "Sign in" : "Create account"}
            </button>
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
        </section>
      </div>
    </main>
  );
}
