import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { HttpError } from "./utils.js";

export const PHOTO_EXTS = new Set([".webp", ".jpg", ".jpeg", ".png", ".avif", ".gif"]);
export const VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v"]);
export const ALL_MEDIA_EXTS = new Set([...PHOTO_EXTS, ...VIDEO_EXTS]);

const MAX_HEADER_BYTES = 16 * 1024;
const MAX_FIELD_BYTES = 64 * 1024;
const DEFAULT_MAX_PARTS = 20;

/**
 * Extracts boundary string from a multipart/form-data Content-Type header.
 * @param {string | undefined} contentType
 * @returns {string}
 */
export function extractBoundary(contentType) {
  if (!contentType || typeof contentType !== "string") {
    throw new HttpError(400, "Отсутствует заголовок Content-Type");
  }
  const lower = contentType.toLowerCase();
  if (!lower.startsWith("multipart/form-data")) {
    throw new HttpError(400, "Ожидается multipart/form-data");
  }
  const match = contentType.match(/;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i);
  const boundary = match ? (match[1] || match[2] || "").trim() : "";
  if (!boundary || boundary.length > 200) {
    throw new HttpError(400, "Некорректный boundary в multipart/form-data");
  }
  return boundary;
}

function parsePartHeaders(headerBlock) {
  const headers = {};
  for (const line of headerBlock.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
  }
  const disp = headers["content-disposition"] || "";
  const nameMatch = disp.match(/(?:^|;)\s*name=(?:"([^"]*)"|([^;\s]*))/i);
  const fileMatch = disp.match(/(?:^|;)\s*filename=(?:"([^"]*)"|([^;\s]*))/i);
  let filename;
  if (fileMatch) {
    const rawName = (fileMatch[1] ?? fileMatch[2] ?? "").replace(/\\/g, "/");
    filename = rawName === "" ? "" : path.posix.basename(rawName);
  } else {
    const starMatch = disp.match(/(?:^|;)\s*filename\*=UTF-8''([^;\s]+)/i);
    if (starMatch) {
      try {
        filename = path.posix.basename(decodeURIComponent(starMatch[1]).replace(/\\/g, "/"));
      } catch {
        filename = "upload";
      }
    }
  }
  return {
    name: nameMatch ? nameMatch[1] ?? nameMatch[2] ?? "" : "",
    filename,
    contentType: (headers["content-type"] || "").split(";")[0].trim().toLowerCase(),
  };
}

function validatePartMimeAndExt(fieldName, filename, contentType) {
  if (fieldName !== "file" && fieldName !== "poster") {
    throw new HttpError(400, `Неподдерживаемое файловое поле: ${fieldName}`);
  }
  const ext = path.extname(filename).toLowerCase();
  if (fieldName === "poster") {
    if (!PHOTO_EXTS.has(ext)) {
      throw new HttpError(400, `Неподдерживаемый формат постера: ${ext || "без расширения"}`);
    }
  } else if (!ALL_MEDIA_EXTS.has(ext)) {
    throw new HttpError(400, `Неподдерживаемый формат файла: ${ext || "без расширения"}`);
  }

  if (contentType) {
    if (contentType === "image/svg+xml" || contentType.startsWith("text/") || contentType.includes("javascript")) {
      throw new HttpError(400, `Запрещённый MIME-тип файла: ${contentType}`);
    }
    const isPhotoExt = PHOTO_EXTS.has(ext);
    const isVideoExt = VIDEO_EXTS.has(ext);
    if (isPhotoExt && !contentType.startsWith("image/") && contentType !== "application/octet-stream") {
      throw new HttpError(400, `MIME-тип ${contentType} не соответствует изображению`);
    }
    if (
      isVideoExt &&
      !contentType.startsWith("video/") &&
      contentType !== "application/octet-stream" &&
      contentType !== "application/mp4"
    ) {
      throw new HttpError(400, `MIME-тип ${contentType} не соответствует видео`);
    }
  }
  return ext;
}

