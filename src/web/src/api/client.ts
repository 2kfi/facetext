import type { ErrorEnvelope, UserDTO } from "../../../shared/api";
import { isErrorEnvelope } from "../../../shared/api";
import type { AuthResponse, LoginRequest, MeResponse, SignupRequest, UpdateMeRequest } from "../../../shared/api";

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "http://localhost:3000").replace(
  /\/$/,
  "",
);

// Memory-only token: avoids localStorage. Refresh loses bearer-token sessions unless
// the server also sets an httpOnly session cookie (credentials included). See report.
let authToken: string | null = null;

export function getAuthToken(): string | null {
  return authToken;
}

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors?: Record<string, string[]>;

  constructor(status: number, error: ErrorEnvelope) {
    super(error.message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = error.code;
    this.fieldErrors = error.fieldErrors;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (authToken) {
    headers.set("Authorization", `Bearer ${authToken}`);
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  const data: unknown = text ? JSON.parse(text) : null;

  if (!res.ok) {
    if (isErrorEnvelope(data)) {
      throw new ApiClientError(res.status, data);
    }
    throw new ApiClientError(res.status, {
      code: "http_error",
      message: `Request failed (${res.status})`,
    });
  }

  return data as T;
}

export function signup(input: SignupRequest): Promise<AuthResponse> {
  return request<AuthResponse>("/auth/signup", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function login(input: LoginRequest): Promise<AuthResponse> {
  return request<AuthResponse>("/auth/login", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function getMe(): Promise<MeResponse> {
  return request<MeResponse>("/me");
}

export function patchMe(input: UpdateMeRequest): Promise<MeResponse> {
  return request<MeResponse>("/me", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}
