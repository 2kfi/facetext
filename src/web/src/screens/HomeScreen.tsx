import { useEffect, useMemo, useState } from "react";
import { getMe, setAuthToken } from "../api/client";
import { WsClient, isPresenceUpdate, type WsStatus } from "../api/ws";
import type { UserDTO } from "../../../shared/api";
import type { PresenceUpdateEvent } from "../../../shared/ws-events";

type Props = {
  user: UserDTO;
  onSignOut: () => void;
};

export function HomeScreen({ user, onSignOut }: Props) {
  const [wsStatus, setWsStatus] = useState<WsStatus>("idle");
  const [presence, setPresence] = useState<PresenceUpdateEvent[]>([]);
  const [me, setMe] = useState<UserDTO>(user);

  const ws = useMemo(() => new WsClient(), []);

  useEffect(() => {
    let cancelled = false;
    getMe()
      .then((fresh) => {
        if (!cancelled) setMe(fresh.user);
      })
      .catch(() => {
        // Keep the session user; server may be unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const offStatus = ws.onStatus(setWsStatus);
    const offEvent = ws.onEvent((event) => {
      if (isPresenceUpdate(event)) {
        setPresence((prev) => [event, ...prev].slice(0, 20));
      }
    });
    ws.connect();
    return () => {
      offStatus();
      offEvent();
      ws.close();
    };
  }, [ws]);

  function handleSignOut() {
    setAuthToken(null);
    ws.close();
    onSignOut();
  }

  return (
    <main className="home-page">
      <header className="home-header">
        <div>
          <p className="auth-brand">FaceText</p>
          <p className="home-subtitle">Signed in as <strong>{me.username}</strong></p>
        </div>
        <div className="home-header-actions">
          <span className={`status-pill status-${wsStatus}`} aria-label={`WebSocket ${wsStatus}`}>
            WS: {wsStatus}
          </span>
          <button type="button" className="secondary-button" onClick={handleSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <section className="home-card" aria-labelledby="home-title">
        <h1 id="home-title" className="home-title">Inbox</h1>
        <p className="home-muted">
          Inbox and thread screens land in Tickets 12/13. This placeholder confirms auth and the live connection.
        </p>

        <div className="home-grid">
          <div className="home-panel">
            <h2 className="panel-title">Session</h2>
            <dl className="meta-list">
              <div><dt>User ID</dt><dd className="mono">{me.id}</dd></div>
              <div><dt>Username</dt><dd>{me.username}</dd></div>
              <div><dt>Avatar</dt><dd>{me.avatarUrl ?? "—"}</dd></div>
              <div><dt>Created</dt><dd>{new Date(me.createdAt).toLocaleString()}</dd></div>
            </dl>
          </div>

          <div className="home-panel">
            <h2 className="panel-title">Presence updates</h2>
            {presence.length === 0 ? (
              <p className="home-muted">No presence events yet. When the server emits <code>presence:update</code>, they appear here.</p>
            ) : (
              <ul className="presence-list">
                {presence.map((p, i) => (
                  <li key={`${p.userId}-${p.at}-${i}`} className="presence-item">
                    <span className={`presence-dot presence-${p.state}`} aria-hidden="true" />
                    <span className="mono">{p.userId.slice(0, 8)}</span>
                    <span className="presence-state">{p.state}</span>
                    <span className="home-muted">{new Date(p.at).toLocaleTimeString()}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>
    </main>
  );
}