function writeStreamChunk(ws, chunk) {
  return new Promise((resolve, reject) => {
    if (ws.destroyed) {
      reject(new Error("WriteStream destroyed"));
      return;
    }
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      ws.off("error", onError);
      ws.off("drain", onDrain);
    };
    ws.on("error", onError);
    if (ws.write(chunk)) {
      cleanup();
      resolve();
    } else {
      ws.once("drain", onDrain);
    }
  });
}

function finishStream(ws) {
  return new Promise((resolve, reject) => {
    if (ws.writableFinished) {
      resolve();
      return;
    }
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onFinish = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      ws.off("error", onError);
      ws.off("finish", onFinish);
    };
    ws.on("error", onError);
    ws.on("finish", onFinish);
    ws.end();
  });
}

/**
 * Streams and parses a multipart/form-data upload into temp files inside tempDir.
 * Enforces maxParts and byte limits, automatically cleaning up temp files on error.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {object} options
 * @param {string} options.tempDir
 * @param {number} options.maxBytes
 * @param {number} [options.maxParts]
 * @returns {Promise<{ fields: Record<string, string>, files: Record<string, { tempPath: string, originalName: string, ext: string, contentType: string, size: number }> }>}
 */
export async function parseMultipartUpload(req, { tempDir, maxBytes, maxParts = DEFAULT_MAX_PARTS }) {
  const boundary = extractBoundary(req.headers["content-type"]);
  const contentLength = Number(req.headers["content-length"]);
  if (Number.isFinite(contentLength) && contentLength > maxBytes + 1024 * 1024) {
    req.pause();
    throw new HttpError(413, "Размер загрузки превышает допустимый лимит", { closeConnection: true });
  }

  await fsp.mkdir(tempDir, { recursive: true, mode: 0o700 });

  const firstBoundary = Buffer.from(`--${boundary}`, "utf8");
  const nextBoundary = Buffer.from(`\r\n--${boundary}`, "utf8");
  const headerEndMarker = Buffer.from("\r\n\r\n", "utf8");

  const fields = {};
  const files = {};
  const createdTempPaths = [];

  let state = "PREAMBLE";
  let pending = Buffer.alloc(0);
  let currentPart = null;
  let totalBytes = 0;
  let partCount = 0;

  async function openPart(meta) {
    partCount += 1;
    if (partCount > maxParts) {
      throw new HttpError(400, `Превышено максимальное число частей multipart (${maxParts})`);
    }
    if (!meta.name) {
      throw new HttpError(400, "Отсутствует имя поля multipart");
    }
    if (meta.filename !== undefined) {
      if (meta.filename === "") {
        currentPart = { type: "discard", name: meta.name };
        return;
      }
      if (files[meta.name]) {
        throw new HttpError(400, `Дублирующееся файловое поле: ${meta.name}`);
      }
      const ext = validatePartMimeAndExt(meta.name, meta.filename, meta.contentType);
      const tempPath = path.join(tempDir, `.tmp-${process.pid}-${crypto.randomUUID()}${ext}`);
      const ws = fs.createWriteStream(tempPath, { mode: 0o600 });
      ws.on("error", () => {});
      createdTempPaths.push(tempPath);
      currentPart = {
        type: "file",
        name: meta.name,
        tempPath,
        originalName: meta.filename,
        ext,
        contentType: meta.contentType,
        size: 0,
        ws,
      };
    } else {
      currentPart = {
        type: "field",
        name: meta.name,
        chunks: [],
        size: 0,
      };
    }
  }

  async function writeCurrentPart(slice) {
    if (!currentPart || slice.length === 0 || currentPart.type === "discard") return;
    if (currentPart.type === "field") {
      currentPart.size += slice.length;
      if (currentPart.size > MAX_FIELD_BYTES) {
        throw new HttpError(400, "Текстовое поле слишком большое");
      }
      currentPart.chunks.push(Buffer.from(slice));
      return;
    }
    currentPart.size += slice.length;
    await writeStreamChunk(currentPart.ws, slice);
  }

  async function closeCurrentPart() {
    if (!currentPart) return;
    const part = currentPart;
    currentPart = null;
    if (part.type === "field") {
      fields[part.name] = Buffer.concat(part.chunks).toString("utf8");
    } else if (part.type === "file") {
      await finishStream(part.ws);
      files[part.name] = {
        tempPath: part.tempPath,
        originalName: part.originalName,
        ext: part.ext,
        contentType: part.contentType,
        size: part.size,
      };
    }
  }

  async function cleanupAllTemps() {
    if (currentPart && currentPart.type === "file" && currentPart.ws) {
      currentPart.ws.destroy();
      currentPart = null;
    }
    for (const p of createdTempPaths) {
      await fsp.unlink(p).catch(() => {});
    }
  }

  try {
    for await (const chunk of req) {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes + 1024 * 1024) {
        req.pause();
        throw new HttpError(413, "Размер загрузки превышает допустимый лимит", { closeConnection: true });
      }

      let buf = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      pending = Buffer.alloc(0);

      while (state !== "DONE") {
        if (state === "PREAMBLE") {
          const idx = buf.indexOf(firstBoundary);
          if (idx === -1) {
            const keep = Math.min(buf.length, firstBoundary.length - 1);
            pending = keep > 0 ? Buffer.from(buf.subarray(buf.length - keep)) : Buffer.alloc(0);
            break;
          }
          if (buf.length < idx + firstBoundary.length + 2) {
            pending = Buffer.from(buf.subarray(idx));
            break;
          }
          const b0 = buf[idx + firstBoundary.length];
          const b1 = buf[idx + firstBoundary.length + 1];
          if (b0 === 0x0d && b1 === 0x0a) {
            buf = buf.subarray(idx + firstBoundary.length + 2);
            state = "HEADERS";
            continue;
          }
          if (b0 === 0x2d && b1 === 0x2d) {
            state = "DONE";
            break;
          }
          buf = buf.subarray(idx + firstBoundary.length);
          continue;
        }

        if (state === "HEADERS") {
          const hEnd = buf.indexOf(headerEndMarker);
          if (hEnd === -1) {
            if (buf.length > MAX_HEADER_BYTES) {
              throw new HttpError(400, "Заголовок части multipart слишком большой");
            }
            pending = Buffer.from(buf);
            break;
          }
          const headerText = buf.subarray(0, hEnd).toString("utf8");
          const meta = parsePartHeaders(headerText);
          await openPart(meta);
          buf = buf.subarray(hEnd + 4);
          state = "BODY";
          continue;
        }

        if (state === "BODY") {
          const idx = buf.indexOf(nextBoundary);
          if (idx === -1) {
            const safeLen = buf.length - (nextBoundary.length - 1);
            if (safeLen > 0) {
              await writeCurrentPart(buf.subarray(0, safeLen));
              pending = Buffer.from(buf.subarray(safeLen));
            } else {
              pending = Buffer.from(buf);
            }
            break;
          }

          if (buf.length < idx + nextBoundary.length + 2) {
            if (idx > 0) {
              await writeCurrentPart(buf.subarray(0, idx));
            }
            pending = Buffer.from(buf.subarray(idx));
            break;
          }

          const after = idx + nextBoundary.length;
          const b0 = buf[after];
          const b1 = buf[after + 1];

          if (b0 === 0x2d && b1 === 0x2d) {
            if (idx > 0) {
              await writeCurrentPart(buf.subarray(0, idx));
            }
            await closeCurrentPart();
            state = "DONE";
            break;
          }

          if (b0 === 0x0d && b1 === 0x0a) {
            if (idx > 0) {
              await writeCurrentPart(buf.subarray(0, idx));
            }
            await closeCurrentPart();
            buf = buf.subarray(after + 2);
            state = "HEADERS";
            continue;
          }

          await writeCurrentPart(buf.subarray(0, after));
          buf = buf.subarray(after);
          continue;
        }
      }
    }

    if (state !== "DONE") {
      throw new HttpError(400, "Незавершённый multipart-запрос");
    }

    const totalFileBytes =
      (files.file ? files.file.size : 0) + (files.poster ? files.poster.size : 0);
    if (totalFileBytes > maxBytes) {
      throw new HttpError(413, "Размер загружаемых файлов превышает допустимый лимит", {
        closeConnection: true,
      });
    }

    return { fields, files };
  } catch (err) {
    await cleanupAllTemps();
    throw err;
  }
}
