import type { PresenceUpdateEvent, WsEvent, WsEventType } from "../../../shared/ws-events";
import { getAuthToken } from "./client";

// Default to same-origin (/ws) so the web UI works when served beside the API.
// For split dev (Vite on :5173, API on :3000) set VITE_WS_URL explicitly.
const configuredWsUrl = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();
const WS_URL =
  configuredWsUrl ||
  `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/ws`;

export type WsStatus = "idle" | "connecting" | "open" | "closed" | "error" | "reconnecting";

type Listener = (event: WsEvent) => void;
type StatusListener = (status: WsStatus) => void;
type VoidListener = () => void;

const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 15000;

function jitteredBackoff(attempt: number): number {
  const exp = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, attempt));
  const jitter = 0.5 + Math.random(); // 0.5x .. 1.5x
  return Math.round(exp * jitter);
}

export class WsClient {
  private socket: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private statusListeners = new Set<StatusListener>();
  private reconnectListeners = new Set<VoidListener>();
  private manualClose = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private hasOpenedBefore = false;
  private shouldReconnect = false;

  connect(): void {
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.manualClose = false;
    this.shouldReconnect = true;
    this.clearReconnectTimer();
    this.openSocket(this.hasOpenedBefore ? "reconnecting" : "connecting");
  }

  private openSocket(initialStatus: "connecting" | "reconnecting"): void {
    if (this.manualClose) return;
    this.setStatus(initialStatus);

    const url = new URL(WS_URL);
    const token = getAuthToken();
    if (token) {
      url.searchParams.set("token", token);
    }

    const ws = new WebSocket(url.toString());
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      const wasReconnect = this.hasOpenedBefore;
      this.reconnectAttempt = 0;
      this.hasOpenedBefore = true;
      this.setStatus("open");
      if (wasReconnect) {
        for (const listener of this.reconnectListeners) listener();
      }
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      try {
        const parsed = JSON.parse(ev.data) as WsEvent;
        if (parsed && typeof parsed === "object" && "type" in parsed) {
          for (const listener of this.listeners) listener(parsed);
        }
      } catch {
        // Ignore malformed frames; server contract owns shape.
      }
    };

    ws.onerror = () => {
      if (this.socket !== ws) return;
      // Let onclose handle reconnect/status to avoid double transitions.
    };

    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;
      if (this.manualClose || !this.shouldReconnect) {
        this.setStatus("closed");
        return;
      }
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.manualClose || !this.shouldReconnect) return;
    this.clearReconnectTimer();
    const delay = jitteredBackoff(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.setStatus("reconnecting");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.manualClose || !this.shouldReconnect) return;
      // Defensive: if a socket appeared, don't open another.
      if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
        return;
      }
      this.openSocket("reconnecting");
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  close(): void {
    this.manualClose = true;
    this.shouldReconnect = false;
    this.clearReconnectTimer();
    const ws = this.socket;
    this.socket = null;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try { ws.close(); } catch { /* ignore */ }
    }
    this.setStatus("closed");
  }

  /** True when the underlying socket is open. */
  isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  send(event: WsEvent): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket is not connected");
    }
    this.socket.send(JSON.stringify(event));
  }

  onEvent(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Fires when the socket re-opens after a prior successful connection. */
  onReconnect(listener: VoidListener): () => void {
    this.reconnectListeners.add(listener);
    return () => this.reconnectListeners.delete(listener);
  }

  private setStatus(status: WsStatus): void {
    for (const listener of this.statusListeners) listener(status);
  }
}

export function isPresenceUpdate(event: WsEvent): event is PresenceUpdateEvent {
  return event.type === "presence:update";
}

export function isEventType<T extends WsEventType>(
  event: WsEvent,
  type: T,
): event is Extract<WsEvent, { type: T }> {
  return event.type === type;
}
