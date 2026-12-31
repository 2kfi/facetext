import type { UserDTO } from "../../../shared/api";

/**
 * Auth request/response shapes for Ticket 5 endpoints.
 * Ticket 2's src/shared/api.ts currently defines DTOs/errors but not these
 * auth-specific types. Chief should move these into src/shared/api.ts (or align
 * names) when Ticket 5 lands, then update this import.
 */
export interface AuthResponse {
  user: UserDTO;
  /** Opaque session token when server uses bearer mode; cookie mode may omit. */
  token?: string;
}

export interface SignupRequest {
  username: string;
  password: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface PatchMeRequest {
  avatarUrl?: string | null;
}
