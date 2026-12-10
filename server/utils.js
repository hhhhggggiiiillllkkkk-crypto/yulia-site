import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export const DEFAULT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'";

export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {Record<string, unknown>} [extra]
   */
  constructor(status, message, extra = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.extra = extra;
  }
}

/**
 * Returns baseline HTTP security headers for API, admin, and static responses.
 * @param {object} [options]
 * @param {boolean} [options.isAdminOrApi]
 * @param {boolean} [options.isSvg]
 * @returns {Record<string, string>}
 */
export function getSecurityHeaders({ isAdminOrApi = false, isSvg = false } = {}) {
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": isSvg ? "sandbox; default-src 'none'" : DEFAULT_CSP,
    "Referrer-Policy": isAdminOrApi ? "no-referrer" : "strict-origin-when-cross-origin",
  };
  if (isSvg) {
    headers["Content-Disposition"] = "attachment";
  }
  return headers;
}

/**
 * Atomically writes data to disk via a sibling temp file and rename.
 * @param {string} filePath
 * @param {string | Buffer} content
 * @param {object} [options]
 * @param {number} [options.mode]
 * @returns {Promise<void>}
 */
export async function writeFileAtomic(filePath, content, options = {}) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    const writeOpts = typeof options.mode === "number" ? { mode: options.mode } : undefined;
    await fsp.writeFile(tmpPath, content, writeOpts);
    if (typeof options.mode === "number") {
      await fsp.chmod(tmpPath, options.mode).catch(() => {});
    }
    await renameWithRetry(tmpPath, filePath);
    if (typeof options.mode === "number") {
      await fsp.chmod(filePath, options.mode).catch(() => {});
    }
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/**
 * Synchronous atomic write used during initial startup setup.
 * @param {string} filePath
 * @param {string | Buffer} content
 * @param {object} [options]
 * @param {number} [options.mode]
 */
export function writeFileAtomicSync(filePath, content, options = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    const writeOpts = typeof options.mode === "number" ? { mode: options.mode } : undefined;
    fs.writeFileSync(tmpPath, content, writeOpts);
    if (typeof options.mode === "number") {
      try {
        fs.chmodSync(tmpPath, options.mode);
      } catch {
        // ignore chmod error on unsupported platforms
      }
    }
    fs.renameSync(tmpPath, filePath);
    if (typeof options.mode === "number") {
      try {
        fs.chmodSync(filePath, options.mode);
      } catch {
        // ignore chmod error on unsupported platforms
      }
    }
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

async function renameWithRetry(src, dest, attempts = 4) {
  for (let i = 0; i < attempts; i++) {
    try {
      await fsp.rename(src, dest);
      return;
    } catch (err) {
      const retryable = err && (err.code === "EPERM" || err.code === "EBUSY");
      if (!retryable || i === attempts - 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, 15 * (i + 1)));
    }
  }
}

/**
 * Sends a JSON response with no-store caching and security headers.
 * @param {import("node:http").ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 * @param {Record<string, string | string[]>} [extraHeaders]
 * @param {() => void} [onEnd]
 */
export function sendJson(res, status, payload, extraHeaders = {}, onEnd = undefined) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...getSecurityHeaders({ isAdminOrApi: true }),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(Buffer.byteLength(body)),
    ...extraHeaders,
  });
  res.end(body, onEnd);
}

/**
 * Reads and parses a JSON request body with strict Content-Type and byte limits.
 * @param {import("node:http").IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<unknown>}
 */
export async function readJsonBody(req, maxBytes) {
  const rawContentType = String(req.headers["content-type"] || "");
  const mediaType = rawContentType.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new HttpError(415, "Ожидается Content-Type: application/json");
  }

  const cl = Number(req.headers["content-length"]);
  if (Number.isFinite(cl) && cl > maxBytes) {
    req.pause();
    throw new HttpError(413, "Размер запроса превышает допустимый лимит", { closeConnection: true });
  }

  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      req.pause();
      throw new HttpError(413, "Размер запроса превышает допустимый лимит", { closeConnection: true });
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    throw new HttpError(400, "Пустое тело JSON");
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Некорректный JSON");
  }
}

/**
 * Serializes async write operations to protect shared files from race conditions.
 * @returns {<T>(fn: () => Promise<T>) => Promise<T>}
 */
export function createMutex() {
  let chain = Promise.resolve();
  return function withLock(fn) {
    const next = chain.then(fn, fn);
    chain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };
}
