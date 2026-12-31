import { useEffect, useState } from "react";
import { AuthScreen } from "./auth/AuthScreen";
import { InboxScreen } from "./screens/InboxScreen";
import { getMe } from "./api/client";
import type { UserDTO } from "../../shared/api";
import type { AuthResponse } from "../../shared/api";

type View = "loading" | "auth" | "home";

export function App() {
  const [view, setView] = useState<View>("loading");
  const [user, setUser] = useState<UserDTO | null>(null);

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
        setView("auth");
      });
    return () => {
      cancelled = true;
    };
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
      <main className="auth-page">
        <div className="auth-shell">
          <p className="loading-text" aria-live="polite">Loading...</p>
        </div>
      </main>
    );
  }

  if (view === "auth" || !user) {
    return <AuthScreen onAuthed={handleAuthed} />;
  }

  return <InboxScreen user={user} onSignOut={handleSignOut} />;
}
