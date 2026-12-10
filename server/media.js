import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { ALL_MEDIA_EXTS, PHOTO_EXTS, VIDEO_EXTS, parseMultipartUpload } from "./multipart.js";
import { HttpError, createMutex } from "./utils.js";

const VALID_KINDS = new Set(["photo", "video", "asset"]);
const DEFAULT_MAX_TOTAL_UPLOADS_BYTES = 1024 * 1024 * 1024; // 1 GB
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IMAGE_FTYP_BRANDS = new Set(["avif", "avis", "mif1", "msf1", "heic", "heix", "hevc", "hevx"]);

const uploadQuotaMutex = createMutex();

/**
 * Checks whether the leading magic bytes of a file match the expected media extension.
 * @param {string} filePath
 * @param {string} ext
 * @returns {Promise<boolean>}
 */
export async function verifyMediaMagicBytes(filePath, ext) {
  const fh = await fsp.open(filePath, "r");
  try {
    const buf = Buffer.alloc(64);
    const { bytesRead } = await fh.read(buf, 0, 64, 0);
    if (bytesRead <= 0) return false;
    const head = buf.subarray(0, bytesRead);

    switch (ext) {
      case ".jpg":
      case ".jpeg":
        return bytesRead >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
      case ".png":
        return bytesRead >= 8 && head.subarray(0, 8).equals(PNG_SIGNATURE);
      case ".gif": {
        if (bytesRead < 6) return false;
        const sig = head.subarray(0, 6).toString("ascii");
        return sig === "GIF87a" || sig === "GIF89a";
      }
      case ".webp":
        return (
          bytesRead >= 12 &&
          head.subarray(0, 4).toString("ascii") === "RIFF" &&
          head.subarray(8, 12).toString("ascii") === "WEBP"
        );
      case ".avif": {
        if (bytesRead < 12) return false;
        if (head.subarray(4, 8).toString("ascii") !== "ftyp") return false;
        const brands = head.subarray(8, bytesRead).toString("latin1");
        return brands.includes("avif") || brands.includes("avis");
      }
      case ".mp4":
      case ".m4v": {
        if (bytesRead < 12) return false;
        if (head.subarray(4, 8).toString("ascii") !== "ftyp") return false;
        const majorBrand = head.subarray(8, 12).toString("ascii").toLowerCase();
        return !IMAGE_FTYP_BRANDS.has(majorBrand);
      }
      case ".mov": {
        if (bytesRead < 12) return false;
        const atom = head.subarray(4, 8).toString("ascii");
        if (!["ftyp", "moov", "wide", "mdat", "free", "skip"].includes(atom)) return false;
        if (atom === "ftyp") {
          const majorBrand = head.subarray(8, 12).toString("ascii").toLowerCase();
          return !IMAGE_FTYP_BRANDS.has(majorBrand);
        }
        return true;
      }
      case ".webm":
        return (
          bytesRead >= 4 &&
          head[0] === 0x1a &&
          head[1] === 0x45 &&
          head[2] === 0xdf &&
          head[3] === 0xa3
        );
      default:
        return false;
    }
  } finally {
    await fh.close();
  }
}

async function getDirectoryTotalBytes(dir) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === "ENOENT") return 0;
    throw err;
  }
  let total = 0;
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    try {
      const stat = await fsp.stat(path.join(dir, entry.name));
      total += stat.size;
    } catch {
      // ignore concurrent unlink
    }
  }
  return total;
}

/**
 * Cleans stale temporary files in serverDataDir/tmp and migrates any legacy dist/assets/uploads files.
 * @param {object} options
 * @param {string} options.distDir
 * @param {string} options.serverDataDir
 */
export async function initMediaStorage({ distDir, serverDataDir }) {
  const tmpDir = path.join(serverDataDir, "tmp");
  const uploadsDir = path.join(serverDataDir, "uploads");
  await fsp.mkdir(tmpDir, { recursive: true, mode: 0o700 });
  await fsp.mkdir(uploadsDir, { recursive: true, mode: 0o755 });

  // Clean up stale temp files left by previous runs
  try {
    const tmpEntries = await fsp.readdir(tmpDir, { withFileTypes: true });
    for (const entry of tmpEntries) {
      if (entry.isFile() && entry.name.startsWith(".tmp-")) {
        await fsp.unlink(path.join(tmpDir, entry.name)).catch(() => {});
      }
    }
  } catch {
    // ignore cleanup error
  }

  // Non-destructive migration of legacy dist/assets/uploads into serverDataDir/uploads
  const legacyUploadsDir = path.join(distDir, "assets", "uploads");
  if (fs.existsSync(legacyUploadsDir)) {
    try {
      const entries = await fsp.readdir(legacyUploadsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith(".")) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!ALL_MEDIA_EXTS.has(ext)) continue;
        const src = path.join(legacyUploadsDir, entry.name);
        const dest = path.join(uploadsDir, entry.name);
        if (!fs.existsSync(dest)) {
          await fsp.copyFile(src, dest).catch(() => {});
        }
      }
    } catch {
      // ignore if dist/assets/uploads is inaccessible
    }
  }
}

