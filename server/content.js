import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { HttpError, createMutex, writeFileAtomic, writeFileAtomicSync } from "./utils.js";

const MAX_BACKUPS = 10;

function hasUnsafeControlOrBackslash(str) {
  return /[\x00-\x1f\x7f\\]/.test(str);
}

function isSafeRelativeAssetsPath(trimmed) {
  if (!trimmed.startsWith("assets/") || trimmed.startsWith("assets//")) return false;
  const pathPart = trimmed.split(/[?#]/)[0];
  const segments = pathPart.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === ".." || seg.endsWith(".") || seg.endsWith(" "))) {
    return false;
  }
  return true;
}

/**
 * Sanitizes external or relative links (only https:, http:, or relative assets/... without traversal).
 * @param {unknown} rawUrl
 * @returns {string}
 */
export function sanitizeHref(rawUrl) {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed || hasUnsafeControlOrBackslash(trimmed)) return "";
  if (isSafeRelativeAssetsPath(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return trimmed;
    }
  } catch {
    return "";
  }
  return "";
}

/**
 * Sanitizes media source paths (only relative assets/... without traversal, or https:/http:).
 * Never allows javascript:, vbscript:, data:text/html, or data:image/svg+xml.
 * @param {unknown} rawUrl
 * @returns {string}
 */
export function sanitizeMediaSrc(rawUrl) {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed || hasUnsafeControlOrBackslash(trimmed)) return "";
  if (isSafeRelativeAssetsPath(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return trimmed;
    }
  } catch {
    return "";
  }
  return "";
}

function sanitizePriceSheet(rawSheet) {
  if (typeof rawSheet !== "string") return "";
  const trimmed = rawSheet.trim();
  if (!trimmed) return "";
  if (/^[a-z0-9-]+$/i.test(trimmed)) return trimmed;
  return sanitizeHref(trimmed);
}

