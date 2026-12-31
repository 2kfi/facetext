// Auth request/response types now live in src/shared/api.ts (promoted by Chief
// integration from Ticket 5's local definitions). Re-exported here so existing
// server imports from "./types.ts" keep working.
export type {
  AuthResponse,
  LoginRequest,
  MeResponse,
  SignupRequest,
  UpdateMeRequest,
} from "../../../shared/api.ts";