/**
 * Handles multipart media upload using serverDataDir/tmp and storing results in serverDataDir/uploads/.
 * Validates kind, file magic bytes, poster rules, and total storage quota.
 * @param {import("node:http").IncomingMessage} req
 * @param {object} options
 * @param {string} options.serverDataDir
 * @param {string} [options.distDir]
 * @param {number} options.maxUploadBytes
 * @param {number} [options.maxTotalUploadsBytes]
 */
export async function handleMediaUpload(
  req,
  { serverDataDir, distDir = "", maxUploadBytes, maxTotalUploadsBytes = DEFAULT_MAX_TOTAL_UPLOADS_BYTES }
) {
  const tmpDir = path.join(serverDataDir, "tmp");
  const uploadsDir = path.join(serverDataDir, "uploads");
  await fsp.mkdir(uploadsDir, { recursive: true, mode: 0o755 });

  const { fields, files } = await parseMultipartUpload(req, {
    tempDir: tmpDir,
    maxBytes: maxUploadBytes,
  });

  const cleanupTemps = async () => {
    for (const part of Object.values(files)) {
      if (part?.tempPath) {
        await fsp.unlink(part.tempPath).catch(() => {});
      }
    }
  };

  try {
    const mainFile = files.file;
    if (!mainFile) {
      throw new HttpError(400, "Поле file обязательно");
    }
    if (mainFile.size <= 0) {
      throw new HttpError(400, "Загруженный файл пуст");
    }

    let kind = (fields.kind || "").trim().toLowerCase();
    if (kind === "image") kind = "photo";
    if (!kind) {
      kind = VIDEO_EXTS.has(mainFile.ext) ? "video" : "photo";
    }
    if (!VALID_KINDS.has(kind)) {
      throw new HttpError(400, "Недопустимое значение поля kind (ожидается photo, video или asset)");
    }

    if (kind === "photo" && !PHOTO_EXTS.has(mainFile.ext)) {
      throw new HttpError(400, `Файл ${mainFile.ext} не является поддерживаемым изображением`);
    }
    if (kind === "video" && !VIDEO_EXTS.has(mainFile.ext)) {
      throw new HttpError(400, `Файл ${mainFile.ext} не является поддерживаемым видео`);
    }
    if (kind === "asset" && !ALL_MEDIA_EXTS.has(mainFile.ext)) {
      throw new HttpError(400, `Неподдерживаемое расширение файла: ${mainFile.ext}`);
    }

    const posterFile = files.poster;
    if (posterFile && kind !== "video") {
      throw new HttpError(400, "Постер можно загружать только вместе с видео");
    }

    const validMainMagic = await verifyMediaMagicBytes(mainFile.tempPath, mainFile.ext);
    if (!validMainMagic) {
      throw new HttpError(400, `Содержимое файла не соответствует формату ${mainFile.ext}`);
    }

    if (posterFile && posterFile.size > 0) {
      const validPosterMagic = await verifyMediaMagicBytes(posterFile.tempPath, posterFile.ext);
      if (!validPosterMagic) {
        throw new HttpError(400, `Содержимое постера не соответствует формату ${posterFile.ext}`);
      }
    }

    const incomingBytes = mainFile.size + (posterFile && posterFile.size > 0 ? posterFile.size : 0);

    return await uploadQuotaMutex(async () => {
      const usedBytes =
        (await getDirectoryTotalBytes(uploadsDir)) +
        (distDir ? await getDirectoryTotalBytes(path.join(distDir, "assets", "uploads")) : 0);

      if (usedBytes + incomingBytes > maxTotalUploadsBytes) {
        throw new HttpError(413, "Превышена квота хранилища медиафайлов");
      }

      const stamp = Date.now();
      const rand = crypto.randomBytes(6).toString("hex");
      const filename = `${stamp}-${rand}${mainFile.ext}`;
      const finalPath = path.join(uploadsDir, filename);

      await fsp.rename(mainFile.tempPath, finalPath);
      mainFile.tempPath = "";

      let posterUrl = "";
      if (posterFile) {
        if (posterFile.size > 0) {
          const posterName = `${stamp}-${crypto.randomBytes(6).toString("hex")}-poster${posterFile.ext}`;
          const finalPosterPath = path.join(uploadsDir, posterName);
          await fsp.rename(posterFile.tempPath, finalPosterPath);
          posterFile.tempPath = "";
          posterUrl = `assets/uploads/${posterName}`;
        } else {
          await fsp.unlink(posterFile.tempPath).catch(() => {});
          posterFile.tempPath = "";
        }
      }

      return {
        ok: true,
        url: `assets/uploads/${filename}`,
        posterUrl,
        filename,
        size: mainFile.size,
        kind,
      };
    });
  } catch (err) {
    await cleanupTemps();
    throw err;
  }
}

