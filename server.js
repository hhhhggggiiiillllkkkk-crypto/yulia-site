import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAuthManager } from "./server/auth.js";
import { createContentManager } from "./server/content.js";
import { deleteMediaFile, handleMediaUpload, initMediaStorage, listMediaFiles } from "./server/media.js";
import { createStaticHandler } from "./server/static.js";
import { HttpError, readJsonBody, sendJson } from "./server/utils.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_PORT = Number(process.env.PORT) || 3000;
const DEFAULT_HOST = process.env.HOST || "0.0.0.0";
const DEFAULT_MAX_JSON_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_UPLOAD_BYTES = 150 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_UPLOADS_BYTES = 1024 * 1024 * 1024;

/**
 * Creates the Studio Yulia HTTP server instance.
 * @param {object} [options]
 * @param {string} [options.distDir]
 * @param {string} [options.serverDataDir]
 * @param {string} [options.dataDir]
 * @param {string} [options.adminLogin]
 * @param {string} [options.adminPassword]
 * @param {boolean} [options.trustProxy]
 * @param {number} [options.maxJsonBytes]
 * @param {number} [options.maxUploadBytes]
 * @param {number} [options.maxTotalUploadsBytes]
 * @param {number} [options.sessionTtlMs]
 * @param {number} [options.rateLimitWindowMs]
 * @param {number} [options.rateLimitMax]
 * @param {number} [options.globalRateLimitMax]
 * @returns {import("node:http").Server}
 */
