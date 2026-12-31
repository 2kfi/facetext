/**
 * Static web UI hosting (serves built Vite dist beside the API).
 * SPA fallback returns index.html for non-API, non-file GET/HEAD routes.
 * Path traversal is rejected.
 */
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function contentType(filePath: string): string {
  return MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function safeResolve(distDir: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, "");
  const resolved = path.resolve(distDir, rel);
  const root = path.resolve(distDir) + path.sep;
  if (resolved !== path.resolve(distDir) && !resolved.startsWith(root)) return null;
  return resolved;
}

function isWithinRoot(realRoot: string, candidate: string): boolean {
  return candidate === realRoot || candidate.startsWith(realRoot + path.sep);
}

function realpathIfExists(filePath: string): string | null {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return null;
  }
}

function sendFile(req: IncomingMessage, res: ServerResponse, filePath: string): void {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    res.writeHead(404);
    res.end();
    return;
  }
  const type = contentType(filePath);
  const headers: Record<string, string | number> = {
    "Content-Type": type,
    "Content-Length": stat.size,
  };
  // Hashed assets can be cached aggressively; index.html must revalidate.
  if (path.basename(filePath) === "index.html") {
    headers["Cache-Control"] = "no-cache";
  } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
    headers["Cache-Control"] = "public, max-age=31536000, immutable";
  }
  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

export interface StaticHandler {
  /** Serve a static file or SPA index.html. Returns true if it handled the response. */
  tryHandle(req: IncomingMessage, res: ServerResponse, urlPath: string): boolean;
}

/**
 * Create a static handler for a built web dist directory.
 * Returns null if the dist dir (or its index.html) is not present, so the server
 * can run API-only without the web build.
 */
export function createStaticHandler(distDir: string): StaticHandler | null {
  const indexPath = path.join(distDir, "index.html");
  const realDistRoot = realpathIfExists(path.resolve(distDir));
  const realIndexPath = realpathIfExists(indexPath);
  if (!realDistRoot || !realIndexPath) return null;
  if (!isWithinRoot(realDistRoot, realIndexPath)) return null;

  return {
    tryHandle(req, res, urlPath) {
      if (req.method !== "GET" && req.method !== "HEAD") return false;

      const resolved = safeResolve(distDir, urlPath);
      if (resolved) {
        try {
          const real = realpathIfExists(resolved);
          if (real && isWithinRoot(realDistRoot, real)) {
            const st = fs.statSync(real);
            if (st.isFile()) {
              sendFile(req, res, real);
              return true;
            }
          }
        } catch {
          // fall through to SPA/404
        }
      }

      // SPA fallback for extensionless app routes (e.g. /chat/123).
      // Missing static assets (e.g. /assets/x.js) return false so the server 404s.
      const ext = path.extname(urlPath);
      if (ext && ext !== ".html") {
        return false;
      }

      try {
        sendFile(req, res, realIndexPath);
        return true;
      } catch {
        return false;
      }
    },
  };
}
