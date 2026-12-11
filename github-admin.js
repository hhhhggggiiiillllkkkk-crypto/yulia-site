(() => {
  "use strict";
  // GitHub checks the token on every write. No login secret is embedded in the site.
  if (location.protocol === "file:" || !window.StudioAdminAPI) return;

  const api = window.StudioAdminAPI;
  const OWNER = "hhhhggggiiiillllkkkk-crypto";
  const REPO = "yulia-site";
  const BRANCH = "main";
  const ROOT = `https://api.github.com/repos/${OWNER}/${REPO}`;
  let token = "";
  let username = "";
  let contentSha = "";

  function encodePath(path) {
    return path.split("/").map(encodeURIComponent).join("/");
  }

  async function request(url, options = {}) {
    if (!token) throw new Error("Войдите с токеном GitHub");
    const response = await fetch(url, {
      ...options,
      cache: "no-store",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...options.headers,
      },
    });
    let data = null;
    try { data = await response.json(); } catch { /* empty response */ }
    if (!response.ok) {
      const error = new Error(
        response.status === 401 ? "Токен GitHub недействителен" :
        response.status === 403 ? "У токена нет права записи в этот репозиторий или лимит GitHub исчерпан" :
        response.status === 409 ? "Файл был изменён в другой вкладке. Обновите страницу и повторите правку" :
        data?.message || `GitHub вернул ошибку ${response.status}`
      );
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function encodeBase64(bytes) {
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  function textBase64(value) {
    return encodeBase64(new TextEncoder().encode(value));
  }

  function decodeBase64(value) {
    const binary = atob(value.replace(/\s/g, ""));
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  async function getFile(path) {
    return request(`${ROOT}/contents/${encodePath(path)}?ref=${BRANCH}`);
  }

  async function putFile(path, content, message, knownSha) {
    const existing = knownSha === undefined ? await getFile(path).catch(err => {
      if (err.status === 404) return null;
      throw err;
    }) : { sha: knownSha };
    return request(`${ROOT}/contents/${encodePath(path)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, content, branch: BRANCH, ...(existing?.sha ? { sha: existing.sha } : {}) }),
    });
  }

  function failure(error) {
    return { ok: false, status: error.status || 0, unauthorized: error.status === 401,
      error: error.message || "Ошибка связи с GitHub" };
  }

  api.init = async () => ({ mode: "github", authenticated: Boolean(token) });

  api.login = async (login, accessToken) => {
    const candidate = String(accessToken || "").trim();
    if (!candidate) return { ok: false, error: "Введите токен GitHub" };
    token = candidate;
    try {
      const profile = await request("https://api.github.com/user");
      if (profile.login.toLowerCase() !== String(login || "").trim().toLowerCase()) {
        throw new Error("Логин не совпадает с владельцем токена GitHub");
      }
      await getFile("data/studio-data.json");
      username = profile.login;
      return { ok: true, authenticated: true };
    } catch (error) {
      token = "";
      return failure(error);
    }
  };

  api.logout = async () => { token = ""; username = ""; contentSha = ""; return { ok: true }; };
  api.changeCredentials = async () => ({ ok: false, error: "Токен меняется в настройках GitHub" });

  api.loadContent = async () => {
    const file = await getFile("data/studio-data.json");
    contentSha = file.sha;
    return api.validateStudioData(JSON.parse(decodeBase64(file.content)));
  };

  api.saveContent = async data => {
    try {
      const clean = api.validateStudioData(data);
      clean.updatedAt = new Date().toISOString();
      if (!contentSha) throw new Error("Перезагрузите данные сайта перед сохранением");
      const result = await putFile("data/studio-data.json", textBase64(JSON.stringify(clean, null, 2) + "\n"),
        `Update studio content via admin (${username})`, contentSha);
      contentSha = result.content.sha;
      return { ok: true, data: clean, mode: "github" };
    } catch (error) { return failure(error); }
  };

  api.resetContent = async () => ({ ok: false, error: "Для сброса восстановите нужный коммит в GitHub" });

  api.uploadMedia = async (file, options = {}) => {
    try {
      if (!file || !file.size) throw new Error("Выберите файл");
      if (file.size > 20 * 1024 * 1024) throw new Error("GitHub-редактор принимает файлы до 20 МБ. Уменьшите видео перед загрузкой.");
      const kind = options.kind === "video" ? "video" : "photo";
      const ext = (file.name.match(/\.(webp|jpe?g|png|avif|gif|mp4|webm|mov|m4v)$/i) || [])[0];
      if (!ext || (kind === "video" && !/\.(mp4|webm|mov|m4v)$/i.test(ext)) ||
        (kind !== "video" && !/\.(webp|jpe?g|png|avif|gif)$/i.test(ext))) {
        throw new Error("Неподдерживаемый тип файла");
      }
      const id = crypto.randomUUID();
      const path = `assets/uploads/${kind}-${id}${ext.toLowerCase()}`;
      let posterUrl = "";
      if (kind === "video" && options.posterBlob?.size) {
        const poster = options.posterBlob;
        const posterPath = `assets/uploads/poster-${id}.${poster.type === "image/jpeg" ? "jpg" : "webp"}`;
        await putFile(posterPath, encodeBase64(new Uint8Array(await poster.arrayBuffer())), "Add video poster via admin");
        posterUrl = posterPath;
      }
      await putFile(path, encodeBase64(new Uint8Array(await file.arrayBuffer())), `Add ${kind} via admin`);
      return { ok: true, url: path, posterUrl, filename: file.name, size: file.size, kind };
    } catch (error) { return failure(error); }
  };

  api.listMedia = async () => {
    try {
      const items = await getFile("assets/uploads").catch(err => {
        if (err.status === 404) return [];
        throw err;
      });
      return { ok: true, files: items.filter(item => item.type === "file").map(item => ({
        url: item.path, name: item.name, size: item.size,
        kind: /\.(mp4|webm|mov|m4v)$/i.test(item.name) ? "video" : "image",
        source: "upload", uploaded: true, deletable: true,
      })) };
    } catch (error) { return { ...failure(error), files: [] }; }
  };

  api.deleteMedia = async url => {
    try {
      const path = String(url || "");
      if (!/^assets\/uploads\/[a-z0-9._-]+$/i.test(path)) throw new Error("Недопустимый путь файла");
      const file = await getFile(path);
      await request(`${ROOT}/contents/${encodePath(path)}`, {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Remove media via admin", sha: file.sha, branch: BRANCH }),
      });
      return { ok: true };
    } catch (error) { return failure(error); }
  };
})();
