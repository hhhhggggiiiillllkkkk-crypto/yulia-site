import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { getSecurityHeaders, sendJson } from "./utils.js";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
};

function getCacheControl(relPosixPath, ext) {
  if (relPosixPath === "admin.html") {
    return "no-store, no-cache, must-revalidate, private";
  }
  if (relPosixPath.startsWith("data/")) {
    return "no-store";
  }
  if (ext === ".html") {
    return "no-cache";
  }
  if (relPosixPath.startsWith("assets/fonts/") || relPosixPath.startsWith("assets/uploads/")) {
    return "public, max-age=31536000, immutable";
  }
  if (relPosixPath.startsWith("assets/")) {
    return "public, max-age=86400";
  }
  return "no-cache";
}

function parseByteRange(rangeHeader, fileSize) {
  if (typeof rangeHeader !== "string") return null;
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) {
    return { invalid: true };
  }
  const spec = trimmed.slice(6).split(",")[0].trim();
  const match = spec.match(/^(\d*)-(\d*)$/);
  if (!match) {
    return { invalid: true };
  }
  const [, startStr, endStr] = match;
  if (startStr === "" && endStr === "") {
    return { invalid: true };
  }
  if (fileSize === 0) {
    return { invalid: true };
  }

  let start;
  let end;
  if (startStr === "") {
    const suffixLength = Number(endStr);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { invalid: true };
    }
    start = Math.max(0, fileSize - suffixLength);
    end = fileSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === "" ? fileSize - 1 : Math.min(Number(endStr), fileSize - 1);
  }

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= fileSize || end < start) {
    return { invalid: true };
  }

  return { invalid: false, start, end };
}

function sendTextError(res, status, text, isAdminOrApi = false) {
  if (res.writableEnded) return;
  res.writeHead(status, {
    ...getSecurityHeaders({ isAdminOrApi }),
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(Buffer.byteLength(text)),
  });
  res.end(text);
}

function streamFile(req, res, filePath, start, end) {
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream =
    start !== undefined && end !== undefined
      ? fs.createReadStream(filePath, { start, end })
      : fs.createReadStream(filePath);

  const cleanup = () => {
    if (!stream.destroyed) stream.destroy();
  };

  res.on("close", cleanup);
  stream.on("error", () => {
    if (!res.headersSent) {
      sendTextError(res, 500, "Internal Server Error");
    } else if (!res.writableEnded) {
      res.destroy();
    }
  });
  stream.pipe(res);
}

async function resolveStaticTarget(relPosixPath, resolvedDistDir, resolvedServerDataDir) {
  const candidates = [];

  if (
    resolvedServerDataDir &&
    (relPosixPath === "data/studio-data.json" || relPosixPath === "data/studio-seed.js")
  ) {
    const fileName = path.posix.basename(relPosixPath);
    candidates.push({
      root: resolvedServerDataDir,
      target: path.resolve(resolvedServerDataDir, fileName),
    });
  } else if (resolvedServerDataDir && relPosixPath.startsWith("assets/uploads/")) {
    const uploadRel = relPosixPath.slice("assets/uploads/".length);
    const uploadsRoot = path.resolve(resolvedServerDataDir, "uploads");
    candidates.push({
      root: uploadsRoot,
      target: path.resolve(uploadsRoot, uploadRel),
    });
  }

  candidates.push({
    root: resolvedDistDir,
    target: path.resolve(resolvedDistDir, relPosixPath),
  });

  for (const cand of candidates) {
    if (cand.target !== cand.root && !cand.target.startsWith(cand.root + path.sep)) {
      return { forbidden: true };
    }
    let stat;
    try {
      stat = await fsp.stat(cand.target);
    } catch (err) {
      if (err && err.code === "ENOENT") continue;
      throw err;
    }
    if (!stat.isFile()) continue;

    const realRoot = await fsp.realpath(cand.root);
    const realFile = await fsp.realpath(cand.target);
    if (!realFile.startsWith(realRoot + path.sep)) {
      return { forbidden: true };
    }
    return { forbidden: false, stat, realFile };
  }

  return null;
}