export function createApp(options = {}) {
  const distDir = path.resolve(
    options.distDir || process.env.DIST_DIR || path.join(__dirname, "dist")
  );
  const serverDataDir = path.resolve(
    options.serverDataDir || options.dataDir || path.join(__dirname, "server-data")
  );
  const maxJsonBytes = options.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES;
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const maxTotalUploadsBytes = options.maxTotalUploadsBytes ?? DEFAULT_MAX_TOTAL_UPLOADS_BYTES;

  fs.mkdirSync(serverDataDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(serverDataDir, 0o700);
  } catch {
    // ignore chmod failures on unsupported filesystems
  }

  const auth = createAuthManager({
    authFilePath: path.join(serverDataDir, "admin-auth.json"),
    adminLogin: options.adminLogin,
    adminPassword: options.adminPassword,
    trustProxy: options.trustProxy,
    sessionTtlMs: options.sessionTtlMs,
    rateLimitWindowMs: options.rateLimitWindowMs,
    rateLimitMax: options.rateLimitMax,
    globalRateLimitMax: options.globalRateLimitMax,
  });

  const mediaReady = initMediaStorage({ distDir, serverDataDir });
  const mirrorToDist =
    options.mirrorToDist !== undefined ? Boolean(options.mirrorToDist) : !options.serverDataDir;
  const content = createContentManager({ distDir, serverDataDir, mirrorToDist });
  const serveStatic = createStaticHandler({ distDir, serverDataDir });

  async function ready() {
    await Promise.all([auth.ready(), mediaReady]);
  }

  async function routeRequest(req, res) {
    await ready();

    const rawUrl = req.url || "/";
    const qIdx = rawUrl.indexOf("?");
    const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
    const rawQuery = qIdx === -1 ? "" : rawUrl.slice(qIdx + 1);

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      return sendJson(res, 400, { ok: false, error: "Некорректный URL" });
    }

    const segments = decodedPath.split("/");
    if (
      decodedPath.includes("\0") ||
      decodedPath.includes("\\") ||
      segments.some((seg) => seg === ".." || seg.endsWith(".") || seg.endsWith(" "))
    ) {
      return sendJson(res, 403, { ok: false, error: "Доступ запрещён" });
    }

    const method = (req.method || "GET").toUpperCase();

    if (decodedPath === "/api" || decodedPath.startsWith("/api/")) {
      if (method === "POST" || method === "PUT" || method === "DELETE") {
        auth.assertSameOrigin(req);
      }
    }

    if (decodedPath === "/api/health" && method === "GET") {
      return sendJson(res, 200, { ok: true, mode: "server", version: 1 });
    }

    if (decodedPath === "/api/auth/status" && method === "GET") {
      return sendJson(res, 200, await auth.getStatus(req));
    }

    if (decodedPath === "/api/auth/login" && method === "POST") {
      const body = await readJsonBody(req, 64 * 1024);
      const { cookie, body: payload } = await auth.login(req, body?.login, body?.password);
      return sendJson(res, 200, payload, { "Set-Cookie": cookie });
    }

    if (decodedPath === "/api/auth/logout" && method === "POST") {
      const { cookie, body: payload } = await auth.logout(req);
      return sendJson(res, 200, payload, { "Set-Cookie": cookie });
    }

    if (decodedPath === "/api/auth/credentials" && method === "POST") {
      auth.requireAuth(req, { requireCsrf: true });
      const body = await readJsonBody(req, 64 * 1024);
      const { cookie, body: payload } = await auth.changeCredentials(req, {
        currentLogin: body?.currentLogin,
        currentPassword: body?.currentPassword,
        newLogin: body?.newLogin,
        newPassword: body?.newPassword,
        requireCurrentLogin: true,
      });
      return sendJson(res, 200, payload, { "Set-Cookie": cookie });
    }

    if (decodedPath === "/api/auth/password" && method === "POST") {
      auth.requireAuth(req, { requireCsrf: true });
      const body = await readJsonBody(req, 64 * 1024);
      const { cookie, body: payload } = await auth.changeCredentials(req, {
        currentLogin: body?.currentLogin,
        currentPassword: body?.currentPassword,
        newLogin: body?.newLogin,
        newPassword: body?.newPassword,
        requireCurrentLogin: false,
      });
      return sendJson(res, 200, payload, { "Set-Cookie": cookie });
    }

    if (decodedPath === "/api/content" && method === "GET") {
      const data = await content.getContent();
      return sendJson(res, 200, data);
    }

    if (decodedPath === "/api/content" && method === "PUT") {
      auth.requireAuth(req, { requireCsrf: true });
      const body = await readJsonBody(req, maxJsonBytes);
      const result = await content.saveContent(body);
      return sendJson(res, 200, result);
    }

    if (decodedPath === "/api/content/reset" && method === "POST") {
      auth.requireAuth(req, { requireCsrf: true });
      const result = await content.resetContent();
      return sendJson(res, 200, result);
    }

    if (decodedPath === "/api/media/upload" && method === "POST") {
      auth.requireAuth(req, { requireCsrf: true });
      const result = await handleMediaUpload(req, {
        distDir,
        serverDataDir,
        maxUploadBytes,
        maxTotalUploadsBytes,
      });
      return sendJson(res, 200, result);
    }

    if (decodedPath === "/api/media" && method === "GET") {
      auth.requireAuth(req);
      const result = await listMediaFiles({ distDir, serverDataDir });
      return sendJson(res, 200, result);
    }

    if (decodedPath === "/api/media" && method === "DELETE") {
      auth.requireAuth(req, { requireCsrf: true });
      const queryParams = new URLSearchParams(rawQuery);
      let targetUrl = queryParams.get("url");
      if (!targetUrl) {
        const body = await readJsonBody(req, 64 * 1024);
        targetUrl = body?.url;
      }
      const result = await deleteMediaFile(targetUrl, { distDir, serverDataDir });
      return sendJson(res, 200, result);
    }

    if (decodedPath === "/api" || decodedPath.startsWith("/api/")) {
      return sendJson(res, 404, { ok: false, error: "Маршрут API не найден" });
    }

    return serveStatic(req, res, rawPath);
  }

  const server = http.createServer((req, res) => {
    routeRequest(req, res).catch((err) => {
      if (err instanceof HttpError) {
        const extraHeaders = {};
        if (err.status === 429 && err.extra?.retryAfterSec) {
          extraHeaders["Retry-After"] = String(err.extra.retryAfterSec);
        }
        const closeConn = err.status === 413 || Boolean(err.extra?.closeConnection);
        if (closeConn) {
          extraHeaders["Connection"] = "close";
        }
        const payload = { ok: false, error: err.message };
        if (err.extra?.retryAfterSec !== undefined) {
          payload.retryAfterSec = err.extra.retryAfterSec;
        }
        sendJson(res, err.status, payload, extraHeaders, () => {
          if (closeConn && !req.destroyed) {
            req.destroy();
          }
        });
        return;
      }
      console.error("[studio-yulia] Unhandled error:", err);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: "Внутренняя ошибка сервера" });
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });
  });

  server.requestTimeout = 2 * 60 * 1000;
  server.headersTimeout = 30_000;
  server.ready = ready;
  return server;
}

/**
 * Starts the HTTP server on the configured host and port.
 * @param {object} [options]
 * @returns {Promise<import("node:http").Server>}
 */
export async function startServer(options = {}) {
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? DEFAULT_HOST;
  const server = createApp(options);
  await server.ready();

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      const addr = server.address();
      const listenPort = typeof addr === "object" && addr ? addr.port : port;
      console.log(`Studio Yulia server listening on http://${host}:${listenPort}`);
      resolve(server);
    });
  });
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  startServer().catch((err) => {
    console.error("Failed to start server:", err);
    process.exitCode = 1;
  });
}
