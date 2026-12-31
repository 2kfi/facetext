import type { IncomingMessage, ServerResponse } from "node:http";
import type { Db } from "../db/types.ts";
import { methodNotAllowed, sendError, sendJson } from "../auth/http.ts";
import { authenticateBearer } from "../auth/service.ts";
import { buildRtcConfig, TurnConfigError } from "../turn/credentials.ts";

export type RtcConfigHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

/**
 * GET /rtc/config (Ticket 9)
 * - Auth required (Bearer token, same as T5).
 * - Returns short-lived TURN/STUN ICE config (shared RtcConfig).
 * - Fail-closed: missing/invalid TURN config => 500 generic error (no fallback, no secret leakage).
 *
 * Chief mounts this in index.ts (see mounting snippet in final report). Do NOT mount here.
 */
export function createRtcConfigHandler(db: Db, env: NodeJS.ProcessEnv = process.env): RtcConfigHandler {
  return async function handleRtcConfig(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);

    const auth = await authenticateBearer(db, req.headers.authorization);
    if (!auth.ok) return sendError(res, auth.status, auth.error);

    try {
      const config = buildRtcConfig({ userId: auth.value.user.id, env });
      return sendJson(res, 200, config);
    } catch (e) {
      if (e instanceof TurnConfigError) {
        // Generic on purpose: never leak secret/config details.
        return sendError(res, 500, { code: "internal_error", message: "RTC configuration is unavailable." });
      }
      throw e;
    }
  };
}
