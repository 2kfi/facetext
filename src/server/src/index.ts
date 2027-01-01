/**
 * Server entry. Mounts API/WS routes and (when built) serves the web UI beside the API.
 */
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openSqlite } from "./db/adapters/sqlite.ts";
import { migrate } from "./db/migrate.ts";
import { handleAuthLogin, handleAuthLogout, handleAuthSignup } from "./http/auth.ts";
import { handleMe } from "./http/me.ts";
import { handleConversations } from "./http/conversations.ts";
import { handleNotes } from "./http/notes.ts";
import { handleConversationMessages, handleMessages } from "./http/messages.ts";
import { handleUsers } from "./http/users.ts";
import { createRtcConfigHandler } from "./http/rtc.ts";
import { handleMedia } from "./http/media.ts";
import { LocalStorageAdapter } from "./storage/local.ts";
import { S3StorageAdapter } from "./storage/s3.ts";
import { startMediaSweepInterval } from "./media/service.ts";
import { attachWebSocketGateway } from "./ws/gateway.ts";
import { handleConversationReactions, handleMessageReactions } from "./http/reactions.ts";
import { sendError } from "./auth/http.ts";
import { createStaticHandler } from "./http/static.ts";

function isApiRoute(pathname: string): boolean {
  return (
    pathname === "/auth" ||
    pathname.startsWith("/auth/") ||
    pathname === "/me" ||
    pathname === "/rtc" ||
    pathname.startsWith("/rtc/") ||
    pathname === "/messages" ||
    pathname.startsWith("/messages/") ||
    pathname === "/users" ||
    pathname.startsWith("/users/") ||
    pathname === "/conversations" ||
    pathname.startsWith("/conversations/") ||
    pathname === "/notes" ||
    pathname.startsWith("/notes/") ||
    pathname === "/media" ||
    pathname.startsWith("/media/") ||
    pathname === "/ws" ||
    pathname.startsWith("/ws/")
  );
}

const PORT = Number(process.env.PORT ?? 3000);
const DB_PATH = process.env.DB_PATH ?? path.join(process.cwd(), "facetext.dev.sqlite");
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");

async function main(): Promise<void> {
  const db = openSqlite(DB_PATH);
  await migrate(db, migrationsDir);
  const handleRtcConfig = createRtcConfigHandler(db, process.env);
  const storage = process.env.S3_ENDPOINT ? S3StorageAdapter.fromEnv() : LocalStorageAdapter.fromEnv();
  startMediaSweepInterval(db, storage);

  const webDistDir = process.env.WEB_DIST_DIR
    ? path.resolve(process.env.WEB_DIST_DIR)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist");
  const webUi = createStaticHandler(webDistDir);

  const corsOrigin = (process.env.CORS_ORIGIN ?? "").trim();

  let ws: ReturnType<typeof attachWebSocketGateway>;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const p = url.pathname;
      const origin = req.headers.origin;
      if (corsOrigin && typeof origin === "string" && origin === corsOrigin) {
        res.setHeader("access-control-allow-origin", origin);
        res.setHeader("access-control-allow-credentials", "true");
        res.setHeader("access-control-allow-methods", "GET,POST,PATCH,DELETE,PUT,OPTIONS");
        res.setHeader("access-control-allow-headers", "content-type, authorization");
        res.setHeader("vary", "Origin");
        if (req.method === "OPTIONS" && isApiRoute(p)) {
          res.statusCode = 204;
          res.end();
          return;
        }
      }
      if (p === "/auth/signup") return await handleAuthSignup(req, res, db);
      if (p === "/auth/login") return await handleAuthLogin(req, res, db);
      if (p === "/auth/logout") return await handleAuthLogout(req, res, db);
      if (p === "/me") return await handleMe(req, res, db);
      if (p === "/rtc/config") return await handleRtcConfig(req, res);
      if (p === "/messages") {
        return await handleMessages(req, res, db, {
          onMessageCreated: async (result) => {
            const m = result.message;
            await ws.broadcastToConversation(
              m.conversationId,
              {
                type: "message:created",
                conversationId: m.conversationId,
                message: {
                  id: m.id,
                  conversationId: m.conversationId,
                  senderId: m.senderId,
                  clientMessageId: m.clientMessageId,
                  kind: m.mediaId ? "media" : "text",
                  text: m.body ?? undefined,
                  mediaId: m.mediaId ?? undefined,
                  replyToMessageId: m.replyToMessageId ?? undefined,
                  createdAt: m.createdAt,
                },
              },
            );
          },
        });
      }
      const msgReact = /^\/messages\/([^/]+)\/reactions$/.exec(p);
      if (msgReact) return await handleMessageReactions(req, res, db, decodeURIComponent(msgReact[1]!), {
        onReactionUpdated: async (ev) => {
          await ws.broadcastToConversation(ev.conversationId, { type: "reaction:updated", ...ev });
        },
      });
      const msgMatch = /^\/conversations\/([^/]+)\/messages$/.exec(p);
      if (msgMatch) return await handleConversationMessages(req, res, db, msgMatch[1]!);
      const convReact = /^\/conversations\/([^/]+)\/reactions$/.exec(p);
      if (convReact) return await handleConversationReactions(req, res, db, decodeURIComponent(convReact[1]!));
      if (await handleUsers(req, res, db, url)) return;
      if (await handleConversations(req, res, db, url)) return;
      if (await handleNotes(req, res, db, url)) return;
      if (url.pathname.startsWith("/media")) {
        if (await handleMedia(req, res, url, { db, storage, publicBaseUrl: process.env.PUBLIC_BASE_URL })) return;
      }
      // Serve the built web UI (SPA) for non-API routes when a web dist is present.
      if (!isApiRoute(p) && webUi?.tryHandle(req, res, p)) return;
      sendError(res, 404, { code: "not_found", message: "Not found." });
    } catch {
      // Do not leak internals or secrets.
      if (!res.headersSent) sendError(res, 500, { code: "internal_error", message: "Internal server error." });
      else res.end();
    }
  });

  ws = attachWebSocketGateway(server, db);

  server.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`facetext server listening on :${PORT}${webUi ? " (web UI enabled)" : " (API only)"}`);
  });
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error("server failed to start");
  // eslint-disable-next-line no-console
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
