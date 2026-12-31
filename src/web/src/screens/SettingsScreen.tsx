import type { UserDTO } from "../../../shared/api";
import type { ThemeMode } from "../App";

type Props = {
  user: UserDTO;
  theme: ThemeMode;
  onThemeChange: (t: ThemeMode) => void;
  onBack: () => void;
  onSignOut: () => void;
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts[1]?.[0] ?? parts[0]?.[1] ?? "";
  return (first + second).toUpperCase();
}

export function SettingsScreen({ user, theme, onThemeChange, onBack, onSignOut }: Props) {
  return (
    <main className="settings-main">
      <div className="settings-inner">
        <header className="settings-header">
          <div>
            <h1 className="settings-title">Settings</h1>
            <p className="settings-sub">Manage appearance, Live defaults, and your account.</p>
          </div>
          <button type="button" className="settings-back" onClick={onBack}>
            <span className="material-symbols-outlined" style={{ fontSize: 18 }} aria-hidden="true">arrow_back</span>
            Back to chats
          </button>
        </header>

        <section className="settings-card pad" aria-label="Profile">
          <div className="settings-profile">
            <div className="settings-profile-left">
              <div className="settings-avatar">
                {user.avatarUrl ? <img src={user.avatarUrl} alt="" /> : <span>{initials(user.username)}</span>}
              </div>
              <div>
                <p className="settings-profile-name">{user.username}</p>
                <p className="settings-profile-handle">@{user.username} · self-hosted</p>
              </div>
            </div>
            <span className="pill-static"><span className="dot" />Local account</span>
          </div>
        </section>

        <section aria-label="Appearance">
          <h2 className="settings-section-title">Appearance</h2>
          <div className="settings-card">
            <div className="settings-row">
              <div>
                <p className="settings-row-label">Theme</p>
                <p className="settings-row-desc">Choose light or dark mode for the web app.</p>
              </div>
              <div className="seg" role="radiogroup" aria-label="Theme">
                <span className={`seg-indicator ${theme === "light" ? "right" : ""}`} aria-hidden="true" />
                <button type="button" className={`seg-btn ${theme === "dark" ? "active" : ""}`} role="radio" aria-checked={theme === "dark"} onClick={() => onThemeChange("dark")}>Dark</button>
                <button type="button" className={`seg-btn ${theme === "light" ? "active" : ""}`} role="radio" aria-checked={theme === "light"} onClick={() => onThemeChange("light")}>Light</button>
              </div>
            </div>
            <div className="settings-row">
              <div>
                <p className="settings-row-label">Default chat vibe</p>
                <p className="settings-row-desc">Matches the FaceText DM look: clean light, obsidian dark.</p>
              </div>
              <span className="pill-static">FaceText</span>
            </div>
          </div>
        </section>

        <section aria-label="Live Video and WebRTC">
          <h2 className="settings-section-title">Live Video &amp; WebRTC</h2>
          <div className="settings-card">
            <div className="settings-row">
              <div>
                <p className="settings-row-label">Video-only mode (Mic locked off)</p>
                <p className="settings-row-desc">Never captures or transmits microphone audio tracks.</p>
              </div>
              <span className="pill-static"><span className="material-symbols-outlined" style={{ fontSize: 16, color: "var(--accent)" }} aria-hidden="true">lock</span>Locked</span>
            </div>
            <div className="settings-row">
              <div>
                <p className="settings-row-label">Real-time drafts</p>
                <p className="settings-row-desc">Show unfinished text live while you type in a Live session.</p>
              </div>
              <span className="pill-static">On</span>
            </div>
          </div>
        </section>

        <section aria-label="Danger zone">
          <h2 className="settings-section-title danger-zone-title">Account</h2>
          <div className="settings-card">
            <div className="settings-row">
              <div>
                <p className="settings-row-label">Sign out</p>
                <p className="settings-row-desc">Clear your local session on this device.</p>
              </div>
              <button type="button" className="btn-danger" onClick={onSignOut}>Sign out</button>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