async function scanMediaDirectory(dir, source, seenUrls, out) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === "ENOENT") return;
    throw err;
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.startsWith(".")) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!ALL_MEDIA_EXTS.has(ext)) continue;

    const url = `assets/${source}/${entry.name}`;
    if (seenUrls.has(url)) continue;

    const fullPath = path.join(dir, entry.name);
    let stat;
    try {
      stat = await fsp.stat(fullPath);
    } catch {
      continue;
    }

    const createdMs =
      typeof stat.birthtimeMs === "number" && stat.birthtimeMs > 0
        ? stat.birthtimeMs
        : stat.mtimeMs;

    seenUrls.add(url);
    out.push({
      url,
      name: entry.name,
      kind: VIDEO_EXTS.has(ext) ? "video" : "photo",
      size: stat.size,
      source,
      createdAt: new Date(createdMs).toISOString(),
    });
  }
}

/**
 * Lists media files across serverDataDir/uploads, legacy dist/assets/uploads, provided, and prices.
 * @param {object} options
 * @param {string} options.distDir
 * @param {string} options.serverDataDir
 */
export async function listMediaFiles({ distDir, serverDataDir }) {
  const files = [];
  const seenUrls = new Set();

  if (serverDataDir) {
    await scanMediaDirectory(path.join(serverDataDir, "uploads"), "uploads", seenUrls, files);
  }
  await scanMediaDirectory(path.join(distDir, "assets", "uploads"), "uploads", seenUrls, files);
  await scanMediaDirectory(path.join(distDir, "assets", "provided"), "provided", seenUrls, files);
  await scanMediaDirectory(path.join(distDir, "assets", "prices"), "prices", seenUrls, files);

  files.sort((a, b) => {
    if (a.source === "uploads" && b.source !== "uploads") return -1;
    if (a.source !== "uploads" && b.source === "uploads") return 1;
    return b.createdAt.localeCompare(a.createdAt);
  });

  return { ok: true, files };
}

async function unlinkIfInsideUploads(uploadsDir, filename) {
  const resolvedUploads = path.resolve(uploadsDir);
  const targetPath = path.resolve(resolvedUploads, filename);
  if (!targetPath.startsWith(resolvedUploads + path.sep)) {
    throw new HttpError(403, "Удаление разрешено только для загруженных файлов из assets/uploads/");
  }

  let lstat;
  try {
    lstat = await fsp.lstat(targetPath);
  } catch (err) {
    if (err && err.code === "ENOENT") return false;
    throw err;
  }

  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new HttpError(403, "Недопустимый тип цели для удаления");
  }

  const realUploadsDir = await fsp.realpath(resolvedUploads);
  const realTarget = await fsp.realpath(targetPath);
  if (!realTarget.startsWith(realUploadsDir + path.sep)) {
    throw new HttpError(403, "Удаление за пределами assets/uploads/ запрещено");
  }

  await fsp.unlink(realTarget);
  return true;
}

/**
 * Deletes an uploaded media file strictly within uploads/ (serverDataDir/uploads or legacy dist/assets/uploads).
 * @param {string} rawUrl
 * @param {object} options
 * @param {string} options.distDir
 * @param {string} options.serverDataDir
 */
export async function deleteMediaFile(rawUrl, { distDir, serverDataDir }) {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new HttpError(400, "Поле url обязательно");
  }

  let candidate = rawUrl.trim();
  if (candidate.includes("\0") || candidate.includes("\\") || candidate.includes("://")) {
    throw new HttpError(403, "Недопустимый путь к файлу");
  }
  candidate = candidate.split("?")[0].replace(/^\/+/, "");
  const segments = candidate.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === ".." || seg.endsWith(".") || seg.endsWith(" "))) {
    throw new HttpError(403, "Недопустимый путь к файлу");
  }

  if (!candidate.startsWith("assets/uploads/") || segments.length !== 3) {
    throw new HttpError(403, "Удаление разрешено только для загруженных файлов из assets/uploads/");
  }

  const filename = segments[2];
  if (filename.startsWith(".")) {
    throw new HttpError(403, "Недопустимое имя файла");
  }

  let deleted = false;
  if (serverDataDir) {
    deleted = (await unlinkIfInsideUploads(path.join(serverDataDir, "uploads"), filename)) || deleted;
  }

  const legacyDir = path.join(distDir, "assets", "uploads");
  if (fs.existsSync(legacyDir)) {
    try {
      deleted = (await unlinkIfInsideUploads(legacyDir, filename)) || deleted;
    } catch (err) {
      if (!deleted) throw err;
    }
  }

  if (!deleted) {
    throw new HttpError(404, "Файл не найден");
  }

  return { ok: true, url: candidate };
}