/**
 * Creates a static file handler checking serverDataDir first for dynamic data/uploads, then distDir.
 * Supports Range requests, If-Modified-Since (304), /admin/ -> /admin redirect, and strict security headers.
 * @param {object} options
 * @param {string} options.distDir
 * @param {string} [options.serverDataDir]
 */
export function createStaticHandler({ distDir, serverDataDir }) {
  const resolvedDistDir = path.resolve(distDir);
  const resolvedServerDataDir = serverDataDir ? path.resolve(serverDataDir) : "";

  return async function handleStatic(req, res, rawPathname) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
    }

    const qIdx = rawPathname.indexOf("?");
    const cleanRawPath = qIdx === -1 ? rawPathname : rawPathname.slice(0, qIdx);

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(cleanRawPath);
    } catch {
      return sendJson(res, 400, { ok: false, error: "Некорректный URL" });
    }

    if (
      decodedPath.includes("\0") ||
      decodedPath.includes("\\") ||
      decodedPath.split("/").includes("..")
    ) {
      return sendJson(res, 403, { ok: false, error: "Доступ запрещён" });
    }

    if (decodedPath === "/admin/") {
      res.writeHead(302, {
        ...getSecurityHeaders({ isAdminOrApi: true }),
        Location: "/admin",
        "Cache-Control": "no-store",
        "Content-Length": "0",
      });
      res.end();
      return;
    }

    let relPosixPath;
    if (decodedPath === "/" || decodedPath === "") {
      relPosixPath = "index.html";
    } else if (decodedPath === "/admin") {
      relPosixPath = "admin.html";
    } else {
      relPosixPath = decodedPath.replace(/^\/+/, "");
    }

    const segments = relPosixPath.split("/");
    if (
      !relPosixPath ||
      segments.some((seg) => seg.startsWith(".") || seg.endsWith(".") || seg.endsWith(" "))
    ) {
      return sendJson(res, 403, { ok: false, error: "Доступ запрещён" });
    }

    const resolved = await resolveStaticTarget(relPosixPath, resolvedDistDir, resolvedServerDataDir);
    if (resolved?.forbidden) {
      return sendJson(res, 403, { ok: false, error: "Доступ запрещён" });
    }
    if (!resolved) {
      return sendTextError(res, 404, "Not Found", relPosixPath === "admin.html");
    }

    const { stat, realFile } = resolved;
    const ext = path.extname(realFile).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const cacheControl = getCacheControl(relPosixPath, ext);
    const isAdminHtml = relPosixPath === "admin.html";
    const isSvg = ext === ".svg";

    const baseHeaders = {
      ...getSecurityHeaders({ isAdminOrApi: isAdminHtml, isSvg }),
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      "Cache-Control": cacheControl,
      "Last-Modified": stat.mtime.toUTCString(),
    };
    if (isAdminHtml) {
      baseHeaders["Pragma"] = "no-cache";
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const parsed = parseByteRange(rangeHeader, stat.size);
      if (parsed && parsed.invalid) {
        res.writeHead(416, {
          ...baseHeaders,
          "Content-Range": `bytes */${stat.size}`,
          "Content-Length": "0",
        });
        res.end();
        return;
      }
      if (parsed) {
        const chunkLen = parsed.end - parsed.start + 1;
        res.writeHead(206, {
          ...baseHeaders,
          "Content-Range": `bytes ${parsed.start}-${parsed.end}/${stat.size}`,
          "Content-Length": String(chunkLen),
        });
        streamFile(req, res, realFile, parsed.start, parsed.end);
        return;
      }
    }

    const ims = req.headers["if-modified-since"];
    if (ims && !isAdminHtml && !relPosixPath.startsWith("data/")) {
      const imsMs = Date.parse(String(ims));
      if (Number.isFinite(imsMs) && Math.floor(stat.mtimeMs / 1000) <= Math.floor(imsMs / 1000)) {
        res.writeHead(304, {
          ...baseHeaders,
        });
        res.end();
        return;
      }
    }

    res.writeHead(200, {
      ...baseHeaders,
      "Content-Length": String(stat.size),
    });
    streamFile(req, res, realFile);
  };
}
