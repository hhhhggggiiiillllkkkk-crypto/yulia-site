(() => {
  "use strict";

  const MAX_MEDIA_BYTES = 150 * 1024 * 1024;
  const HEALTH_TIMEOUT_MS = 6000;
  const LOCAL_FILE_DATA_KEY = "yu-l.local-file.data.v1";
  const LOCAL_IDB_NAME = "yu-l-local-media-db";
  const LOCAL_IDB_STORE = "files";
  const LOCAL_IDB_VERSION = 1;

  const PHOTO_EXTS = [".webp", ".jpg", ".jpeg", ".png", ".avif", ".gif"];
  const VIDEO_EXTS = [".mp4", ".webm", ".mov", ".m4v"];
  const ALL_MEDIA_EXTS = PHOTO_EXTS.concat(VIDEO_EXTS);

  let csrfToken = "";
  let confirmedServerMode = false;
  let pendingModeCheck = null;
  let localDbPromise = null;
  const localMemoryFallback = new Map();
  const localObjectUrlCache = new Map();
  const localObjectUrlPending = new Map();

  function isLocalFileProtocol() {
    return typeof location !== "undefined" && location.protocol === "file:";
  }

  function safeLocalGet(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return localMemoryFallback.get(key) ?? null;
    }
  }

  function safeLocalSet(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      localMemoryFallback.set(key, value);
    }
  }

  function safeLocalRemove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      localMemoryFallback.delete(key);
    }
  }

  function generateLocalId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function openLocalMediaDb() {
    if (localDbPromise) return localDbPromise;
    localDbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB недоступна в текущем браузере"));
        return;
      }
      const req = indexedDB.open(LOCAL_IDB_NAME, LOCAL_IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LOCAL_IDB_STORE)) {
          db.createObjectStore(LOCAL_IDB_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        localDbPromise = null;
        reject(req.error || new Error("Ошибка открытия IndexedDB"));
      };
    });
    return localDbPromise;
  }

  async function idbPut(record) {
    const db = await openLocalMediaDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(LOCAL_IDB_STORE, "readwrite");
      tx.objectStore(LOCAL_IDB_STORE).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error || new Error("Ошибка записи в IndexedDB"));
    });
  }

  async function idbGet(id) {
    const db = await openLocalMediaDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(LOCAL_IDB_STORE, "readonly");
      const req = tx.objectStore(LOCAL_IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error("Ошибка чтения из IndexedDB"));
    });
  }

  async function idbGetAll() {
    const db = await openLocalMediaDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(LOCAL_IDB_STORE, "readonly");
      const req = tx.objectStore(LOCAL_IDB_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error || new Error("Ошибка чтения списка из IndexedDB"));
    });
  }

  async function idbDelete(id) {
    const db = await openLocalMediaDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(LOCAL_IDB_STORE, "readwrite");
      tx.objectStore(LOCAL_IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Ошибка удаления из IndexedDB"));
    });
  }

  function cloneData(value) {
    if (typeof structuredClone === "function") {
      return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
  }

  function hasUnsafeControlOrBackslash(str) {
    return /[\x00-\x1f\x7f\\]/.test(str);
  }

  function isSafeRelativeAssetsPath(trimmed) {
    if (!trimmed.startsWith("assets/") || trimmed.startsWith("assets//")) return false;
    const pathPart = trimmed.split(/[?#]/)[0];
    const segments = pathPart.split("/");
    return !segments.some(
      (seg) => !seg || seg === "." || seg === ".." || seg.endsWith(".") || seg.endsWith(" ")
    );
  }

  function sanitizeHref(rawUrl) {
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

  function sanitizeMediaSrc(rawUrl, options = {}) {
    if (typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed || hasUnsafeControlOrBackslash(trimmed)) return "";
    if (options.allowIdb && trimmed.startsWith("idb://") && /^idb:\/\/[a-z0-9-]+$/i.test(trimmed)) {
      return trimmed;
    }
    if (isSafeRelativeAssetsPath(trimmed)) return trimmed;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return trimmed;
      }
      if (options.allowBlob && parsed.protocol === "blob:") {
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

  function isPlainObject(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
  }

  function validateStudioData(payload) {
    if (!isPlainObject(payload)) {
      throw new Error("Некорректная структура данных: ожидается объект");
    }
    const data = cloneData(payload);
    const validVersion =
      (typeof data.version === "number" && Number.isFinite(data.version)) ||
      (typeof data.version === "string" && data.version.trim().length > 0);
    if (!validVersion) {
      throw new Error("Отсутствует обязательное поле version");
    }
    if (!Array.isArray(data.services)) {
      throw new Error("Поле services должно быть массивом");
    }
    if (!isPlainObject(data.hero)) {
      throw new Error("Поле hero должно быть объектом");
    }
    if (!isPlainObject(data.studio)) {
      throw new Error("Поле studio должно быть объектом");
    }

    if (isPlainObject(data.meta) && data.meta.ogUrl !== undefined) {
      data.meta.ogUrl = sanitizeHref(data.meta.ogUrl);
    }

    const mediaOpts = { allowIdb: isLocalFileProtocol() };
    if (data.hero.slides !== undefined) {
      if (!Array.isArray(data.hero.slides)) {
        throw new Error("Поле hero.slides должно быть массивом");
      }
      data.hero.slides = data.hero.slides.map((slide, idx) => {
        if (!isPlainObject(slide)) {
          throw new Error(`Элемент hero.slides[${idx}] должен быть объектом`);
        }
        const next = { ...slide };
        if (next.image !== undefined) next.image = sanitizeMediaSrc(next.image, mediaOpts);
        if (next.mobileImage !== undefined) next.mobileImage = sanitizeMediaSrc(next.mobileImage, mediaOpts);
        return next;
      });
    }

    if (isPlainObject(data.coursesSection) && data.coursesSection.machineImage !== undefined) {
      data.coursesSection.machineImage = sanitizeMediaSrc(data.coursesSection.machineImage, mediaOpts);
    }

    for (const mediaKey of ["logoImage", "maxQrImage", "vkQrImage"]) {
      if (data.studio[mediaKey] !== undefined) {
        data.studio[mediaKey] = sanitizeMediaSrc(data.studio[mediaKey], mediaOpts);
      }
    }
    for (const hrefKey of ["mapUrl", "maxPersonalUrl", "maxChannelUrl", "vkChannelUrl"]) {
      if (data.studio[hrefKey] !== undefined) {
        data.studio[hrefKey] = sanitizeHref(data.studio[hrefKey]);
      }
    }

    data.services = data.services.map((srv, idx) => {
      if (!isPlainObject(srv)) {
        throw new Error(`Элемент services[${idx}] должен быть объектом`);
      }
      if (typeof srv.id !== "string" || srv.id.trim().length === 0) {
        throw new Error(`Поле services[${idx}].id обязательно`);
      }
      if (typeof srv.title !== "string") {
        throw new Error(`Поле services[${idx}].title должно быть строкой`);
      }
      const out = { ...srv, id: srv.id.trim() };

      if (out.rates !== undefined) {
        if (!Array.isArray(out.rates)) {
          throw new Error(`Поле services[${idx}].rates должно быть массивом`);
        }
        out.rates = out.rates.map((rate, rIdx) => {
          if (!Array.isArray(rate) || rate.length !== 2 || typeof rate[0] !== "string") {
            throw new Error(`Некорректный формат тарифа services[${idx}].rates[${rIdx}]`);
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
          throw new Error(`Некорректная цена в services[${idx}].rates[${rIdx}]`);
        });
      }

      if (out.photos !== undefined) {
        if (!Array.isArray(out.photos)) {
          throw new Error(`Поле services[${idx}].photos должно быть массивом`);
        }
        out.photos = out.photos.map((ph, pIdx) => {
          if (!isPlainObject(ph)) {
            throw new Error(`Элемент services[${idx}].photos[${pIdx}] должен быть объектом`);
          }
          const next = { ...ph };
          if (next.src !== undefined) next.src = sanitizeMediaSrc(next.src, mediaOpts);
          if (next.url !== undefined) next.url = sanitizeMediaSrc(next.url, mediaOpts);
          return next;
        });
      }

      if (out.videos !== undefined) {
        if (!Array.isArray(out.videos)) {
          throw new Error(`Поле services[${idx}].videos должно быть массивом`);
        }
        out.videos = out.videos.map((v, vIdx) => {
          if (!isPlainObject(v)) {
            throw new Error(`Элемент services[${idx}].videos[${vIdx}] должен быть объектом`);
          }
          const next = { ...v };
          if (next.src !== undefined) next.src = sanitizeMediaSrc(next.src, mediaOpts);
          if (next.poster !== undefined) next.poster = sanitizeMediaSrc(next.poster, mediaOpts);
          return next;
        });
      }

      if (out.priceSheet !== undefined) {
        out.priceSheet = sanitizePriceSheet(out.priceSheet);
      }
      if (out.allowMultipleRates !== undefined) {
        out.allowMultipleRates = Boolean(out.allowMultipleRates);
      }
      return out;
    });

    return data;
  }

  function getStaticDataUrl() {
    const pathName = typeof location !== "undefined" ? location.pathname : "";
    const prefix = pathName.endsWith("/admin/") ? "../" : "";
    return `${prefix}data/studio-data.json?t=${Date.now()}`;
  }

  async function detectMode(force = false) {
    if (isLocalFileProtocol()) {
      confirmedServerMode = false;
      return "local-file";
    }
    if (confirmedServerMode && !force) {
      return "server";
    }
    if (pendingModeCheck) {
      return pendingModeCheck;
    }

    pendingModeCheck = (async () => {
      if (isLocalFileProtocol()) {
        confirmedServerMode = false;
        return "local-file";
      }
      if (typeof fetch !== "function") {
        confirmedServerMode = false;
        return "static";
      }

      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS) : null;
      try {
        const res = await fetch("/api/health", {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
          signal: controller ? controller.signal : undefined,
        });
        if (!res.ok) {
          confirmedServerMode = false;
          return "static";
        }
        const body = await res.json();
        const isServer = Boolean(body && body.ok === true && body.mode === "server");
        confirmedServerMode = isServer;
        return isServer ? "server" : "static";
      } catch {
        confirmedServerMode = false;
        return "static";
      } finally {
        if (timer) clearTimeout(timer);
        pendingModeCheck = null;
      }
    })();

    return pendingModeCheck;
  }

  async function fetchJson(url, options = {}) {
    const res = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
    });
    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    return { res, payload };
  }

  function withCsrfHeaders(extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (csrfToken) {
      headers["X-CSRF-Token"] = csrfToken;
    }
    return headers;
  }

  function makeHttpFailure(res, payload, fallbackMessage, extra = {}) {
    const unauthorized = res.status === 401;
    const forbidden = res.status === 403;
    if (unauthorized) {
      csrfToken = "";
    }
    return {
      ok: false,
      status: res.status,
      unauthorized,
      forbidden,
      error: payload?.error || fallbackMessage,
      ...extra,
    };
  }

  function getFileExt(name) {
    if (typeof name !== "string") return "";
    const idx = name.lastIndexOf(".");
    return idx === -1 ? "" : name.slice(idx).toLowerCase();
  }

  function resolveKindForFile(file, requestedKind) {
    const ext = getFileExt(file?.name || "");
    const mime = String(file?.type || "").toLowerCase();
    let kind = requestedKind ? String(requestedKind).toLowerCase() : "";
    if (kind === "image") kind = "photo";
    if (!kind) {
      if (VIDEO_EXTS.includes(ext) || mime.startsWith("video/")) kind = "video";
      else kind = "photo";
    }
    return { kind, ext, mime };
  }

  function validateUploadFile(file, kind) {
    if (!file || typeof file.size !== "number" || file.size <= 0) {
      return "Файл пуст или не выбран";
    }
    if (file.size > MAX_MEDIA_BYTES) {
      return "Размер файла превышает 150 МБ";
    }
    const ext = getFileExt(file.name || "");
    const mime = String(file.type || "").toLowerCase();

    if (ext === ".svg" || mime === "image/svg+xml") {
      return "Формат SVG не поддерживается. Используйте WebP, JPG, PNG, AVIF или GIF.";
    }
    if (ext === ".heic" || ext === ".heif" || mime === "image/heic" || mime === "image/heif") {
      return "Формат HEIC/HEIF не поддерживается браузерами. Пересохраните фото в JPG или WebP.";
    }

    if (kind === "photo") {
      const okExt = ext ? PHOTO_EXTS.includes(ext) : mime.startsWith("image/");
      if (!okExt) {
        return "Поддерживаются только изображения (webp, jpg, jpeg, png, avif, gif)";
      }
    } else if (kind === "video") {
      const okExt = ext ? VIDEO_EXTS.includes(ext) : mime.startsWith("video/");
      if (!okExt) {
        return "Поддерживаются только видео (mp4, webm, mov, m4v)";
      }
    } else if (kind === "asset") {
      const okExt = ext ? ALL_MEDIA_EXTS.includes(ext) : mime.startsWith("image/") || mime.startsWith("video/");
      if (!okExt) {
        return "Неподдерживаемый формат файла";
      }
    } else {
      return "Недопустимый тип медиафайла";
    }
    return "";
  }

  async function loadFallbackSeedData() {
    if (typeof location === "undefined" || location.protocol !== "file:") {
      try {
        const { res, payload } = await fetchJson(getStaticDataUrl());
        if (res.ok && payload && typeof payload === "object") {
          return payload;
        }
      } catch {
        // fallback to window.__STUDIO_DATA__
      }
    }
    if (typeof window !== "undefined" && window.__STUDIO_DATA__) {
      return cloneData(window.__STUDIO_DATA__);
    }
    throw new Error("Не удалось загрузить данные студии");
  }

  const StudioAdminAPI = {
    sanitizeHref,
    sanitizeMediaSrc,
    validateStudioData,

    async init() {
      const mode = await detectMode(true);
      if (mode === "local-file") {
        csrfToken = "";
        return { mode: "local-file", authenticated: false };
      }
      if (mode === "server") {
        try {
          const { res, payload } = await fetchJson("/api/auth/status");
          if (res.ok && payload) {
            if (payload.authenticated === true) {
              csrfToken = String(payload.csrfToken || "");
              return { mode: "server", authenticated: true };
            }
            csrfToken = "";
            return { mode: "server", authenticated: false };
          }
        } catch {
          confirmedServerMode = false;
        }
      }
      csrfToken = "";
      return {
        mode: "static",
        authenticated: false,
      };
    },

    async login(loginOrPayload, maybePassword) {
      let loginValue = "";
      let passwordValue = "";
      if (loginOrPayload && typeof loginOrPayload === "object") {
        loginValue = String(loginOrPayload.login ?? "");
        passwordValue = String(loginOrPayload.password ?? "");
      } else {
        loginValue = String(loginOrPayload ?? "");
        passwordValue = String(maybePassword ?? "");
      }

      const mode = await detectMode();
      if (mode !== "server") {
        return {
          ok: false,
          status: 503,
          error: "Сервер управления не запущен. Запустите сайт через Node-сервер.",
        };
      }

      try {
        const { res, payload } = await fetchJson("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            login: loginValue.trim(),
            password: passwordValue,
          }),
        });
        if (res.ok && payload?.ok) {
          csrfToken = String(payload.csrfToken || "");
          return { ok: true, authenticated: true };
        }
        return makeHttpFailure(res, payload, "Неверный логин или пароль");
      } catch {
        return { ok: false, status: 0, error: "Ошибка соединения с сервером" };
      }
    },

    async logout() {
      const mode = await detectMode();
      if (mode === "server") {
        try {
          await fetchJson("/api/auth/logout", {
            method: "POST",
            headers: withCsrfHeaders(),
          });
        } catch {
          // ignore network errors on logout
        }
      }
      csrfToken = "";
      return { ok: true };
    },

    async changeCredentials({ currentLogin, currentPassword, newLogin, newPassword }) {
      const mode = await detectMode();
      if (mode !== "server") {
        return { ok: false, status: 503, error: "Сервер управления не запущен" };
      }
      try {
        const { res, payload } = await fetchJson("/api/auth/credentials", {
          method: "POST",
          headers: withCsrfHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            currentLogin: String(currentLogin ?? "").trim(),
            currentPassword: String(currentPassword ?? ""),
            newLogin: typeof newLogin === "string" ? newLogin.trim() : "",
            newPassword: typeof newPassword === "string" ? newPassword : "",
          }),
        });
        if (res.ok && payload?.ok) {
          if (payload.csrfToken) {
            csrfToken = String(payload.csrfToken);
          }
          return { ok: true };
        }
        return makeHttpFailure(res, payload, "Не удалось обновить учётные данные");
      } catch {
        return { ok: false, status: 0, error: "Ошибка соединения с сервером" };
      }
    },

    async changePassword(currentPasswordOrPayload, newPassword) {
      if (currentPasswordOrPayload && typeof currentPasswordOrPayload === "object") {
        return this.changeCredentials(currentPasswordOrPayload);
      }
      if (typeof newPassword !== "string" || newPassword.length < 8) {
        return { ok: false, status: 400, error: "Новый пароль должен содержать минимум 8 символов" };
      }
      const mode = await detectMode();
      if (mode !== "server") {
        return { ok: false, status: 503, error: "Сервер управления не запущен" };
      }
      try {
        const { res, payload } = await fetchJson("/api/auth/password", {
          method: "POST",
          headers: withCsrfHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            currentPassword: String(currentPasswordOrPayload ?? ""),
            newPassword,
          }),
        });
        if (res.ok && payload?.ok) {
          if (payload.csrfToken) {
            csrfToken = String(payload.csrfToken);
          }
          return { ok: true };
        }
        return makeHttpFailure(res, payload, "Не удалось изменить пароль");
      } catch {
        return { ok: false, status: 0, error: "Ошибка соединения с сервером" };
      }
    },

    async loadContent() {
      const mode = await detectMode();
      if (mode === "local-file") {
        const rawOverride = safeLocalGet(LOCAL_FILE_DATA_KEY);
        if (rawOverride) {
          try {
            return validateStudioData(JSON.parse(rawOverride));
          } catch {
            safeLocalRemove(LOCAL_FILE_DATA_KEY);
          }
        }
        return loadFallbackSeedData();
      }
      if (mode !== "server") {
        throw new Error("Сервер управления не запущен");
      }
      const { res, payload } = await fetchJson("/api/content");
      if (res.ok && payload && typeof payload === "object") {
        return payload;
      }
      throw new Error(payload?.error || "Не удалось загрузить данные с сервера");
    },

    async loadPublicData() {
      if (isLocalFileProtocol()) {
        const rawOverride = safeLocalGet(LOCAL_FILE_DATA_KEY);
        if (rawOverride) {
          try {
            const parsed = validateStudioData(JSON.parse(rawOverride));
            if (Array.isArray(parsed.services)) return parsed;
          } catch {
            safeLocalRemove(LOCAL_FILE_DATA_KEY);
          }
        }
        return loadFallbackSeedData();
      }
      return loadFallbackSeedData();
    },

    async saveContent(data) {
      let cleanData;
      try {
        cleanData = validateStudioData(data);
      } catch (err) {
        return { ok: false, mode: await detectMode(), status: 400, error: err.message };
      }

      const mode = await detectMode();
      if (mode === "local-file") {
        const nextData = {
          ...cloneData(cleanData),
          updatedAt: new Date().toISOString(),
        };
        safeLocalSet(LOCAL_FILE_DATA_KEY, JSON.stringify(nextData));
        return { ok: true, data: nextData, mode: "local-file" };
      }
      if (mode !== "server") {
        return {
          ok: false,
          mode: "static",
          status: 503,
          error: "Для сохранения изменений требуется запущенный сервер управления",
        };
      }

      try {
        const { res, payload } = await fetchJson("/api/content", {
          method: "PUT",
          headers: withCsrfHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(cleanData),
        });
        if (res.ok && payload?.ok) {
          return { ok: true, data: payload.data, mode: "server" };
        }
        return makeHttpFailure(res, payload, "Ошибка сохранения данных на сервере", { mode: "server" });
      } catch {
        return { ok: false, mode: "server", status: 0, error: "Ошибка соединения с сервером" };
      }
    },

    async resetContent() {
      const mode = await detectMode();
      if (mode === "local-file") {
        safeLocalRemove(LOCAL_FILE_DATA_KEY);
        const fresh = await loadFallbackSeedData();
        return { ok: true, data: fresh };
      }
      if (mode !== "server") {
        return {
          ok: false,
          status: 503,
          error: "Для сброса данных требуется запущенный сервер управления",
        };
      }
      try {
        const { res, payload } = await fetchJson("/api/content/reset", {
          method: "POST",
          headers: withCsrfHeaders(),
        });
        if (res.ok && payload?.ok) {
          return { ok: true, data: payload.data };
        }
        return makeHttpFailure(res, payload, "Не удалось сбросить данные");
      } catch {
        return { ok: false, status: 0, error: "Ошибка соединения с сервером" };
      }
    },

    async uploadMedia(file, options = {}) {
      const { kind: requestedKind, posterBlob } = options || {};
      const { kind } = resolveKindForFile(file, requestedKind);
      const validationError = validateUploadFile(file, kind);
      if (validationError) {
        return {
          ok: false,
          url: "",
          posterUrl: "",
          filename: file?.name || "",
          size: file?.size || 0,
          kind,
          status: 400,
          error: validationError,
        };
      }

      const mode = await detectMode();
      if (mode === "local-file") {
        let posterUrl = "";
        if (posterBlob && posterBlob.size > 0 && kind === "video") {
          const posterId = generateLocalId();
          posterUrl = `idb://${posterId}`;
          await idbPut({
            id: posterId,
            url: posterUrl,
            blob: posterBlob,
            name: posterBlob.name || `poster-${posterId}.webp`,
            kind: "photo",
            size: posterBlob.size,
            source: "idb",
            createdAt: new Date().toISOString(),
          });
        }
        const id = generateLocalId();
        const url = `idb://${id}`;
        const filename = file.name || `media-${id}`;
        await idbPut({
          id,
          url,
          posterUrl,
          blob: file,
          name: filename,
          kind,
          size: file.size,
          source: "idb",
          createdAt: new Date().toISOString(),
        });
        return { ok: true, url, posterUrl, filename, size: file.size, kind };
      }
      if (mode !== "server") {
        return {
          ok: false,
          url: "",
          posterUrl: "",
          filename: file?.name || "",
          size: file?.size || 0,
          kind,
          status: 503,
          error: "Для загрузки файлов требуется запущенный сервер управления",
        };
      }

      try {
        const form = new FormData();
        form.append("kind", kind);
        form.append("file", file, file.name || `upload.${kind === "video" ? "mp4" : "webp"}`);
        if (posterBlob && kind === "video") {
          const posterExt =
            posterBlob.type === "image/jpeg"
              ? "jpg"
              : posterBlob.type === "image/png"
                ? "png"
                : "webp";
          form.append("poster", posterBlob, posterBlob.name || `poster.${posterExt}`);
        }
        const { res, payload } = await fetchJson("/api/media/upload", {
          method: "POST",
          headers: withCsrfHeaders(),
          body: form,
        });
        if (res.ok && payload?.ok) {
          return payload;
        }
        return makeHttpFailure(res, payload, "Ошибка загрузки файла", {
          url: "",
          posterUrl: "",
          filename: file?.name || "",
          size: file?.size || 0,
          kind,
        });
      } catch {
        return {
          ok: false,
          url: "",
          posterUrl: "",
          filename: file?.name || "",
          size: file?.size || 0,
          kind,
          status: 0,
          error: "Ошибка соединения с сервером",
        };
      }
    },

    async listMedia() {
      const normalizeItem = (item) => ({
        ...item,
        kind: item.kind === "photo" ? "image" : item.kind,
        posterUrl: item.posterUrl || "",
      });

      const mode = await detectMode();
      if (mode === "local-file") {
        const records = await idbGetAll();
        records.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
        return {
          ok: true,
          files: records.map((rec) =>
            normalizeItem({
              url: rec.url,
              posterUrl: rec.posterUrl || "",
              name: rec.name,
              kind: rec.kind,
              size: rec.size,
              source: "idb",
              createdAt: rec.createdAt,
            })
          ),
        };
      }
      if (mode !== "server") {
        return { ok: false, status: 503, files: [], error: "Сервер управления не запущен" };
      }
      try {
        const { res, payload } = await fetchJson("/api/media");
        if (res.ok && payload?.ok) {
          return {
            ...payload,
            files: Array.isArray(payload.files) ? payload.files.map(normalizeItem) : [],
          };
        }
        return makeHttpFailure(res, payload, "Ошибка получения списка медиа", { files: [] });
      } catch {
        return { ok: false, status: 0, files: [], error: "Ошибка соединения с сервером" };
      }
    },

    async deleteMedia(url) {
      const mode = await detectMode();
      if (mode === "local-file") {
        if (typeof url !== "string" || !url.startsWith("idb://")) {
          return { ok: false, error: "В режиме папки можно удалять только добавленные локально файлы" };
        }
        const id = url.slice("idb://".length);
        await idbDelete(id);
        const cached = localObjectUrlCache.get(url);
        if (cached) {
          URL.revokeObjectURL(cached);
          localObjectUrlCache.delete(url);
        }
        return { ok: true };
      }
      if (mode !== "server") {
        return { ok: false, status: 503, error: "Сервер управления не запущен" };
      }
      try {
        const { res, payload } = await fetchJson("/api/media", {
          method: "DELETE",
          headers: withCsrfHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ url }),
        });
        if (res.ok && payload?.ok) {
          return { ok: true };
        }
        return makeHttpFailure(res, payload, "Ошибка удаления файла");
      } catch {
        return { ok: false, status: 0, error: "Ошибка соединения с сервером" };
      }
    },

    async resolveMediaUrl(src) {
      if (typeof src !== "string" || src.length === 0) return "";
      if (src.startsWith("idb://")) {
        if (!isLocalFileProtocol() || !/^idb:\/\/[a-z0-9-]+$/i.test(src)) return "";
        if (localObjectUrlCache.has(src)) return localObjectUrlCache.get(src);
        if (localObjectUrlPending.has(src)) return localObjectUrlPending.get(src);
        const task = (async () => {
          try {
            const id = src.slice("idb://".length);
            const record = await idbGet(id);
            if (!record || !record.blob) return "";
            const objUrl = URL.createObjectURL(record.blob);
            localObjectUrlCache.set(src, objUrl);
            return objUrl;
          } catch {
            return "";
          } finally {
            localObjectUrlPending.delete(src);
          }
        })();
        localObjectUrlPending.set(src, task);
        return task;
      }
      return sanitizeMediaSrc(src, { allowBlob: true });
    },

    async saveFolderFiles(data) {
      const cleanData = validateStudioData(data);
      const nextData = {
        ...cloneData(cleanData),
        updatedAt: new Date().toISOString(),
      };
      const jsonText = JSON.stringify(nextData, null, 2) + "\n";
      const seedText = `window.__STUDIO_DATA__ = ${JSON.stringify(nextData, null, 2)};\n`;

      if (typeof window !== "undefined" && typeof window.showDirectoryPicker === "function") {
        try {
          const picked = await window.showDirectoryPicker({ mode: "readwrite" });
          let targetDir = picked;
          if (picked.name !== "data") {
            try {
              const maybeData = await picked.getDirectoryHandle("data", { create: false });
              if (maybeData) targetDir = maybeData;
            } catch {
              // keep picked folder if no subfolder named data
            }
          }
          const writeTarget = async (name, text) => {
            const fh = await targetDir.getFileHandle(name, { create: true });
            const writable = await fh.createWritable();
            await writable.write(text);
            await writable.close();
          };
          await writeTarget("studio-data.json", jsonText);
          await writeTarget("studio-seed.js", seedText);
          return { ok: true, method: "directory", folderName: targetDir.name };
        } catch (err) {
          if (err && err.name === "AbortError") {
            return { ok: false, cancelled: true };
          }
        }
      }

      const triggerDownload = (filename, text, mime) => {
        const blob = new Blob([text], { type: mime });
        const blobUrl = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = blobUrl;
        link.download = filename;
        link.hidden = true;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      };
      triggerDownload("studio-data.json", jsonText, "application/json;charset=utf-8");
      setTimeout(() => triggerDownload("studio-seed.js", seedText, "application/javascript;charset=utf-8"), 250);
      return { ok: true, method: "download" };
    },

    exportBackup(data) {
      const cleanData = validateStudioData(data);
      const jsonText = JSON.stringify(cleanData, null, 2) + "\n";
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `studio-yulia-backup-${dateStr}.json`;
      const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = filename;
      link.hidden = true;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      return filename;
    },

    importBackup(jsonText) {
      let parsed;
      if (typeof jsonText === "string") {
        try {
          parsed = JSON.parse(jsonText.replace(/^\uFEFF/, ""));
        } catch {
          throw new Error("Некорректный JSON-файл резервной копии");
        }
      } else {
        parsed = jsonText;
      }
      return validateStudioData(parsed);
    },
  };

  if (typeof window !== "undefined") {
    window.StudioAdminAPI = StudioAdminAPI;
  }
})();