function isPlainObject(val) {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

function validateServiceItem(srv, index) {
  if (!isPlainObject(srv)) {
    throw new HttpError(400, `Элемент services[${index}] должен быть объектом`);
  }
  if (typeof srv.id !== "string" || srv.id.trim().length === 0) {
    throw new HttpError(400, `Поле services[${index}].id обязательно`);
  }
  if (typeof srv.title !== "string") {
    throw new HttpError(400, `Поле services[${index}].title должно быть строкой`);
  }

  const out = { ...srv, id: srv.id.trim() };

  if (out.groups !== undefined) {
    if (!Array.isArray(out.groups) || !out.groups.every((g) => typeof g === "string")) {
      throw new HttpError(400, `Поле services[${index}].groups должно быть массивом строк`);
    }
  }

  if (out.rates !== undefined) {
    if (!Array.isArray(out.rates)) {
      throw new HttpError(400, `Поле services[${index}].rates должно быть массивом`);
    }
    out.rates = out.rates.map((rate, rIdx) => {
      if (!Array.isArray(rate) || rate.length !== 2 || typeof rate[0] !== "string") {
        throw new HttpError(400, `Некорректный формат тарифа services[${index}].rates[${rIdx}]`);
      }
      const price = rate[1];
      if (price === null) return [rate[0], null];
      if (typeof price === "number" && Number.isFinite(price) && price >= 0) {
        return [rate[0], price];
      }
      if (
        Array.isArray(price) &&
        price.length === 2 &&
        typeof price[0] === "number" &&
        Number.isFinite(price[0]) &&
        price[0] >= 0 &&
        typeof price[1] === "number" &&
        Number.isFinite(price[1]) &&
        price[1] >= 0
      ) {
        return [rate[0], [price[0], price[1]]];
      }
      throw new HttpError(400, `Некорректная цена в services[${index}].rates[${rIdx}]`);
    });
  }

  if (out.schedule !== undefined) {
    if (
      !Array.isArray(out.schedule) ||
      !out.schedule.every(
        (pair) => Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string"
      )
    ) {
      throw new HttpError(400, `Поле services[${index}].schedule должно быть массивом пар строк`);
    }
  }

  if (out.notes !== undefined) {
    if (!Array.isArray(out.notes) || !out.notes.every((n) => typeof n === "string")) {
      throw new HttpError(400, `Поле services[${index}].notes должно быть массивом строк`);
    }
  }

  if (out.photos !== undefined) {
    if (!Array.isArray(out.photos)) {
      throw new HttpError(400, `Поле services[${index}].photos должно быть массивом`);
    }
    out.photos = out.photos.map((ph, pIdx) => {
      if (!isPlainObject(ph)) {
        throw new HttpError(400, `Элемент services[${index}].photos[${pIdx}] должен быть объектом`);
      }
      const cleaned = { ...ph };
      if (cleaned.src !== undefined) cleaned.src = sanitizeMediaSrc(cleaned.src);
      if (cleaned.url !== undefined) cleaned.url = sanitizeMediaSrc(cleaned.url);
      return cleaned;
    });
  }

  if (out.videos !== undefined) {
    if (!Array.isArray(out.videos)) {
      throw new HttpError(400, `Поле services[${index}].videos должно быть массивом`);
    }
    out.videos = out.videos.map((v, vIdx) => {
      if (!isPlainObject(v)) {
        throw new HttpError(400, `Элемент services[${index}].videos[${vIdx}] должен быть объектом`);
      }
      const cleaned = { ...v };
      if (cleaned.src !== undefined) cleaned.src = sanitizeMediaSrc(cleaned.src);
      if (cleaned.poster !== undefined) cleaned.poster = sanitizeMediaSrc(cleaned.poster);
      return cleaned;
    });
  }

  if (out.priceSheet !== undefined) {
    out.priceSheet = sanitizePriceSheet(out.priceSheet);
  }
  if (out.allowMultipleRates !== undefined) {
    out.allowMultipleRates = Boolean(out.allowMultipleRates);
  }

  return out;
}

/**
 * Validates and sanitizes the structure and URLs of studio-data.json.
 * @param {unknown} payload
 * @returns {Record<string, unknown>}
 */
export function validateStudioData(payload) {
  if (!isPlainObject(payload)) {
    throw new HttpError(400, "Тело данных должно быть JSON-объектом");
  }
  const data = /** @type {Record<string, unknown>} */ (structuredClone(payload));
  const validVersion =
    (typeof data.version === "number" && Number.isFinite(data.version)) ||
    (typeof data.version === "string" && data.version.trim().length > 0);
  if (!validVersion) {
    throw new HttpError(400, "Поле version обязательно");
  }
  if (!Array.isArray(data.services)) {
    throw new HttpError(400, "Поле services должно быть массивом");
  }
  if (!isPlainObject(data.hero)) {
    throw new HttpError(400, "Поле hero должно быть объектом");
  }
  if (!isPlainObject(data.studio)) {
    throw new HttpError(400, "Поле studio должно быть объектом");
  }

  if (isPlainObject(data.meta) && data.meta.ogUrl !== undefined) {
    data.meta.ogUrl = sanitizeHref(data.meta.ogUrl);
  }

  if (data.hero.slides !== undefined) {
    if (!Array.isArray(data.hero.slides)) {
      throw new HttpError(400, "Поле hero.slides должно быть массивом");
    }
    data.hero.slides = data.hero.slides.map((slide, idx) => {
      if (!isPlainObject(slide)) {
        throw new HttpError(400, `Элемент hero.slides[${idx}] должен быть объектом`);
      }
      const next = { ...slide };
      if (next.image !== undefined) next.image = sanitizeMediaSrc(next.image);
      if (next.mobileImage !== undefined) next.mobileImage = sanitizeMediaSrc(next.mobileImage);
      return next;
    });
  }

  if (isPlainObject(data.coursesSection) && data.coursesSection.machineImage !== undefined) {
    data.coursesSection.machineImage = sanitizeMediaSrc(data.coursesSection.machineImage);
  }

  const st = data.studio;
  for (const mediaKey of ["logoImage", "maxQrImage", "vkQrImage"]) {
    if (st[mediaKey] !== undefined) st[mediaKey] = sanitizeMediaSrc(st[mediaKey]);
  }
  for (const hrefKey of ["mapUrl", "maxPersonalUrl", "maxChannelUrl", "vkChannelUrl"]) {
    if (st[hrefKey] !== undefined) st[hrefKey] = sanitizeHref(st[hrefKey]);
  }

  if (data.categories !== undefined) {
    if (
      !Array.isArray(data.categories) ||
      !data.categories.every((c) => isPlainObject(c) && typeof c.id === "string" && typeof c.label === "string")
    ) {
      throw new HttpError(400, "Поле categories должно быть массивом объектов { id, label }");
    }
  }

  if (isPlainObject(data.discountsSection) && data.discountsSection.cards !== undefined) {
    if (!Array.isArray(data.discountsSection.cards) || !data.discountsSection.cards.every(isPlainObject)) {
      throw new HttpError(400, "Поле discountsSection.cards должно быть массивом объектов");
    }
  }

  data.services = data.services.map((srv, idx) => validateServiceItem(srv, idx));
  return data;
}

/**
 * Creates the content storage manager storing working files and rotated backups in serverDataDir.
 * Mirrors to dist/data/ on best-effort basis when dist/data/ exists and is writable.
 * @param {object} options
 * @param {string} options.distDir
 * @param {string} options.serverDataDir
 */
export function createContentManager({ distDir, serverDataDir, mirrorToDist = false }) {
  const dataPath = path.join(serverDataDir, "studio-data.json");
  const seedPath = path.join(serverDataDir, "studio-seed.js");
  const defaultPath = path.join(serverDataDir, "studio-default.json");
  const backupsDir = path.join(serverDataDir, "backups");
  const distDataDir = path.join(distDir, "data");
  const distDataPath = path.join(distDataDir, "studio-data.json");
  const distSeedPath = path.join(distDataDir, "studio-seed.js");
  const withLock = createMutex();
  let backupSeq = 0;

  // Bootstrap working data and default snapshot from dist/data/studio-data.json if needed.
  if (fs.existsSync(distDataPath)) {
    try {
      const originalRaw = fs.readFileSync(distDataPath, "utf8");
      const parsed = JSON.parse(originalRaw);
      const formatted = JSON.stringify(parsed, null, 2) + "\n";

      if (!fs.existsSync(dataPath)) {
        writeFileAtomicSync(dataPath, formatted);
        writeFileAtomicSync(seedPath, `window.__STUDIO_DATA__ = ${JSON.stringify(parsed, null, 2)};\n`);
      }
      if (!fs.existsSync(defaultPath)) {
        writeFileAtomicSync(defaultPath, formatted);
      }
    } catch {
      // ignore unreadable or malformed dist seed during boot
    }
  } else if (fs.existsSync(dataPath) && !fs.existsSync(defaultPath)) {
    try {
      const raw = fs.readFileSync(dataPath, "utf8");
      JSON.parse(raw);
      writeFileAtomicSync(defaultPath, raw);
    } catch {
      // ignore
    }
  }

  async function writeDataAndSeed(dataObj) {
    const jsonText = JSON.stringify(dataObj, null, 2) + "\n";
    const seedText = `window.__STUDIO_DATA__ = ${JSON.stringify(dataObj, null, 2)};\n`;
    await writeFileAtomic(dataPath, jsonText);
    await writeFileAtomic(seedPath, seedText);

    // Mirror into dist/data/ when mirrorToDist is enabled (default server mode, skipped in custom-dir tests).
    if (mirrorToDist && fs.existsSync(distDataDir)) {
      try {
        await writeFileAtomic(distDataPath, jsonText);
        await writeFileAtomic(distSeedPath, seedText);
      } catch {
        // Ignore read-only dist errors so serverDataDir stays authoritative.
      }
    }
  }

  async function createRotatedBackup(rawJson) {
    await fsp.mkdir(backupsDir, { recursive: true, mode: 0o700 });
    backupSeq = (backupSeq + 1) % 10000;
    const stamp = `${String(Date.now()).padStart(15, "0")}-${String(backupSeq).padStart(4, "0")}`;
    const backupFile = path.join(backupsDir, `studio-${stamp}.json`);
    await writeFileAtomic(backupFile, rawJson);

    const entries = await fsp.readdir(backupsDir, { withFileTypes: true });
    const files = entries
      .filter((e) => e.isFile() && e.name.startsWith("studio-") && e.name.endsWith(".json"))
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a));

    if (files.length > MAX_BACKUPS) {
      for (const staleName of files.slice(MAX_BACKUPS)) {
        await fsp.unlink(path.join(backupsDir, staleName)).catch(() => {});
      }
    }
  }

  async function getContent() {
    for (const candidate of [dataPath, distDataPath]) {
      try {
        const raw = await fsp.readFile(candidate, "utf8");
        return JSON.parse(raw);
      } catch (err) {
        if (err && err.code === "ENOENT") continue;
        throw err;
      }
    }
    throw new HttpError(404, "Файл studio-data.json не найден");
  }

  async function saveContent(payload) {
    const validated = validateStudioData(payload);

    return withLock(async () => {
      if (fs.existsSync(dataPath)) {
        const previousRaw = await fsp.readFile(dataPath, "utf8");
        if (!fs.existsSync(defaultPath)) {
          await writeFileAtomic(defaultPath, previousRaw);
        }
        await createRotatedBackup(previousRaw);
      } else if (fs.existsSync(distDataPath) && !fs.existsSync(defaultPath)) {
        const distRaw = await fsp.readFile(distDataPath, "utf8");
        await writeFileAtomic(defaultPath, distRaw);
      }

      const nextData = {
        ...validated,
        updatedAt: new Date().toISOString(),
      };

      if (!fs.existsSync(defaultPath)) {
        await writeFileAtomic(defaultPath, JSON.stringify(nextData, null, 2) + "\n");
      }

      await writeDataAndSeed(nextData);
      return { ok: true, data: nextData };
    });
  }

  async function resetContent() {
    return withLock(async () => {
      let rawDefault;
      try {
        rawDefault = await fsp.readFile(defaultPath, "utf8");
      } catch (err) {
        if (err && err.code === "ENOENT") {
          throw new HttpError(404, "Исходная резервная копия не найдена");
        }
        throw err;
      }

      if (fs.existsSync(dataPath)) {
        const previousRaw = await fsp.readFile(dataPath, "utf8");
        await createRotatedBackup(previousRaw);
      }

      const defaultData = validateStudioData(JSON.parse(rawDefault));
      await writeDataAndSeed(defaultData);
      return { ok: true, data: defaultData };
    });
  }

  return {
    getContent,
    saveContent,
    resetContent,
    paths: { dataPath, seedPath, defaultPath, backupsDir, distDataPath, distSeedPath },
  };
}
