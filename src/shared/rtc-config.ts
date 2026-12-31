/**
 * Short-lived ICE config issued by GET /rtc/config (Ticket 9).
 * Credentials are per-user HMAC TURN creds with TTL; never hardcode in clients.
 * Clients refresh before expiry during active/reconnecting live sessions.
 */
export type IceServerConfig = {
  urls: string | readonly string[];
  /** TURN username (HMAC). Absent for plain STUN entries. */
  username?: string;
  /** TURN credential (HMAC). Absent for plain STUN entries. */
  credential?: string;
};

export type RtcConfig = {
  iceServers: readonly IceServerConfig[];
  /** Seconds until these credentials expire. */
  ttlSeconds: number;
};
