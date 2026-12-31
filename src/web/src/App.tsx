import { useEffect, useState } from "react";
import { AuthScreen } from "./auth/AuthScreen";
import { InboxScreen } from "./screens/InboxScreen";
import { getMe, setAuthToken } from "./api/client";
import type { UserDTO } from "../../shared/api";
import type { AuthResponse } from "../../shared/api";

type View = "loading" | "auth" | "home";
export type ThemeMode = "light" | "dark";

function readTheme(): ThemeMode {
  try {
    const t = localStorage.getItem("facetext.theme");
    if (t === "dark" || t === "light") return t;
  } catch { /* ignore */ }
  return "light";
}

function applyTheme(theme: ThemeMode) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("facetext.theme", theme); } catch { /* ignore */ }
}

export function App() {
  const [view, setView] = useState<View>("loading");
  const [user, setUser] = useState<UserDTO | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(() => readTheme());

  useEffect(() => { applyTheme(theme); }, [theme]);

  useEffect(() => {
    let cancelled = false;
    getMe()
      .then((me) => {
        if (cancelled) return;
        setUser(me.user);
        setView("home");
      })
      .catch(() => {
        if (cancelled) return;
        setAuthToken(null);
        setView("auth");
      });
    return () => { cancelled = true; };
  }, []);

  function handleAuthed(auth: AuthResponse) {
    setUser(auth.user);
    setView("home");
  }

  function handleSignOut() {
    setUser(null);
    setView("auth");
  }

  if (view === "loading") {
    return (
      <main className="loading-page">
        <p className="loading-text" aria-live="polite">Loading...</p>
      </main>
    );
  }

  if (view === "auth" || !user) {
    return <AuthScreen onAuthed={handleAuthed} theme={theme} onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))} />;
  }

  return (
    <InboxScreen
      user={user}
      onSignOut={handleSignOut}
      theme={theme}
      onThemeChange={setTheme}
    />
  );
}
