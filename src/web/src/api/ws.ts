import type { PresenceUpdateEvent, WsEvent, WsEventType } from "../../../shared/ws-events";
import { getAuthToken } from "./client";

// Default to same-origin (/ws) so the web UI works when served beside the API.
// For split dev (Vite on :5173, API on :3000) set VITE_WS_URL explicitly.
const configuredWsUrl = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();
const WS_URL =
  configuredWsUrl ||
  `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/ws`;

export type WsStatus = "idle" | "connecting" | "open" | "closed" | "error";

type Listener = (event: WsEvent) => void;
type StatusListener = (status: WsStatus) => void;

export class WsClient {
  private socket: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private statusListeners = new Set<StatusListener>();
  private manualClose = false;

  connect(): void {
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.manualClose = false;
    this.setStatus("connecting");

    const url = new URL(WS_URL);
    const token = getAuthToken();
    if (token) {
      url.searchParams.set("token", token);
    }

    const ws = new WebSocket(url.toString());
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket === ws) this.setStatus("open");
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
      if (this.socket === ws) this.setStatus("error");
    };

    ws.onclose = () => {
      if (this.socket === ws) {
        this.socket = null;
        this.setStatus(this.manualClose ? "closed" : "error");
      }
    };
  }

  close(): void {
    this.manualClose = true;
    this.socket?.close();
    this.socket = null;
    this.setStatus("closed");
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
