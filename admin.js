(() => {
  "use strict";

  const ICON_NS = "http://www.w3.org/2000/svg";

  const KNOWN_PRICE_SHEETS = [
    { key: "roller-w", path: "assets/prices/roller-w.webp", label: "Вакуумно-роликовый (женский)" },
    { key: "roller-m", path: "assets/prices/roller-m.webp", label: "Вакуумно-роликовый (мужской)" },
    { key: "body", path: "assets/prices/body.webp", label: "Аппаратные процедуры для тела" },
    { key: "face", path: "assets/prices/face.webp", label: "Уход за лицом" },
    { key: "wrap", path: "assets/prices/wrap.webp", label: "Обёртывания" },
    { key: "elos", path: "assets/prices/elos.webp", label: "ЭЛОС-удаление волос" },
    { key: "rf", path: "assets/prices/rf.webp", label: "RF-лифтинг" },
    { key: "trio", path: "assets/prices/trio.webp", label: "Комплекс «Трио»" },
    { key: "smooth", path: "assets/prices/smooth.webp", label: "Программа «Гладкая кожа»" },
    { key: "express", path: "assets/prices/express.webp", label: "Экспресс-курс" }
  ];

  const CATEGORY_SUGGESTIONS = [
    "Для тела",
    "Для лица",
    "Для лица и тела",
    "Обёртывания",
    "ЭЛОС",
    "Комплекс Vortex"
  ];

  const OBJECT_POSITION_PRESETS = [
    { value: "50% 50%", label: "По центру" },
    { value: "58% 18%", label: "Лицо и верх справа" },
    { value: "50% 18%", label: "Верх по центру" },
    { value: "50% 48%", label: "Чуть выше центра" },
    { value: "50% 80%", label: "Низ по центру" }
  ];

  const RU_TRANSLIT = {
    а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh", з: "z",
    и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
    с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
    ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya"
  };

  const PENDING_DRAFT_KEY = "yu-l.pending-draft.v1";
  const PHOTO_FILE_ACCEPT = ".webp,.jpg,.jpeg,.png,.avif,.gif,image/webp,image/jpeg,image/png,image/avif,image/gif";
  const VIDEO_FILE_ACCEPT = ".mp4,.webm,.mov,.m4v,video/mp4,video/webm,video/quicktime";

  const state = {
    mode: "static",
    authenticated: false,
    activeTab: "services",
    data: null,
    isDirty: false,
    isSaving: false,
    serviceSearch: "",
    serviceFilter: "all",
    editingServiceId: null,
    mediaList: null,
    mediaFilter: "all",
    mediaLoading: false,
    mediaCache: new Map()
  };

  const dom = {};

  function qs(sel, root = document) {
    return root.querySelector(sel);
  }

  function qsa(sel, root = document) {
    return Array.from(root.querySelectorAll(sel));
  }

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, val] of Object.entries(attrs || {})) {
      if (val === undefined || val === null || val === false) continue;
      if (key === "className") {
        node.className = val;
      } else if (key === "dataset" && typeof val === "object") {
        for (const [dKey, dVal] of Object.entries(val)) {
          if (dVal !== undefined && dVal !== null) node.dataset[dKey] = String(dVal);
        }
      } else if (key === "style" && typeof val === "object") {
        Object.assign(node.style, val);
      } else if (key.startsWith("on") && typeof val === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (key === "value" || key === "checked" || key === "disabled" || key === "selected" || key === "hidden") {
        node[key] = val;
      } else {
        node.setAttribute(key, val === true ? "" : String(val));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === undefined || child === null || child === false) continue;
      node.append(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
    }
    return node;
  }

  function svgIcon(id, className = "icon") {
    const svg = document.createElementNS(ICON_NS, "svg");
    svg.setAttribute("class", className);
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(ICON_NS, "use");
    use.setAttribute("href", "#" + id);
    svg.appendChild(use);
    return svg;
  }

  function cloneData(obj) {
    if (typeof structuredClone === "function") {
      return structuredClone(obj);
    }
    return JSON.parse(JSON.stringify(obj));
  }

  function isServerMode(mode) {
    return mode === "server" || mode === "remote" || mode === "api" || mode === "github";
  }

  function isLocalFileMode(mode) {
    return mode === "local-file";
  }

  function canEditInMode(mode) {
    return isServerMode(mode) || isLocalFileMode(mode);
  }

  function baseName(path) {
    if (!path) return "";
    const cleaned = String(path).split("?")[0].split("#")[0];
    const parts = cleaned.split("/");
    return parts[parts.length - 1] || cleaned;
  }

  function cleanTitleFromFilename(filename) {
    return baseName(filename).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Видео процедуры";
  }

  function slugify(text, fallback = "item") {
    const lower = String(text || "").toLowerCase();
    let out = "";
    for (const ch of lower) {
      if (Object.prototype.hasOwnProperty.call(RU_TRANSLIT, ch)) {
        out += RU_TRANSLIT[ch];
      } else if (/[a-z0-9]/.test(ch)) {
        out += ch;
      } else if (out && out[out.length - 1] !== "-") {
        out += "-";
      }
    }
    out = out.replace(/^-+|-+$/g, "").replace(/-+/g, "-");
    return out || fallback;
  }

  function uniqueSlug(baseText, existingSet, fallback = "item") {
    const base = slugify(baseText, fallback);
    if (!existingSet.has(base)) return base;
    let index = 2;
    while (existingSet.has(base + "-" + index)) index += 1;
    return base + "-" + index;
  }

  function isImagePath(url) {
    const s = String(url || "").toLowerCase();
    return /\.(webp|png|jpe?g|gif|avif)(\?.*)?$/.test(s);
  }

  function validateImageFileSelection(file) {
    if (!file) return "Файл не выбран";
    const name = String(file.name || "").toLowerCase();
    const mime = String(file.type || "").toLowerCase();
    if (name.endsWith(".svg") || mime === "image/svg+xml") {
      return "Формат SVG не поддерживается по соображениям безопасности. Выберите WebP, JPG, PNG, AVIF или GIF.";
    }
    if (name.endsWith(".heic") || name.endsWith(".heif") || mime === "image/heic" || mime === "image/heif") {
      return "Формат HEIC/HEIF не поддерживается браузерами. Пересохраните фото в JPG или WebP.";
    }
    if (!isImagePath(name) && !/^image\/(webp|jpeg|png|avif|gif)$/i.test(mime)) {
      return "Поддерживаются только изображения (webp, jpg, jpeg, png, avif, gif)";
    }
    return "";
  }

  function isVideoPath(url) {
    const s = String(url || "").toLowerCase();
    return /\.(mp4|webm|mov|m4v|ogv)(\?.*)?$/.test(s);
  }

  function isUploadedUrl(url) {
    const s = String(url || "");
    return s.startsWith("assets/uploads/") || s.startsWith("idb://");
  }

  function resolvePriceSheetPreviewPath(val) {
    if (!val) return "";
    const s = String(val).trim();
    if (!s) return "";
    if (s.includes("/") || s.startsWith("idb:") || s.startsWith("blob:") || s.startsWith("data:") || s.includes(".")) {
      return s;
    }
    return "assets/prices/" + s + ".webp";
  }

  function formatBytes(bytes) {
    const num = Number(bytes);
    if (!Number.isFinite(num) || num <= 0) return "";
    if (num < 1024) return num + " Б";
    if (num < 1024 * 1024) return (num / 1024).toFixed(1).replace(".", ",") + " КБ";
    return (num / (1024 * 1024)).toFixed(1).replace(".", ",") + " МБ";
  }

  function formatPhoneTel(display) {
    const digits = String(display || "").replace(/\D+/g, "");
    if (!digits) return "";
    if (digits.length === 11 && digits.startsWith("8")) {
      return "+7" + digits.slice(1);
    }
    if (digits.length === 10) {
      return "+7" + digits;
    }
    return "+" + digits;
  }

  function formatWhatsappDigits(display) {
    const digits = String(display || "").replace(/\D+/g, "");
    if (!digits) return "";
    if (digits.length === 11 && digits.startsWith("8")) {
      return "7" + digits.slice(1);
    }
    if (digits.length === 10) {
      return "7" + digits;
    }
    return digits;
  }

  function pluralize(count, one, few, many) {
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 === 1 && mod100 !== 11) return count + " " + one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return count + " " + few;
    return count + " " + many;
  }

  // Безопасная нормализация схемы studio-data.json
  function ensureDataShape(raw) {
    const data = raw && typeof raw === "object" ? cloneData(raw) : {};
    data.version = data.version || 1;
    data.meta = {
      title: "",
      description: "",
      ogUrl: "",
      brandSubtitle: "Студия эстетики\nтела и лица",
      ...(data.meta || {})
    };
    data.header = {
      navProcedures: "Процедуры",
      navCourses: "Комплексы",
      navDiscounts: "Скидки",
      navStudio: "О студии",
      navContacts: "Контакты",
      bookButtonText: "Записаться",
      ...(data.header || {})
    };
    const heroRaw = data.hero || {};
    data.hero = {
      eyebrow: "Студия «Ю-ль» · Астрахань",
      titleLine1: "Эстетика тела",
      titleEm: "и лица",
      intro: "",
      primaryCtaText: "Выбрать процедуру",
      secondaryCtaText: "Связаться со студией",
      ...heroRaw,
      slides: Array.isArray(heroRaw.slides)
        ? heroRaw.slides.map((s, idx) => ({
            id: s?.id || "slide-" + (idx + 1),
            caption: s?.caption || "",
            image: s?.image || "",
            mobileImage: s?.mobileImage || "",
            objectPosition: s?.objectPosition || "50% 50%",
            alt: s?.alt || ""
          }))
        : []
    };
    data.introOffer = {
      enabled: true,
      title: "Сеанс-знакомство",
      description: "",
      price: "850 ₽",
      serviceId: "",
      buttonText: "Подробнее",
      ...(data.introOffer || {})
    };
    data.categories = Array.isArray(data.categories) && data.categories.length
      ? data.categories.map(c => ({ id: c?.id || "cat", label: c?.label || "Категория" }))
      : [
          { id: "all", label: "Все" },
          { id: "body", label: "Для тела" },
          { id: "face", label: "Для лица" },
          { id: "wraps", label: "Обёртывания" },
          { id: "elos", label: "ЭЛОС" }
        ];
    data.catalogSection = {
      titlePrefix: "Процедуры",
      titleEm: "и цены",
      initialCount: 6,
      showAllLabel: "Показать все процедуры",
      collapseLabel: "Свернуть каталог",
      ...(data.catalogSection || {})
    };
    data.coursesSection = {
      eyebrow: "Курсы процедур",
      titlePrefix: "Комплексы",
      titleEm: "Vortex",
      description: "",
      machineImage: "assets/provided/photo-3.webp",
      machineAlt: "Аппарат Vortex",
      ...(data.coursesSection || {})
    };
    const discRaw = data.discountsSection || {};
    data.discountsSection = {
      titlePrefix: "Скидки",
      titleEm: "студии",
      ...discRaw,
      cards: Array.isArray(discRaw.cards)
        ? discRaw.cards.map((card, idx) => ({
            id: card?.id || "discount-" + (idx + 1),
            title: card?.title || "",
            description: card?.description || "",
            accent: Boolean(card?.accent),
            items: Array.isArray(card?.items)
              ? card.items.map(it => ({ label: it?.label || "", value: it?.value || "" }))
              : []
          }))
        : []
    };
    data.studio = {
      aboutEyebrow: "О студии",
      aboutTitlePrefix: "Студия",
      aboutTitleEm: "«Ю-ль»",
      aboutText: "",
      logoImage: "assets/studio-logo.webp",
      contactsEyebrow: "Контакты",
      contactsTitle: "Запись в студию",
      address: "",
      mapUrl: "",
      mapLabel: "Открыть в 2ГИС",
      bookMessengerLabel: "Выбрать мессенджер",
      phoneDisplay: "",
      phoneTel: "",
      whatsappPhone: "",
      maxPersonalUrl: "",
      maxChannelUrl: "",
      maxChannelTitle: "Канал студии в MAX",
      maxQrImage: "assets/qr-max.png",
      vkChannelUrl: "",
      vkChannelTitle: "Канал студии во ВКонтакте",
      vkQrImage: "assets/qr-vk.png",
      footerTagline: "Студия эстетики тела и лица",
      footerNote: "",
      mediaNotice: "",
      ...(data.studio || {})
    };
        services: Array.isArray(data.services)
      ? data.services.map((srv, idx) => ({
          id: srv?.id || "service-" + (idx + 1),
          visible: srv?.visible !== false,
          allowMultipleRates: Boolean(srv?.allowMultipleRates),
          groups: Array.isArray(srv?.groups) ? [...srv.groups] : [],
          category: srv?.category || "",
          title: srv?.title || "",
          caption: srv?.caption || "",
          price: srv?.price || "",
          description: srv?.description || "",
          schedule: Array.isArray(srv?.schedule)
            ? srv.schedule.map(pair => [String(pair?.[0] ?? ""), String(pair?.[1] ?? "")])
            : [],
          rateTitle: srv?.rateTitle || "",
          rates: Array.isArray(srv?.rates)
            ? srv.rates.map(rate => {
                const name = String(rate?.[0] ?? "");
                const val = rate?.[1];
                if (Array.isArray(val)) return [name, [Number(val[0]) || 0, Number(val[1]) || 0]];
                if (val === null || val === undefined || val === "") return [name, null];
                const num = Number(val);
                return [name, Number.isFinite(num) ? num : 0];
              })
            : [],
          notes: Array.isArray(srv?.notes) ? srv.notes.map(n => String(n ?? "")) : [],
          related: srv?.related || "",
          relatedLabel: srv?.relatedLabel || "",
          priceSheet: srv?.priceSheet || "",
          photos: Array.isArray(srv?.photos)
            ? srv.photos.map(ph => ({
                src: ph?.src || "",
                alt: ph?.alt || "",
                ...(ph?.source ? { source: ph.source } : {}),
                ...(ph?.supplied !== undefined ? { supplied: ph.supplied } : {})
              }))
            : [],
          videos: Array.isArray(srv?.videos)
            ? srv.videos.map(v => ({
                src: v?.src || "",
                poster: v?.poster || "",
                title: v?.title || ""
              }))
            : []
        }))
      : [];
    return data;
  }

  // Резолвер медиа-URL
  async function resolveMedia(rawSrc) {
    if (!rawSrc) return "";
    const key = String(rawSrc).trim();
    if (!key) return "";
    if (state.mediaCache.has(key)) {
      return state.mediaCache.get(key);
    }
    try {
      const resolved = await Promise.resolve(window.StudioAdminAPI.resolveMediaUrl(key));
      const finalUrl = typeof resolved === "string" ? resolved : "";
      if (finalUrl) {
        state.mediaCache.set(key, finalUrl);
      }
      return finalUrl;
    } catch {
      return "";
    }
  }

  function applyMediaImage(imgEl, rawSrc) {
    const raw = rawSrc || "";
    imgEl.dataset.rawSrc = raw;
    if (!raw) {
      imgEl.removeAttribute("src");
      return;
    }
    resolveMedia(raw).then(resolved => {
      if (imgEl.dataset.rawSrc === raw && resolved) {
        imgEl.src = resolved;
      }
    });
  }

  function applyMediaVideo(videoEl, rawSrc, rawPoster) {
    const src = rawSrc || "";
    const poster = rawPoster || "";
    videoEl.dataset.rawSrc = src;
    if (poster) {
      resolveMedia(poster).then(resolvedPoster => {
        if (videoEl.dataset.rawSrc === src && resolvedPoster) {
          videoEl.poster = resolvedPoster;
        }
      });
    } else {
      videoEl.removeAttribute("poster");
    }
    if (src) {
      resolveMedia(src).then(resolvedSrc => {
        if (videoEl.dataset.rawSrc === src && resolvedSrc) {
          videoEl.src = resolvedSrc;
        }
      });
    } else {
      videoEl.removeAttribute("src");
    }
  }

  // Извлечение постера из видео на клиенте
  function extractVideoPoster(file) {
    return new Promise(resolve => {
      const objectUrl = URL.createObjectURL(file);
      const video = document.createElement("video");
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.setAttribute("muted", "");
      video.setAttribute("playsinline", "");
      video.className = "sr-video-probe";
      document.body.appendChild(video);

      let settled = false;
      let hardTimeout = null;
      let seekTimeout = null;

      const finish = blob => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimeout);
        clearTimeout(seekTimeout);
        video.pause();
        video.removeAttribute("src");
        try { video.load(); } catch {}
        video.remove();
        URL.revokeObjectURL(objectUrl);
        resolve(blob);
      };

      hardTimeout = setTimeout(() => finish(null), 9000);

      const captureFrame = () => {
        try {
          const vw = video.videoWidth;
          const vh = video.videoHeight;
          if (!vw || !vh) {
            finish(null);
            return;
          }
          const maxDim = 960;
          const scale = Math.min(1, maxDim / Math.max(vw, vh));
          const cw = Math.max(1, Math.round(vw * scale));
          const ch = Math.max(1, Math.round(vh * scale));
          const canvas = document.createElement("canvas");
          canvas.width = cw;
          canvas.height = ch;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            finish(null);
            return;
          }
          ctx.drawImage(video, 0, 0, cw, ch);
          canvas.toBlob(webpBlob => {
            if (webpBlob && webpBlob.size > 0) {
              finish(webpBlob);
            } else {
              canvas.toBlob(jpegBlob => finish(jpegBlob && jpegBlob.size > 0 ? jpegBlob : null), "image/jpeg", 0.86);
            }
          }, "image/webp", 0.86);
        } catch {
          finish(null);
        }
      };

      video.addEventListener("error", () => finish(null), { once: true });
      video.addEventListener("loadeddata", () => {
        const dur = Number.isFinite(video.duration) ? video.duration : 0;
        if (dur > 0.35) {
          const targetTime = Math.min(1.0, Math.max(0.15, dur * 0.15));
          video.addEventListener("seeked", () => captureFrame(), { once: true });
          seekTimeout = setTimeout(() => captureFrame(), 1600);
          try {
            video.currentTime = targetTime;
          } catch {
            captureFrame();
          }
        } else {
          captureFrame();
        }
      }, { once: true });

      video.src = objectUrl;
      try { video.load(); } catch {}
    });
  }

  // Тост-уведомления
  function showToast(message, type = "info", duration = 3800) {
    if (!dom.toastRegion) return;
    const iconName = type === "success" ? "i-check" : type === "error" ? "i-alert" : "i-spark";
    const toast = el("div", {
      className: "toast" + (type === "success" ? " is-success" : type === "error" ? " is-error" : ""),
      role: "status"
    }, svgIcon(iconName), el("span", {}, message));
    dom.toastRegion.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, duration);
  }

  // Модал подтверждения
  function showConfirm({ title, message, extra = "", okLabel = "Подтвердить", cancelLabel = "Отмена", danger = false }) {
    return new Promise(resolve => {
      dom.confirmTitle.textContent = title || "Подтвердите действие";
      dom.confirmMessage.textContent = message || "";
      if (extra) {
        dom.confirmExtra.textContent = extra;
        dom.confirmExtra.hidden = false;
      } else {
        dom.confirmExtra.hidden = true;
      }
      dom.confirmOkBtn.textContent = okLabel;
      dom.confirmCancelBtn.textContent = cancelLabel;
      dom.confirmOkBtn.className = danger ? "pill pill-danger-solid" : "pill pill-dark";

      let settled = false;
      const done = answer => {
        if (settled) return;
        settled = true;
        cleanup();
        if (dom.confirmDialog.open) dom.confirmDialog.close();
        document.body.classList.remove("modal-open");
        resolve(answer);
      };

      const onOk = () => done(true);
      const onCancel = () => done(false);
      const onClose = () => done(false);

      const cleanup = () => {
        dom.confirmOkBtn.removeEventListener("click", onOk);
        dom.confirmCancelBtn.removeEventListener("click", onCancel);
        dom.confirmDialog.removeEventListener("close", onClose);
      };

      dom.confirmOkBtn.addEventListener("click", onOk);
      dom.confirmCancelBtn.addEventListener("click", onCancel);
      dom.confirmDialog.addEventListener("close", onClose);

      document.body.classList.add("modal-open");
      dom.confirmDialog.showModal();
    });
  }

  // Просмотрщик фото или видео
  async function openPreviewModal({ title, type = "image", src, poster = "" }) {
    dom.previewTitle.textContent = title || "Просмотр";
    dom.previewBody.replaceChildren(el("p", { style: { color: "#fff" } }, "Загрузка…"));
    document.body.classList.add("modal-open");
    dom.previewDialog.showModal();

    if (type === "video") {
      const video = el("video", { controls: true, playsinline: true, autoplay: false });
      applyMediaVideo(video, src, poster);
      dom.previewBody.replaceChildren(video);
    } else {
      const img = el("img", { alt: title || "" });
      applyMediaImage(img, src);
      dom.previewBody.replaceChildren(img);
    }
  }

  // Черновик в sessionStorage при истечении сессии (401)
  function savePendingDraft() {
    if (!state.data || !state.isDirty) return false;
    try {
      sessionStorage.setItem(
        PENDING_DRAFT_KEY,
        JSON.stringify({ data: cloneData(state.data), savedAt: new Date().toISOString() })
      );
      return true;
    } catch {
      return false;
    }
  }

  function readPendingDraft() {
    try {
      const raw = sessionStorage.getItem(PENDING_DRAFT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.data && typeof parsed.data === "object") {
        return parsed;
      }
    } catch {
      // ignore corrupted draft
    }
    return null;
  }

  function clearPendingDraft() {
    try {
      sessionStorage.removeItem(PENDING_DRAFT_KEY);
    } catch {
      // ignore
    }
  }

  function handleUnauthorizedSession(message) {
    const saved = savePendingDraft();
    state.editingServiceId = null;
    if (dom.drawerBackdrop) dom.drawerBackdrop.hidden = true;
    document.body.classList.remove("drawer-open");
    showLoginScreen();
    showToast(
      message ||
        (saved
          ? "Сессия истекла. Несохранённый черновик сохранён в этой вкладке — войдите снова."
          : "Сессия истекла. Пожалуйста, войдите снова."),
      "error",
      6000
    );
  }

  // Управление dirty-состоянием и сохранением
  function markDirty(dirty = true) {
    state.isDirty = Boolean(dirty);
    updateSaveControls();
  }

  function updateSaveControls() {
    if (!dom.saveBtn) return;
    dom.saveBtn.classList.toggle("is-dirty", state.isDirty);
    if (state.isSaving) {
      dom.saveBtn.disabled = true;
      dom.saveBtnText.textContent = "Сохраняем…";
      dom.mobileSaveBtn.disabled = true;
      dom.mobileSaveBtn.textContent = "Сохраняем…";
    } else if (state.isDirty) {
      dom.saveBtn.disabled = false;
      dom.saveBtnText.textContent = "Сохранить изменения";
      dom.mobileSaveBtn.disabled = false;
      dom.mobileSaveBtn.textContent = "Сохранить";
    } else {
      dom.saveBtn.disabled = true;
      dom.saveBtnText.textContent = "Сохранено";
      dom.mobileSaveBtn.disabled = true;
    }
    if (dom.drawerSaveBtn) {
      dom.drawerSaveBtn.disabled = state.isSaving;
      dom.drawerSaveBtn.textContent = state.isSaving ? "Сохраняем…" : "Сохранить на сайте";
    }
    qsa(".drawer-footer-save-btn").forEach(btn => {
      btn.disabled = state.isSaving;
      const span = qs("span", btn);
      if (span) span.textContent = state.isSaving ? "Сохраняем…" : "Сохранить на сайте";
    });
    const showMobileBar = state.authenticated && state.isDirty;
    dom.mobileSaveBar.hidden = !showMobileBar;
    document.body.classList.toggle("has-dirty-bar", showMobileBar);
  }

  function updateModeBadges() {
    const server = isServerMode(state.mode);
    const github = state.mode === "github";
    const localFile = isLocalFileMode(state.mode);
    const fullText = server
      ? (github ? "GitHub подключён" : "Сервер подключён")
      : localFile
        ? "Открыто из папки"
        : "Сервер не запущен";
    const shortText = server
      ? (github ? "GitHub" : "Сервер")
      : localFile
        ? "Папка"
        : "Офлайн";

    if (dom.loginModePill) {
      dom.loginModePill.textContent = fullText;
      dom.loginModePill.classList.toggle("is-server", server);
    }
    if (dom.modeBadge) {
      dom.modeBadge.classList.toggle("is-server", server);
      dom.modeBadge.title = server
        ? (github ? "Изменения сохраняются коммитом в GitHub; публикация может занять несколько минут" : "Изменения сохраняются на сервере и сразу видны на сайте")
        : localFile
          ? "Локальный режим из папки: правки видны в этом браузере, для записи в файлы выберите «Сохранить в папку data» в настройках"
          : "Сервер управления не обнаружен";
      dom.modeBadgeText.replaceChildren(
        el("span", { className: "mode-badge-full" }, fullText),
        el("span", { className: "mode-badge-short" }, shortText)
      );
    }
  }

  function validateServicesBeforeSave(services) {
    for (const srv of services) {
      if (!String(srv.title || "").trim()) {
        return {
          serviceId: srv.id,
          message: "У одной из процедур не заполнено название. Заполните его перед сохранением.",
        };
      }
      if (!Array.isArray(srv.rates)) continue;
      for (const rate of srv.rates) {
        const val = rate?.[1];
        if (val === null) continue;
        if (Array.isArray(val)) {
          const rawLow = val[0];
          const rawHigh = val[1];
          const low = rawLow === "" || rawLow === undefined || rawLow === null ? NaN : Number(rawLow);
          const high = rawHigh === "" || rawHigh === undefined || rawHigh === null ? NaN : Number(rawHigh);
          if (!Number.isFinite(low) || !Number.isFinite(high) || low < 0 || high < 0) {
            return {
              serviceId: srv.id,
              message: `Заполните обе границы цены в процедуре «${srv.title || srv.id}» (или выберите «По запросу»).`,
            };
          }
          if (low > high) {
            return {
              serviceId: srv.id,
              message: `В процедуре «${srv.title || srv.id}» цена «от» больше цены «до».`,
            };
          }
        } else {
          const num = val === "" || val === undefined ? NaN : Number(val);
          if (!Number.isFinite(num) || num < 0) {
            return {
              serviceId: srv.id,
              message: `Заполните цену тарифа в процедуре «${srv.title || srv.id}» (или выберите «По запросу»).`,
            };
          }
        }
      }
    }
    return null;
  }

  async function saveChanges() {
    if (state.isSaving || !state.data) return;

    const validationErr = validateServicesBeforeSave(state.data.services);
    if (validationErr) {
      showToast(validationErr.message, "error", 5000);
      openServiceDrawer(validationErr.serviceId);
      return;
    }

    state.isSaving = true;
    updateSaveControls();
    try {
      const payload = cloneData(state.data);
      for (const srv of payload.services) {
        if (Array.isArray(srv.rates)) {
          srv.rates = srv.rates.map(rate => {
            if (rate[1] === null) return [String(rate[0] ?? ""), null];
            if (Array.isArray(rate[1])) return [String(rate[0] ?? ""), [Number(rate[1][0]), Number(rate[1][1])]];
            return [String(rate[0] ?? ""), Number(rate[1])];
          });
        }
      }

      const res = await window.StudioAdminAPI.saveContent(payload);
      if (res && res.unauthorized) {
        handleUnauthorizedSession();
        return;
      }
      if (res && res.ok === false) {
        throw new Error(res.error || "Не удалось сохранить изменения");
      }
      clearPendingDraft();
      state.isDirty = false;
      showToast(
        isLocalFileMode(state.mode)
          ? "Сохранено для просмотра в браузере (откройте index.html из этой же папки)"
          : "Изменения сохранены на сайте",
        "success"
      );
    } catch (err) {
      showToast(err?.message || "Ошибка при сохранении", "error", 5000);
    } finally {
      state.isSaving = false;
      updateSaveControls();
    }
  }

  // Работа с медиатекой и загрузкой файлов
  async function loadMediaList(force = false) {
    if (!force && state.mediaList) return state.mediaList;
    state.mediaLoading = true;
    try {
      const res = await window.StudioAdminAPI.listMedia();
      if (res && res.unauthorized) {
        handleUnauthorizedSession();
        return state.mediaList || [];
      }
      if (res && !Array.isArray(res) && res.ok === false && res.error) {
        showToast(res.error, "error");
      }
      const rawList = Array.isArray(res) ? res : (res?.items || res?.files || []);
      state.mediaList = rawList.map(item => {
        if (typeof item === "string") {
          return {
            url: item,
            name: baseName(item),
            kind: isVideoPath(item) ? "video" : "image",
            size: 0,
            uploaded: isUploadedUrl(item),
            deletable: isUploadedUrl(item),
            posterUrl: ""
          };
        }
        const url = item?.url || item?.src || item?.path || "";
        const rawKind = String(item?.kind || "").toLowerCase();
        const kind = (rawKind === "video" || (!rawKind && isVideoPath(url))) ? "video" : "image";
        const sourceStr = String(item?.source || "").toLowerCase();
        const uploaded = item?.uploaded !== undefined
          ? Boolean(item.uploaded)
          : (isUploadedUrl(url) || sourceStr === "idb" || sourceStr === "upload" || sourceStr === "uploads");
        const deletable = item?.deletable !== undefined
          ? Boolean(item.deletable)
          : (isServerMode(state.mode) ? (isUploadedUrl(url) || sourceStr === "upload" || sourceStr === "uploads") : url.startsWith("idb://"));
        return {
          url,
          name: item?.name || baseName(url),
          kind,
          size: Number(item?.size) || 0,
          uploaded,
          deletable,
          posterUrl: item?.posterUrl || item?.poster || ""
        };
      }).filter(item => Boolean(item.url));
    } catch (err) {
      showToast(err?.message || "Не удалось загрузить список медиафайлов", "error");
      state.mediaList = state.mediaList || [];
    } finally {
      state.mediaLoading = false;
    }
    return state.mediaList;
  }

  async function uploadImageFile(file) {
    const fileError = validateImageFileSelection(file);
    if (fileError) {
      throw new Error(fileError);
    }
    const res = await window.StudioAdminAPI.uploadMedia(file, { kind: "photo" });
    if (res && res.unauthorized) {
      handleUnauthorizedSession();
      throw new Error("Требуется повторный вход");
    }
    if (!res || res.ok === false || !res.url) {
      throw new Error(res?.error || "Не удалось загрузить изображение");
    }
    state.mediaList = null;
    return res;
  }

  async function uploadVideoFile(file) {
    const posterBlob = await extractVideoPoster(file);
    const res = await window.StudioAdminAPI.uploadMedia(file, { kind: "video", posterBlob });
    if (res && res.unauthorized) {
      handleUnauthorizedSession();
      throw new Error("Требуется повторный вход");
    }
    if (!res || res.ok === false || !res.url) {
      throw new Error(res?.error || "Не удалось загрузить видео");
    }
    state.mediaList = null;
    return { ...res, hadPosterBlob: Boolean(posterBlob) };
  }

  function findMediaUsages(targetUrl) {
    if (!state.data || !targetUrl) return [];
    const usages = [];
    const norm = s => String(s || "").trim();
    const t = norm(targetUrl);

    state.data.services.forEach(srv => {
      const label = srv.title || srv.id;
      if ((srv.photos || []).some(ph => norm(ph.src) === t)) {
        usages.push("Процедура «" + label + "» (фото)");
      }
      if ((srv.videos || []).some(v => norm(v.src) === t)) {
        usages.push("Процедура «" + label + "» (видео)");
      }
      if ((srv.videos || []).some(v => norm(v.poster) === t)) {
        usages.push("Процедура «" + label + "» (постер видео)");
      }
      if (norm(resolvePriceSheetPreviewPath(srv.priceSheet)) === t || norm(srv.priceSheet) === t) {
        usages.push("Процедура «" + label + "» (прайс-лист)");
      }
    });

    (state.data.hero?.slides || []).forEach((slide, idx) => {
      if (norm(slide.image) === t || norm(slide.mobileImage) === t) {
        usages.push("Первый экран, слайд " + (idx + 1));
      }
    });

    if (norm(state.data.coursesSection?.machineImage) === t) {
      usages.push("Секция «Комплексы Vortex» (фото аппарата)");
    }
    if (norm(state.data.studio?.logoImage) === t) {
      usages.push("Раздел «О студии» (логотип)");
    }
    if (norm(state.data.studio?.maxQrImage) === t) {
      usages.push("Контакты (QR-код MAX)");
    }
    if (norm(state.data.studio?.vkQrImage) === t) {
      usages.push("Контакты (QR-код ВКонтакте)");
    }

    return usages;
  }

  async function deleteMediaWithConfirm(url, name) {
    const usages = findMediaUsages(url);
    const confirmed = await showConfirm({
      title: "Удалить файл из медиатеки?",
      message: "Файл «" + (name || baseName(url)) + "» будет удалён без возможности восстановления.",
      extra: usages.length
        ? "Внимание! Этот файл сейчас используется на сайте:\n• " + usages.join("\n• ")
        : "Сейчас этот файл нигде на сайте не используется.",
      okLabel: "Удалить файл",
      danger: true
    });
    if (!confirmed) return false;

    try {
      const res = await window.StudioAdminAPI.deleteMedia(url);
      if (res && res.unauthorized) {
        handleUnauthorizedSession();
        return false;
      }
      if (res && res.ok === false) {
        throw new Error(res.error || "Не удалось удалить файл");
      }
      state.mediaCache.delete(url);
      state.mediaList = null;
      showToast("Файл удалён", "success");
      return true;
    } catch (err) {
      showToast(err?.message || "Ошибка при удалении файла", "error");
      return false;
    }
  }

  function collectSiteMediaItems() {
    if (!state.data) return [];
    const seen = new Set();
    const out = [];
    const add = (url, name, kind, posterUrl = "") => {
      if (!url || seen.has(url)) return;
      seen.add(url);
      out.push({ url, name: name || baseName(url), kind, size: 0, uploaded: false, deletable: false, posterUrl });
    };
    (state.data.hero?.slides || []).forEach((s, i) => {
      add(s.image, "Первый экран · слайд " + (i + 1), "image");
      add(s.mobileImage, "Первый экран · моб. слайд " + (i + 1), "image");
    });
    add(state.data.coursesSection?.machineImage, "Аппарат Vortex", "image");
    add(state.data.studio?.logoImage, "Логотип студии", "image");
    add(state.data.studio?.maxQrImage, "QR-код MAX", "image");
    add(state.data.studio?.vkQrImage, "QR-код ВКонтакте", "image");
    (state.data.services || []).forEach(srv => {
      (srv.photos || []).forEach(ph => add(ph.src, (srv.title || srv.id) + " · " + baseName(ph.src), "image"));
      (srv.videos || []).forEach(v => add(v.src, v.title || baseName(v.src), "video", v.poster || ""));
      if (srv.priceSheet) add(resolvePriceSheetPreviewPath(srv.priceSheet), "Прайс · " + (srv.title || srv.id), "image");
    });
    return out;
  }

  // Модалка выбора медиафайла из медиатеки
  async function openMediaPicker({ kind = "image", title = "Выбрать изображение", onSelect }) {
    dom.mediaPickerTitle.textContent = title;
    dom.mediaPickerBody.replaceChildren(el("p", { style: { color: "var(--muted)" } }, "Загружаем галерею…"));
    document.body.classList.add("modal-open");
    dom.mediaPickerDialog.showModal();

    const apiList = await loadMediaList(false);
    const seenUrls = new Set(apiList.map(i => i.url));
    const list = apiList.concat(collectSiteMediaItems().filter(i => !seenUrls.has(i.url)));
    let filterMode = kind === "video" ? "video" : "image";
    let searchText = "";

    const renderPicker = () => {
      const filtered = list.filter(item => {
        if (filterMode === "image" && item.kind !== "image") return false;
        if (filterMode === "video" && item.kind !== "video") return false;
        if (filterMode === "uploaded" && !item.uploaded) return false;
        if (searchText) {
          const q = searchText.toLowerCase();
          return (item.name + " " + item.url).toLowerCase().includes(q);
        }
        return true;
      });

      const uploadInput = el("input", {
        type: "file",
        className: "sr-file-input",
        accept: kind === "video" ? VIDEO_FILE_ACCEPT : PHOTO_FILE_ACCEPT
      });
      uploadInput.addEventListener("change", async () => {
        const file = uploadInput.files?.[0];
        if (!file) return;
        try {
          showToast(kind === "video" ? "Загружаем видео…" : "Загружаем фото…");
          const res = kind === "video" ? await uploadVideoFile(file) : await uploadImageFile(file);
          await loadMediaList(true);
          if (dom.mediaPickerDialog.open) dom.mediaPickerDialog.close();
          document.body.classList.remove("modal-open");
          onSelect(res.url, res);
        } catch (err) {
          showToast(err?.message || "Ошибка загрузки файла", "error");
        }
      });

      const topControls = el("div", { className: "search-row" },
        el("div", { className: "search-input-wrap" },
          svgIcon("i-search"),
          el("input", {
            type: "search",
            placeholder: "Поиск по имени файла…",
            value: searchText,
            onInput: e => {
              searchText = e.target.value;
              renderGridOnly();
            }
          })
        ),
        el("label", { className: "pill pill-dark" },
          svgIcon("i-upload"),
          el("span", {}, kind === "video" ? "Загрузить видео" : "Загрузить фото"),
          uploadInput
        )
      );

      const tabs = el("div", { className: "filter-bar" },
        ...[
          { id: kind === "video" ? "video" : "image", label: kind === "video" ? "Все видео" : "Все фото" },
          { id: "uploaded", label: "Загруженные вручную" },
          { id: "all", label: "Все файлы" }
        ].map(f => el("button", {
          type: "button",
          className: "filter-pill",
          "aria-pressed": String(filterMode === f.id),
          onClick: () => {
            filterMode = f.id;
            renderPicker();
          }
        }, f.label))
      );

      const gridContainer = el("div", { className: "picker-grid" });
      const fillGrid = items => {
        if (!items.length) {
          gridContainer.replaceChildren(el("p", { className: "col-span-full", style: { color: "var(--muted)" } }, "Файлы не найдены."));
          return;
        }
        gridContainer.replaceChildren(...items.map(item => {
          const thumb = item.kind === "video"
            ? (item.posterUrl
                ? (() => { const img = el("img", { alt: item.name }); applyMediaImage(img, item.posterUrl); return img; })()
                : el("div", { style: { aspectRatio: "1.35", display: "grid", placeItems: "center", background: "#23251d", color: "#fff" } }, svgIcon("i-video")))
            : (() => { const img = el("img", { alt: item.name, loading: "lazy" }); applyMediaImage(img, item.url); return img; })();

          return el("button", {
            type: "button",
            className: "picker-item",
            onClick: () => {
              dom.mediaPickerDialog.close();
              document.body.classList.remove("modal-open");
              onSelect(item.url, item);
            }
          }, thumb, el("span", {}, item.name));
        }));
      };

      const renderGridOnly = () => {
        const subFiltered = list.filter(item => {
          if (filterMode === "image" && item.kind !== "image") return false;
          if (filterMode === "video" && item.kind !== "video") return false;
          if (filterMode === "uploaded" && !item.uploaded) return false;
          if (searchText) {
            const q = searchText.toLowerCase();
            return (item.name + " " + item.url).toLowerCase().includes(q);
          }
          return true;
        });
        fillGrid(subFiltered);
      };

      fillGrid(filtered);
      dom.mediaPickerBody.replaceChildren(topControls, tabs, gridContainer);
    };

    renderPicker();
  }

  // Хелпер: блок выбора/загрузки одного изображения (для логотипа, QR, фото аппарата)
  function createImagePickerControl({ label, value, hint = "", cover = false, allowClear = false, onChange }) {
    const thumbImg = el("img", { alt: label });
    const emptyBox = el("span", { style: { fontSize: "0.75rem", color: "var(--muted)" } }, "Нет");
    const thumbBox = el("div", { className: "image-field-thumb" + (cover ? " is-cover" : "") });

    const pathLabel = el("span", { className: "image-field-path" });

    const refreshThumb = val => {
      if (val) {
        thumbBox.replaceChildren(thumbImg);
        applyMediaImage(thumbImg, val);
        pathLabel.textContent = val;
      } else {
        thumbBox.replaceChildren(emptyBox);
        pathLabel.textContent = "Файл не выбран";
      }
    };
    refreshThumb(value);

    const fileInput = el("input", {
      type: "file",
      className: "sr-file-input",
      accept: PHOTO_FILE_ACCEPT
    });
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        showToast("Загружаем изображение…");
        const res = await uploadImageFile(file);
        onChange(res.url);
        refreshThumb(res.url);
        markDirty(true);
        showToast("Изображение загружено", "success");
      } catch (err) {
        showToast(err?.message || "Ошибка загрузки изображения", "error");
      } finally {
        fileInput.value = "";
      }
    });

    const uploadBtn = el("label", { className: "pill pill-outline pill-sm" },
      svgIcon("i-upload"),
      el("span", {}, "Загрузить"),
      fileInput
    );

    const libraryBtn = el("button", {
      type: "button",
      className: "pill pill-soft pill-sm",
      onClick: () => openMediaPicker({
        kind: "image",
        title: label,
        onSelect: url => {
          onChange(url);
          refreshThumb(url);
          markDirty(true);
        }
      })
    }, svgIcon("i-images"), el("span", {}, "Из медиатеки"));

    const actions = [uploadBtn, libraryBtn];
    if (allowClear) {
      actions.push(el("button", {
        type: "button",
        className: "pill pill-danger pill-sm",
        onClick: () => {
          onChange("");
          refreshThumb("");
          markDirty(true);
        }
      }, "Очистить"));
    }

    return el("div", { className: "field" },
      el("span", { className: "field-label" }, label),
      hint ? el("span", { className: "field-hint" }, hint) : null,
      el("div", { className: "image-field-row" },
        thumbBox,
        el("div", { className: "image-field-info" },
          pathLabel,
          el("div", { style: { display: "flex", flexWrap: "wrap", gap: "0.4rem" } }, actions)
        )
      )
    );
  }

  // Перестановка элементов в массиве
  function moveArrayItem(arr, index, delta) {
    const target = index + delta;
    if (target < 0 || target >= arr.length) return false;
    const [item] = arr.splice(index, 1);
    arr.splice(target, 0, item);
    return true;
  }

  // Переключение вкладок
  function setActiveTab(tabId) {
    state.activeTab = tabId;
    qsa(".nav-item").forEach(btn => {
      if (btn.dataset.tab === tabId) {
        btn.setAttribute("aria-current", "page");
      } else {
        btn.removeAttribute("aria-current");
      }
    });
    const views = {
      services: dom.viewServices,
      hero: dom.viewHero,
      discounts: dom.viewDiscounts,
      studio: dom.viewStudio,
      media: dom.viewMedia,
      settings: dom.viewSettings
    };
    Object.entries(views).forEach(([key, sec]) => {
      sec.hidden = key !== tabId;
    });
    renderActiveTab();
  }

  function renderActiveTab() {
    if (!state.data) return;
    switch (state.activeTab) {
      case "services":
        renderServicesView();
        break;
      case "hero":
        renderHeroView();
        break;
      case "discounts":
        renderDiscountsView();
        break;
      case "studio":
        renderStudioView();
        break;
      case "media":
        renderMediaView();
        break;
      case "settings":
        renderSettingsView();
        break;
    }
  }

  // =========================================================
  // РАЗДЕЛ 1: ПРОЦЕДУРЫ И КОМПЛЕКСЫ VORTEX
  // =========================================================
  function createNewService(isCourse = false) {
    const existingIds = new Set(state.data.services.map(s => s.id));
    const baseNameText = isCourse ? "vortex-complex" : "procedure";
    const id = uniqueSlug(baseNameText, existingIds, isCourse ? "vortex" : "proc");
    const newService = {
      id,
      visible: true,
      allowMultipleRates: false,
      groups: isCourse ? ["courses"] : ["body"],
      category: isCourse ? "Комплекс Vortex" : "Для тела",
      title: isCourse ? "Новый комплекс Vortex" : "Новая процедура",
      caption: "",
      price: "По запросу",
      description: "",
      schedule: [],
      rateTitle: "Стоимость",
      rates: [["1 процедура", null]],
      notes: [],
      related: "",
      relatedLabel: "",
      priceSheet: "",
      photos: [],
      videos: []
    };
    state.data.services.push(newService);
    markDirty(true);
    renderServicesView();
    openServiceDrawer(id);
  }

  function duplicateService(serviceId) {
    const idx = state.data.services.findIndex(s => s.id === serviceId);
    if (idx < 0) return;
    const orig = state.data.services[idx];
    const existingIds = new Set(state.data.services.map(s => s.id));
    const copy = cloneData(orig);
    copy.id = uniqueSlug(orig.id + "-copy", existingIds, "copy");
    copy.title = (orig.title || "Процедура") + " (копия)";
    state.data.services.splice(idx + 1, 0, copy);
    markDirty(true);
    renderServicesView();
    showToast("Создана копия процедуры «" + copy.title + "»", "success");
  }

  async function deleteService(serviceId) {
    const idx = state.data.services.findIndex(s => s.id === serviceId);
    if (idx < 0) return;
    const srv = state.data.services[idx];
    const ok = await showConfirm({
      title: "Удалить процедуру?",
      message: "Процедура «" + (srv.title || srv.id) + "» будет убрана из каталога сайта.",
      extra: "Загруженные фотографии и видео останутся в медиатеке, их можно удалить там при необходимости.",
      okLabel: "Удалить",
      danger: true
    });
    if (!ok) return;
    state.data.services.splice(idx, 1);
    if (state.editingServiceId === serviceId) {
      closeServiceDrawer();
    }
    markDirty(true);
    renderServicesView();
    showToast("Процедура удалена из каталога");
  }

  function matchesServiceFilter(srv, filter) {
    if (filter === "all") return true;
    if (filter === "hidden") return srv.visible === false;
    return (srv.groups || []).includes(filter);
  }

  function renderServicesView() {
    const services = state.data.services;
    const searchQ = state.serviceSearch.trim().toLowerCase();
    const categories = (state.data.categories || []).filter(c => c.id !== "all");

    const filterOptions = [
      { id: "all", label: "Все", count: services.length },
      ...categories.map(c => ({
        id: c.id,
        label: c.label,
        count: services.filter(s => (s.groups || []).includes(c.id)).length
      })),
      {
        id: "courses",
        label: "Комплексы Vortex",
        count: services.filter(s => (s.groups || []).includes("courses")).length
      },
      {
        id: "hidden",
        label: "Скрытые",
        count: services.filter(s => s.visible === false).length
      }
    ];

    const filtered = services.filter(srv => {
      if (!matchesServiceFilter(srv, state.serviceFilter)) return false;
      if (!searchQ) return true;
      const haystack = [srv.title, srv.caption, srv.category, srv.price, srv.description]
        .join(" ")
        .toLowerCase();
      return haystack.includes(searchQ);
    });

    const canReorder = state.serviceFilter === "all" && !searchQ;

    const header = el("div", { className: "section-header" },
      el("div", { className: "section-header-copy" },
        el("p", { className: "eyebrow" }, el("span"), "Каталог сайта"),
        el("h1", { className: "page-title" }, "Процедуры и ", el("em", {}, "комплексы Vortex")),
        el("p", {}, "Редактируйте цены, описания, тарифы, фотографии и видео. Перестановка порядка доступна при фильтре «Все» без поиска.")
      ),
      el("div", { className: "section-actions" },
        el("button", {
          type: "button",
          className: "pill pill-dark",
          onClick: () => createNewService(false)
        }, svgIcon("i-plus"), el("span", {}, "Новая процедура")),
        el("button", {
          type: "button",
          className: "pill pill-gold",
          onClick: () => createNewService(true)
        }, svgIcon("i-plus"), el("span", {}, "Новый комплекс Vortex"))
      )
    );

    const searchInput = el("input", {
      type: "search",
      placeholder: "Поиск по названию, цене или описанию…",
      value: state.serviceSearch,
      "aria-label": "Поиск процедур"
    });
    searchInput.addEventListener("input", () => {
      state.serviceSearch = searchInput.value;
      renderServiceListOnly();
    });

    const toolbar = el("div", { className: "panel catalog-toolbar" },
      el("div", { className: "search-row" },
        el("div", { className: "search-input-wrap" }, svgIcon("i-search"), searchInput)
      ),
      el("div", { className: "filter-bar", role: "group", "aria-label": "Фильтр процедур" },
        ...filterOptions.map(opt => el("button", {
          type: "button",
          className: "filter-pill",
          "aria-pressed": String(state.serviceFilter === opt.id),
          onClick: () => {
            state.serviceFilter = opt.id;
            renderServicesView();
          }
        }, el("span", {}, opt.label), el("span", { className: "count" }, opt.count)))
      )
    );

    const listContainer = el("div", { className: "service-list", id: "service-list-container" });

    const buildServiceListNodes = items => {
      if (!items.length) {
        return [
          el("div", { className: "empty-state" },
            el("h3", {}, "Ничего не нашлось"),
            el("p", {}, "Попробуйте очистить поиск или выбрать другой раздел."),
            el("button", {
              type: "button",
              className: "pill pill-outline",
              onClick: () => {
                state.serviceSearch = "";
                state.serviceFilter = "all";
                renderServicesView();
              }
            }, "Показать все процедуры")
          )
        ];
      }

      return items.map(srv => {
        const realIndex = services.indexOf(srv);
        const cover = srv.photos?.[0]?.src || srv.videos?.[0]?.poster || "";
        const thumbEl = el("div", { className: "service-thumb" });
        if (cover) {
          const img = el("img", { alt: srv.title || "", loading: "lazy" });
          applyMediaImage(img, cover);
          thumbEl.appendChild(img);
        } else {
          thumbEl.appendChild(svgIcon("i-images"));
        }

        const photoCount = (srv.photos || []).length;
        const videoCount = (srv.videos || []).length;
        const isCourse = (srv.groups || []).includes("courses");
        const mediaText = [
          pluralize(photoCount, "фото", "фото", "фото"),
          videoCount ? pluralize(videoCount, "видео", "видео", "видео") : null
        ].filter(Boolean).join(" · ");

        const badges = el("div", { className: "service-badges" },
          srv.category ? el("span", { className: "badge" }, srv.category) : null,
          isCourse ? el("span", { className: "badge badge-course" }, "Комплекс Vortex") : null,
          srv.visible === false ? el("span", { className: "badge badge-hidden" }, "Скрыта с сайта") : null,
          el("span", { className: "badge badge-media" }, mediaText)
        );

        const visBtn = el("button", {
          type: "button",
          className: "icon-btn icon-btn-outline",
          title: srv.visible !== false ? "Скрыть с сайта" : "Показывать на сайте",
          "aria-label": srv.visible !== false ? "Скрыть «" + srv.title + "»" : "Показать «" + srv.title + "»",
          onClick: () => {
            srv.visible = srv.visible === false;
            markDirty(true);
            renderServicesView();
          }
        }, svgIcon(srv.visible !== false ? "i-eye" : "i-eye-off"));

        const orderBtns = canReorder
          ? el("div", { className: "order-btns" },
              el("button", {
                type: "button",
                className: "icon-btn icon-btn-outline",
                disabled: realIndex === 0,
                title: "Поднять выше",
                "aria-label": "Поднять «" + srv.title + "» выше",
                onClick: () => {
                  if (moveArrayItem(services, realIndex, -1)) {
                    markDirty(true);
                    renderServicesView();
                  }
                }
              }, svgIcon("i-up")),
              el("button", {
                type: "button",
                className: "icon-btn icon-btn-outline",
                disabled: realIndex === services.length - 1,
                title: "Опустить ниже",
                "aria-label": "Опустить «" + srv.title + "» ниже",
                onClick: () => {
                  if (moveArrayItem(services, realIndex, 1)) {
                    markDirty(true);
                    renderServicesView();
                  }
                }
              }, svgIcon("i-down"))
            )
          : null;

        return el("article", {
          className: "service-row" + (srv.visible === false ? " is-hidden-service" : "")
        },
          thumbEl,
          el("div", { className: "service-meta" },
            badges,
            el("div", { className: "service-title-line" },
              el("h2", { className: "service-title" }, srv.title || "Без названия"),
              el("span", { className: "service-price-tag" }, srv.price || "По запросу")
            ),
            el("p", { className: "service-caption" }, srv.caption || srv.description || "Описание пока не заполнено")
          ),
          el("div", { className: "service-actions" },
            orderBtns,
            visBtn,
            el("button", {
              type: "button",
              className: "icon-btn icon-btn-outline",
              title: "Создать копию",
              "aria-label": "Дублировать «" + srv.title + "»",
              onClick: () => duplicateService(srv.id)
            }, svgIcon("i-copy")),
            el("button", {
              type: "button",
              className: "icon-btn icon-btn-danger",
              title: "Удалить процедуру",
              "aria-label": "Удалить «" + srv.title + "»",
              onClick: () => deleteService(srv.id)
            }, svgIcon("i-trash")),
            el("button", {
              type: "button",
              className: "pill pill-dark pill-sm",
              onClick: () => openServiceDrawer(srv.id)
            }, svgIcon("i-edit"), el("span", {}, "Изменить"))
          )
        );
      });
    };

    const renderServiceListOnly = () => {
      const q = state.serviceSearch.trim().toLowerCase();
      const matched = services.filter(srv => {
        if (!matchesServiceFilter(srv, state.serviceFilter)) return false;
        if (!q) return true;
        return [srv.title, srv.caption, srv.category, srv.price, srv.description]
          .join(" ")
          .toLowerCase()
          .includes(q);
      });
      listContainer.replaceChildren(...buildServiceListNodes(matched));
    };

    listContainer.replaceChildren(...buildServiceListNodes(filtered));

    // Настройки заголовка каталога и фильтров (catalogSection + categories)
    const catalogSettings = renderCatalogSettingsCard();

    dom.viewServices.replaceChildren(header, toolbar, listContainer, catalogSettings);
  }

  function renderCatalogSettingsCard() {
    const cat = state.data.catalogSection;
    const categories = state.data.categories;

    const details = el("details", { className: "details-card" },
      el("summary", {},
        el("span", {}, "Настройки заголовка каталога и кнопок фильтрации"),
        el("span", { style: { fontSize: "0.84rem", color: "var(--muted)", fontWeight: "400" } }, "Заголовки, сколько показывать сразу, названия вкладок")
      )
    );

    const catListEl = el("div", { className: "dynamic-rows" });
    const rebuildCatList = () => {
      catListEl.replaceChildren(...categories.map((item, idx) => {
        const isAll = item.id === "all";
        return el("div", { className: "pair-row" },
          el("div", { className: "field" },
            el("label", {}, "Код раздела"),
            el("input", {
              type: "text",
              value: item.id,
              disabled: isAll,
              onInput: e => {
                item.id = e.target.value;
                markDirty(true);
              }
            })
          ),
          el("div", { className: "field" },
            el("label", {}, "Название кнопки на сайте"),
            el("input", {
              type: "text",
              value: item.label,
              onInput: e => {
                item.label = e.target.value;
                markDirty(true);
              }
            })
          ),
          el("div", { className: "row-tools", style: { alignSelf: "end" } },
            !isAll ? el("button", {
              type: "button",
              className: "icon-btn icon-btn-danger",
              title: "Удалить категорию",
              onClick: () => {
                categories.splice(idx, 1);
                markDirty(true);
                rebuildCatList();
              }
            }, svgIcon("i-trash")) : el("span", { className: "badge" }, "Системная")
          )
        );
      }));
    };
    rebuildCatList();

    const body = el("div", { className: "details-body" },
      el("div", { className: "form-grid-3" },
        el("div", { className: "field" },
          el("label", {}, "Заголовок каталога (обычный текст)"),
          el("input", {
            type: "text",
            value: cat.titlePrefix,
            onInput: e => { cat.titlePrefix = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Курсивный акцент заголовка"),
          el("input", {
            type: "text",
            value: cat.titleEm,
            onInput: e => { cat.titleEm = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Сколько карточек показывать сначала"),
          el("input", {
            type: "number",
            min: "1",
            max: "50",
            value: cat.initialCount,
            onInput: e => { cat.initialCount = Math.max(1, Number(e.target.value) || 6); markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Кнопка раскрытия каталога"),
          el("input", {
            type: "text",
            value: cat.showAllLabel,
            onInput: e => { cat.showAllLabel = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Кнопка сворачивания каталога"),
          el("input", {
            type: "text",
            value: cat.collapseLabel,
            onInput: e => { cat.collapseLabel = e.target.value; markDirty(true); }
          })
        )
      ),
      el("div", { className: "field" },
        el("span", { className: "field-label" }, "Кнопки фильтров в каталоге"),
        catListEl,
        el("div", { style: { marginTop: "0.5rem" } },
          el("button", {
            type: "button",
            className: "pill pill-outline pill-sm",
            onClick: () => {
              const existing = new Set(categories.map(c => c.id));
              categories.push({ id: uniqueSlug("section", existing, "section"), label: "Новый раздел" });
              markDirty(true);
              rebuildCatList();
            }
          }, svgIcon("i-plus"), el("span", {}, "Добавить фильтр"))
        )
      )
    );

    details.appendChild(body);
    return details;
  }

  // =========================================================
  // ВЫДВИЖНОЙ РЕДАКТОР ПРОЦЕДУРЫ
  // =========================================================
  function openServiceDrawer(serviceId) {
    const srv = state.data?.services.find(s => s.id === serviceId);
    if (!srv) return;
    state.editingServiceId = serviceId;
    renderServiceDrawer(srv);
    dom.drawerBackdrop.hidden = false;
    document.body.classList.add("drawer-open");
    dom.drawerBody.scrollTop = 0;
  }

  function closeServiceDrawer() {
    if (!state.editingServiceId) return;
    state.editingServiceId = null;
    dom.drawerBackdrop.hidden = true;
    document.body.classList.remove("drawer-open");
    if (state.activeTab === "services") {
      renderServicesView();
    }
  }

  function renderServiceDrawer(srv) {
    dom.drawerSubtitle.textContent = (srv.groups || []).includes("courses") ? "Комплекс Vortex" : "Процедура каталога";
    dom.drawerTitle.textContent = srv.title || "Новая процедура";

    const categories = (state.data.categories || []).filter(c => c.id !== "all");
    const groupOptions = [
      ...categories.map(c => ({ id: c.id, label: c.label })),
      { id: "courses", label: "Комплексы Vortex" }
    ];

    // Блок 1: Основное
    const titleInput = el("input", {
      type: "text",
      value: srv.title,
      placeholder: "Например: Вакуумно-роликовый массаж",
      onInput: e => {
        srv.title = e.target.value;
        dom.drawerTitle.textContent = srv.title || "Без названия";
        markDirty(true);
      }
    });

    const categoryInput = el("input", {
      type: "text",
      value: srv.category,
      placeholder: "Например: Для тела",
      onInput: e => {
        srv.category = e.target.value;
        markDirty(true);
      }
    });

    const mainBlock = el("section", { className: "editor-block" },
      el("div", { className: "editor-block-head" },
        el("h3", {}, "Основное о процедуре"),
        el("label", { className: "switch-row", style: { padding: "0.35rem 0.75rem", gap: "0.65rem" } },
          el("span", { style: { fontSize: "0.86rem", fontWeight: "550" } }, "Показывать на сайте"),
          el("input", {
            type: "checkbox",
            className: "toggle-input",
            checked: srv.visible !== false,
            onChange: e => {
              srv.visible = e.target.checked;
              markDirty(true);
            }
          })
        )
      ),
      el("div", { className: "form-grid" },
        el("div", { className: "field col-span-full" },
          el("label", {}, "Название процедуры"),
          titleInput
        ),
        el("div", { className: "field" },
          el("label", {}, "Короткая подпись на карточке"),
          el("input", {
            type: "text",
            value: srv.caption,
            placeholder: "Например: Для женщин · Vortex",
            onInput: e => { srv.caption = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Цена на карточке"),
          el("input", {
            type: "text",
            value: srv.price,
            placeholder: "Например: от 850 ₽ или По запросу",
            onInput: e => { srv.price = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field col-span-full" },
          el("label", {}, "Бейдж категории на карточке"),
          categoryInput,
          el("div", { className: "chips-suggest" },
            ...CATEGORY_SUGGESTIONS.map(sug => el("button", {
              type: "button",
              className: "chip-btn",
              onClick: () => {
                srv.category = sug;
                categoryInput.value = sug;
                markDirty(true);
              }
            }, sug))
          )
        ),
        el("div", { className: "field col-span-full" },
          el("span", { className: "field-label" }, "В каких разделах и фильтрах показывать"),
          el("div", { className: "check-pills" },
            ...groupOptions.map(grp => el("label", { className: "check-pill" },
              el("input", {
                type: "checkbox",
                checked: (srv.groups || []).includes(grp.id),
                onChange: e => {
                  const set = new Set(srv.groups || []);
                  if (e.target.checked) set.add(grp.id);
                  else set.delete(grp.id);
                  srv.groups = Array.from(set);
                  dom.drawerSubtitle.textContent = set.has("courses") ? "Комплекс Vortex" : "Процедура каталога";
                  markDirty(true);
                }
              }),
              el("span", {}, grp.label)
            ))
          )
        ),
        el("div", { className: "field col-span-full" },
          el("label", {}, "Полное описание (в окне подробнее)"),
          el("textarea", {
            rows: "4",
            value: srv.description,
            placeholder: "Расскажите о процедуре простым языком…",
            onInput: e => { srv.description = e.target.value; markDirty(true); }
          })
        )
      )
    );

    // Блок 2: Фотографии процедуры
    const photosContainer = el("div", { className: "photo-grid" });
    let dragPhotoIndex = null;

    const rebuildPhotos = () => {
      if (!srv.photos.length) {
        photosContainer.replaceChildren(
          el("p", { className: "col-span-full", style: { color: "var(--muted)", fontSize: "0.9rem" } },
            "Пока нет фотографий. Загрузите с устройства или выберите из медиатеки — первое фото станет обложкой карточки."
          )
        );
        return;
      }
      photosContainer.replaceChildren(...srv.photos.map((photo, idx) => {
        const img = el("img", { alt: photo.alt || srv.title || "" });
        applyMediaImage(img, photo.src);

        const card = el("div", {
          className: "photo-card" + (idx === 0 ? " is-cover" : ""),
          draggable: "true"
        });

        card.addEventListener("dragstart", () => {
          dragPhotoIndex = idx;
          card.classList.add("is-dragging");
        });
        card.addEventListener("dragend", () => {
          dragPhotoIndex = null;
          card.classList.remove("is-dragging");
        });
        card.addEventListener("dragover", e => {
          if (dragPhotoIndex !== null && dragPhotoIndex !== idx) e.preventDefault();
        });
        card.addEventListener("drop", e => {
          if (dragPhotoIndex === null || dragPhotoIndex === idx) return;
          e.preventDefault();
          const [moved] = srv.photos.splice(dragPhotoIndex, 1);
          srv.photos.splice(idx, 0, moved);
          dragPhotoIndex = null;
          markDirty(true);
          rebuildPhotos();
        });

        const preview = el("div", { className: "photo-preview" },
          img,
          idx === 0 ? el("span", { className: "cover-badge" }, "Обложка") : null
        );

        const altInput = el("input", {
          type: "text",
          value: photo.alt || "",
          placeholder: "Описание фото (alt)",
          "aria-label": "Описание фото " + (idx + 1),
          onInput: e => { photo.alt = e.target.value; markDirty(true); }
        });

        const makeCoverBtn = idx > 0
          ? el("button", {
              type: "button",
              className: "chip-btn",
              onClick: () => {
                const [moved] = srv.photos.splice(idx, 1);
                srv.photos.unshift(moved);
                markDirty(true);
                rebuildPhotos();
              }
            }, "На обложку")
          : null;

        const actions = el("div", { className: "photo-card-actions" },
          el("div", { style: { display: "flex", gap: "0.25rem", alignItems: "center" } },
            el("button", {
              type: "button",
              className: "icon-btn icon-btn-outline",
              disabled: idx === 0,
              title: "Сдвинуть раньше",
              "aria-label": "Переместить фото раньше",
              onClick: () => {
                if (moveArrayItem(srv.photos, idx, -1)) { markDirty(true); rebuildPhotos(); }
              }
            }, svgIcon("i-up")),
            el("button", {
              type: "button",
              className: "icon-btn icon-btn-outline",
              disabled: idx === srv.photos.length - 1,
              title: "Сдвинуть позже",
              "aria-label": "Переместить фото позже",
              onClick: () => {
                if (moveArrayItem(srv.photos, idx, 1)) { markDirty(true); rebuildPhotos(); }
              }
            }, svgIcon("i-down")),
            makeCoverBtn
          ),
          el("button", {
            type: "button",
            className: "icon-btn icon-btn-danger",
            title: "Убрать фото из услуги",
            "aria-label": "Убрать фото",
            onClick: () => {
              srv.photos.splice(idx, 1);
              markDirty(true);
              rebuildPhotos();
            }
          }, svgIcon("i-trash"))
        );

        card.append(preview, el("div", { className: "photo-card-body" }, altInput, actions));
        return card;
      }));
    };
    rebuildPhotos();

    const handlePhotoUploadFiles = async files => {
      const rawFiles = Array.from(files || []);
      if (!rawFiles.length) return;
      const list = [];
      for (const f of rawFiles) {
        const errMsg = validateImageFileSelection(f);
        if (errMsg) {
          showToast(`«${f.name}»: ${errMsg}`, "error", 5000);
        } else {
          list.push(f);
        }
      }
      if (!list.length) return;
      let uploadedCount = 0;
      showToast("Загружаем фото (" + list.length + ")…");
      for (const file of list) {
        try {
          const res = await uploadImageFile(file);
          srv.photos.push({
            src: res.url,
            alt: srv.title || cleanTitleFromFilename(file.name)
          });
          uploadedCount += 1;
        } catch (err) {
          showToast("Ошибка при загрузке «" + file.name + "»: " + (err?.message || "не удалось"), "error");
        }
      }
      if (uploadedCount > 0) {
        markDirty(true);
        rebuildPhotos();
        showToast("Добавлено фото: " + uploadedCount, "success");
      }
    };

    const photoFileInput = el("input", {
      type: "file",
      className: "sr-file-input",
      accept: PHOTO_FILE_ACCEPT,
      multiple: true
    });
    photoFileInput.addEventListener("change", () => {
      handlePhotoUploadFiles(photoFileInput.files);
      photoFileInput.value = "";
    });

    const photoDropzone = el("div", { className: "dropzone" },
      el("p", {}, "Перетащите фотографии сюда или выберите из галереи телефона / компьютера"),
      el("div", { className: "dropzone-actions" },
        el("label", { className: "pill pill-dark pill-sm" },
          svgIcon("i-upload"),
          el("span", {}, "Загрузить фото"),
          photoFileInput
        ),
        el("button", {
          type: "button",
          className: "pill pill-outline pill-sm",
          onClick: () => openMediaPicker({
            kind: "image",
            title: "Выбрать фото для процедуры",
            onSelect: url => {
              srv.photos.push({ src: url, alt: srv.title || "" });
              markDirty(true);
              rebuildPhotos();
            }
          })
        }, svgIcon("i-images"), el("span", {}, "Выбрать из медиатеки"))
      )
    );
    photoDropzone.addEventListener("dragover", e => {
      e.preventDefault();
      photoDropzone.classList.add("is-dragover");
    });
    photoDropzone.addEventListener("dragleave", () => {
      photoDropzone.classList.remove("is-dragover");
    });
    photoDropzone.addEventListener("drop", e => {
      e.preventDefault();
      photoDropzone.classList.remove("is-dragover");
      if (e.dataTransfer?.files?.length) {
        handlePhotoUploadFiles(e.dataTransfer.files);
      }
    });

    const photosBlock = el("section", { className: "editor-block" },
      el("div", { className: "editor-block-head" },
        el("h3", {}, "Фотографии услуги"),
        el("span", { style: { fontSize: "0.82rem", color: "var(--muted)" } }, "Первое фото — обложка карточки")
      ),
      photoDropzone,
      photosContainer
    );

    // Блок 3: Видео процедуры
    const videosContainer = el("div", { className: "video-list" });
    const rebuildVideos = () => {
      if (!srv.videos.length) {
        videosContainer.replaceChildren(
          el("p", { style: { color: "var(--muted)", fontSize: "0.9rem" } },
            "Видео не добавлены. При загрузке видео превью-постер создастся автоматически."
          )
        );
        return;
      }

      videosContainer.replaceChildren(...srv.videos.map((vid, idx) => {
        const posterBox = el("div", { className: "video-poster-box" });
        if (vid.poster) {
          const posterImg = el("img", { alt: vid.title || "Постер видео" });
          applyMediaImage(posterImg, vid.poster);
          posterBox.appendChild(posterImg);
        } else {
          posterBox.appendChild(svgIcon("i-video"));
        }

        const playBtn = el("button", {
          type: "button",
          className: "video-play-overlay",
          "aria-label": "Воспроизвести видео",
          onClick: () => openPreviewModal({
            title: vid.title || srv.title || "Видео процедуры",
            type: "video",
            src: vid.src,
            poster: vid.poster
          })
        }, el("span", { className: "video-play-circle" }, svgIcon("i-play")));
        posterBox.appendChild(playBtn);

        const posterInput = el("input", {
          type: "file",
          className: "sr-file-input",
          accept: PHOTO_FILE_ACCEPT
        });
        posterInput.addEventListener("change", async () => {
          const file = posterInput.files?.[0];
          if (!file) return;
          try {
            showToast("Загружаем постер…");
            const res = await uploadImageFile(file);
            vid.poster = res.url;
            markDirty(true);
            rebuildVideos();
            showToast("Постер обновлён", "success");
          } catch (err) {
            showToast(err?.message || "Не удалось загрузить постер", "error");
          } finally {
            posterInput.value = "";
          }
        });

        return el("div", { className: "video-card" },
          posterBox,
          el("div", { className: "video-card-info" },
            el("div", { className: "field" },
              el("label", {}, "Название видео"),
              el("input", {
                type: "text",
                value: vid.title || "",
                placeholder: "Например: Как проходит процедура",
                onInput: e => { vid.title = e.target.value; markDirty(true); }
              })
            ),
            el("div", { className: "video-card-actions" },
              el("button", {
                type: "button",
                className: "pill pill-soft pill-sm",
                onClick: () => openPreviewModal({
                  title: vid.title || srv.title || "Видео",
                  type: "video",
                  src: vid.src,
                  poster: vid.poster
                })
              }, svgIcon("i-play"), el("span", {}, "Смотреть")),
              el("label", { className: "pill pill-outline pill-sm" },
                svgIcon("i-upload"),
                el("span", {}, "Свой постер"),
                posterInput
              ),
              el("button", {
                type: "button",
                className: "pill pill-danger pill-sm",
                onClick: () => {
                  srv.videos.splice(idx, 1);
                  markDirty(true);
                  rebuildVideos();
                }
              }, svgIcon("i-trash"), el("span", {}, "Удалить"))
            )
          )
        );
      }));
    };
    rebuildVideos();

    const videoFileInput = el("input", {
      type: "file",
      className: "sr-file-input",
      accept: VIDEO_FILE_ACCEPT
    });
    videoFileInput.addEventListener("change", async () => {
      const files = Array.from(videoFileInput.files || []);
      videoFileInput.value = "";
      if (!files.length) return;
      for (const file of files) {
        try {
          showToast("Снимаем кадр-превью и загружаем видео…");
          const res = await uploadVideoFile(file);
          srv.videos.push({
            src: res.url,
            poster: res.posterUrl || "",
            title: cleanTitleFromFilename(file.name)
          });
          markDirty(true);
          rebuildVideos();
          showToast(
            res.hadPosterBlob
              ? "Видео и автоматический постер загружены"
              : "Видео загружено (постер можно добавить кнопкой «Свой постер»)",
            "success"
          );
        } catch (err) {
          showToast(err?.message || "Ошибка загрузки видео", "error", 5000);
        }
      }
    });

    const videosBlock = el("section", { className: "editor-block" },
      el("div", { className: "editor-block-head" },
        el("h3", {}, "Видео процедуры"),
        el("div", { style: { display: "flex", flexWrap: "wrap", gap: "0.45rem" } },
          el("label", { className: "pill pill-dark pill-sm" },
            svgIcon("i-upload"),
            el("span", {}, "Загрузить видео"),
            videoFileInput
          ),
          el("button", {
            type: "button",
            className: "pill pill-outline pill-sm",
            onClick: () => openMediaPicker({
              kind: "video",
              title: "Выбрать видео из медиатеки",
              onSelect: (url, item) => {
                srv.videos.push({
                  src: url,
                  poster: item?.posterUrl || "",
                  title: cleanTitleFromFilename(item?.name || url)
                });
                markDirty(true);
                rebuildVideos();
              }
            })
          }, svgIcon("i-video"), el("span", {}, "Из медиатеки"))
        )
      ),
      videosContainer
    );

    // Блок 4: Тарифы и зоны
    const ratesListEl = el("div", { className: "dynamic-rows" });
    const getRateType = val => {
      if (val === null || val === undefined) return "request";
      if (Array.isArray(val)) return "range";
      return "fixed";
    };

    const rebuildRates = () => {
      if (!srv.rates.length) {
        ratesListEl.replaceChildren(
          el("p", { style: { color: "var(--muted)", fontSize: "0.9rem" } }, "Тарифы пока не добавлены.")
        );
        return;
      }
      ratesListEl.replaceChildren(...srv.rates.map((rate, idx) => {
        const type = getRateType(rate[1]);

        const typeSelect = el("select", {
          "aria-label": "Тип цены",
          onChange: e => {
            const nextType = e.target.value;
            if (nextType === "fixed") {
              rate[1] = Array.isArray(rate[1]) ? (rate[1][0] || 0) : (typeof rate[1] === "number" ? rate[1] : 1000);
            } else if (nextType === "range") {
              const base = typeof rate[1] === "number" ? rate[1] : 1000;
              rate[1] = [base, base + 500];
            } else {
              rate[1] = null;
            }
            markDirty(true);
            rebuildRates();
          }
        },
          el("option", { value: "fixed", selected: type === "fixed" }, "Фиксированная"),
          el("option", { value: "range", selected: type === "range" }, "Диапазон от–до"),
          el("option", { value: "request", selected: type === "request" }, "По запросу")
        );

        let valueEditor;
        if (type === "fixed") {
          valueEditor = el("div", { className: "rate-values" },
            el("input", {
              type: "number",
              min: "0",
              step: "50",
              value: rate[1] === "" || rate[1] === undefined ? "" : rate[1],
              placeholder: "Цена, ₽",
              "aria-label": "Цена в рублях",
              onInput: e => {
                const raw = e.target.value.trim();
                if (raw === "") {
                  rate[1] = "";
                } else {
                  const num = Number(raw);
                  rate[1] = Number.isFinite(num) && num >= 0 ? num : "";
                }
                markDirty(true);
              }
            })
          );
        } else if (type === "range") {
          const [low, high] = Array.isArray(rate[1]) ? rate[1] : ["", ""];
          valueEditor = el("div", { className: "rate-values" },
            el("input", {
              type: "number",
              min: "0",
              step: "50",
              value: low === "" || low === undefined ? "" : low,
              placeholder: "От",
              "aria-label": "Цена от",
              onInput: e => {
                const raw = e.target.value.trim();
                if (raw === "") {
                  rate[1][0] = "";
                } else {
                  const num = Number(raw);
                  rate[1][0] = Number.isFinite(num) && num >= 0 ? num : "";
                }
                markDirty(true);
              }
            }),
            el("span", { className: "dash" }, "–"),
            el("input", {
              type: "number",
              min: "0",
              step: "50",
              value: high === "" || high === undefined ? "" : high,
              placeholder: "До",
              "aria-label": "Цена до",
              onInput: e => {
                const raw = e.target.value.trim();
                if (raw === "") {
                  rate[1][1] = "";
                } else {
                  const num = Number(raw);
                  rate[1][1] = Number.isFinite(num) && num >= 0 ? num : "";
                }
                markDirty(true);
              }
            })
          );
        } else {
          valueEditor = el("div", { className: "rate-request-pill" }, "Уточняется в студии");
        }

        return el("div", { className: "rate-row" },
          el("input", {
            type: "text",
            value: rate[0],
            placeholder: "Название тарифа или зоны",
            "aria-label": "Название варианта",
            onInput: e => { rate[0] = e.target.value; markDirty(true); }
          }),
          typeSelect,
          valueEditor,
          el("div", { className: "row-tools" },
            el("button", {
              type: "button",
              className: "icon-btn icon-btn-outline",
              disabled: idx === 0,
              title: "Поднять строку",
              onClick: () => { if (moveArrayItem(srv.rates, idx, -1)) { markDirty(true); rebuildRates(); } }
            }, svgIcon("i-up")),
            el("button", {
              type: "button",
              className: "icon-btn icon-btn-outline",
              disabled: idx === srv.rates.length - 1,
              title: "Опустить строку",
              onClick: () => { if (moveArrayItem(srv.rates, idx, 1)) { markDirty(true); rebuildRates(); } }
            }, svgIcon("i-down")),
            el("button", {
              type: "button",
              className: "icon-btn icon-btn-danger",
              title: "Удалить тариф",
              onClick: () => {
                srv.rates.splice(idx, 1);
                markDirty(true);
                rebuildRates();
              }
            }, svgIcon("i-trash"))
          )
        );
      }));
    };
    rebuildRates();

    const ratesBlock = el("section", { className: "editor-block" },
      el("div", { className: "editor-block-head" },
        el("h3", {}, "Тарифы, курсы и зоны"),
        el("button", {
          type: "button",
          className: "pill pill-outline pill-sm",
          onClick: () => {
            srv.rates.push(["Новый вариант", 1500]);
            markDirty(true);
            rebuildRates();
          }
        }, svgIcon("i-plus"), el("span", {}, "Добавить тариф"))
      ),
      el("div", { className: "field" },
        el("label", {}, "Заголовок списка тарифов (например: Стоимость или Зона процедуры)"),
        el("input", {
          type: "text",
          value: srv.rateTitle,
          placeholder: "Стоимость",
          onInput: e => { srv.rateTitle = e.target.value; markDirty(true); }
        })
      ),
      el("label", { className: "switch-row" },
        el("span", {}, "Разрешить выбор нескольких вариантов (например, разных зон)"),
        el("input", {
          type: "checkbox",
          className: "toggle-input",
          checked: Boolean(srv.allowMultipleRates),
          onChange: e => {
            srv.allowMultipleRates = e.target.checked;
            markDirty(true);
          }
        })
      ),
      ratesListEl
    );

    // Блок 5: Расписание, примечания, связанная услуга и прайс-лист
    const scheduleListEl = el("div", { className: "dynamic-rows" });
    const rebuildSchedule = () => {
      if (!srv.schedule.length) {
        scheduleListEl.replaceChildren(
          el("p", { style: { color: "var(--muted)", fontSize: "0.88rem" } }, "Рекомендации по курсу не добавлены.")
        );
        return;
      }
      scheduleListEl.replaceChildren(...srv.schedule.map((pair, idx) => el("div", { className: "pair-row" },
        el("input", {
          type: "text",
          value: pair[0],
          placeholder: "Заголовок (напр. Курс)",
          onInput: e => { pair[0] = e.target.value; markDirty(true); }
        }),
        el("input", {
          type: "text",
          value: pair[1],
          placeholder: "Рекомендация (напр. 4–10 сеансов с интервалом 7 дней)",
          onInput: e => { pair[1] = e.target.value; markDirty(true); }
        }),
        el("div", { className: "row-tools" },
          el("button", {
            type: "button",
            className: "icon-btn icon-btn-danger",
            title: "Удалить строку",
            onClick: () => {
              srv.schedule.splice(idx, 1);
              markDirty(true);
              rebuildSchedule();
            }
          }, svgIcon("i-trash"))
        )
      )));
    };
    rebuildSchedule();

    const notesListEl = el("div", { className: "dynamic-rows" });
    const rebuildNotes = () => {
      if (!srv.notes.length) {
        notesListEl.replaceChildren(
          el("p", { style: { color: "var(--muted)", fontSize: "0.88rem" } }, "Дополнительных примечаний нет.")
        );
        return;
      }
      notesListEl.replaceChildren(...srv.notes.map((note, idx) => el("div", { className: "note-row" },
        el("input", {
          type: "text",
          value: note,
          placeholder: "Текст примечания (например: про костюм или маску)",
          onInput: e => { srv.notes[idx] = e.target.value; markDirty(true); }
        }),
        el("button", {
          type: "button",
          className: "icon-btn icon-btn-danger",
          title: "Удалить примечание",
          onClick: () => {
            srv.notes.splice(idx, 1);
            markDirty(true);
            rebuildNotes();
          }
        }, svgIcon("i-trash"))
      )));
    };
    rebuildNotes();

    const relatedSelect = el("select", {
      onChange: e => {
        srv.related = e.target.value;
        markDirty(true);
      }
    },
      el("option", { value: "", selected: !srv.related }, "Не выбрана"),
      ...state.data.services
        .filter(other => other.id !== srv.id)
        .map(other => el("option", {
          value: other.id,
          selected: srv.related === other.id
        }, other.title || other.id))
    );

    // Прайс-лист
    const sheetThumb = el("div", { className: "price-sheet-thumb" });
    const sheetSelect = el("select");
    const refreshPriceSheetUI = () => {
      const currentVal = srv.priceSheet || "";
      const previewSrc = resolvePriceSheetPreviewPath(currentVal);
      if (previewSrc) {
        const img = el("img", { alt: "Прайс-лист" });
        applyMediaImage(img, previewSrc);
        sheetThumb.replaceChildren(img);
      } else {
        sheetThumb.replaceChildren(svgIcon("i-file"));
      }

      const knownByVal = KNOWN_PRICE_SHEETS.find(p => p.path === currentVal || p.key === currentVal);
      const options = [
        el("option", { value: "", selected: !currentVal }, "Без прайс-листа"),
        ...KNOWN_PRICE_SHEETS.map(p => {
          const optVal = currentVal === p.key ? p.key : p.path;
          return el("option", {
            value: optVal,
            selected: currentVal === p.key || currentVal === p.path
          }, p.label);
        })
      ];
      if (currentVal && !knownByVal) {
        options.push(el("option", { value: currentVal, selected: true }, "Загруженный: " + baseName(currentVal)));
      }
      sheetSelect.replaceChildren(...options);
    };
    sheetSelect.addEventListener("change", () => {
      srv.priceSheet = sheetSelect.value;
      markDirty(true);
      refreshPriceSheetUI();
    });
    refreshPriceSheetUI();

    const sheetFileInput = el("input", {
      type: "file",
      className: "sr-file-input",
      accept: PHOTO_FILE_ACCEPT
    });
    sheetFileInput.addEventListener("change", async () => {
      const file = sheetFileInput.files?.[0];
      sheetFileInput.value = "";
      if (!file) return;
      try {
        showToast("Загружаем прайс-лист…");
        const res = await uploadImageFile(file);
        srv.priceSheet = res.url;
        markDirty(true);
        refreshPriceSheetUI();
        showToast("Прайс-лист загружен", "success");
      } catch (err) {
        showToast(err?.message || "Не удалось загрузить прайс-лист", "error");
      }
    });

    const extraBlock = el("section", { className: "editor-block" },
      el("div", { className: "editor-block-head" },
        el("h3", {}, "Рекомендации, примечания и прайс")
      ),
      el("div", { className: "field" },
        el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" } },
          el("span", { className: "field-label" }, "Расписание и рекомендации по курсу"),
          el("button", {
            type: "button",
            className: "pill pill-outline pill-sm",
            onClick: () => {
              srv.schedule.push(["Курс", ""]);
              markDirty(true);
              rebuildSchedule();
            }
          }, svgIcon("i-plus"), el("span", {}, "Добавить строку"))
        ),
        scheduleListEl
      ),
      el("div", { className: "field" },
        el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" } },
          el("span", { className: "field-label" }, "Примечания под тарифами"),
          el("button", {
            type: "button",
            className: "pill pill-outline pill-sm",
            onClick: () => {
              srv.notes.push("");
              markDirty(true);
              rebuildNotes();
            }
          }, svgIcon("i-plus"), el("span", {}, "Добавить примечание"))
        ),
        notesListEl
      ),
      el("div", { className: "form-grid" },
        el("div", { className: "field" },
          el("label", {}, "Связанная дополнительная услуга"),
          relatedSelect
        ),
        el("div", { className: "field" },
          el("label", {}, "Текст ссылки на связанную услугу"),
          el("input", {
            type: "text",
            value: srv.relatedLabel || "",
            placeholder: "Например: Цены на сыворотку",
            onInput: e => { srv.relatedLabel = e.target.value; markDirty(true); }
          })
        )
      ),
      el("div", { className: "field" },
        el("span", { className: "field-label" }, "Оригинал прайс-листа (картинка по кнопке «Оригинал прайса студии»)"),
        el("div", { className: "price-sheet-box" },
          sheetThumb,
          el("div", { className: "price-sheet-controls" },
            sheetSelect,
            el("div", { style: { display: "flex", flexWrap: "wrap", gap: "0.45rem" } },
              el("label", { className: "pill pill-outline pill-sm" },
                svgIcon("i-upload"),
                el("span", {}, "Загрузить новый прайс"),
                sheetFileInput
              ),
              el("button", {
                type: "button",
                className: "pill pill-soft pill-sm",
                onClick: () => {
                  const previewSrc = resolvePriceSheetPreviewPath(srv.priceSheet);
                  if (!previewSrc) {
                    showToast("Прайс-лист не выбран");
                    return;
                  }
                  openPreviewModal({ title: "Прайс-лист: " + srv.title, type: "image", src: previewSrc });
                }
              }, svgIcon("i-eye"), el("span", {}, "Открыть крупно"))
            )
          )
        )
      )
    );

    const footerActions = el("div", {
      style: { display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: "0.75rem", paddingBottom: "1rem" }
    },
      el("button", {
        type: "button",
        className: "pill pill-danger",
        onClick: () => deleteService(srv.id)
      }, svgIcon("i-trash"), el("span", {}, "Удалить процедуру")),
      el("div", { style: { display: "flex", flexWrap: "wrap", gap: "0.55rem", alignItems: "center" } },
        el("button", {
          type: "button",
          className: "pill pill-gold drawer-footer-save-btn",
          disabled: state.isSaving,
          onClick: () => saveChanges()
        }, svgIcon("i-check"), el("span", {}, state.isSaving ? "Сохраняем…" : "Сохранить на сайте")),
        el("button", {
          type: "button",
          className: "pill pill-dark",
          onClick: () => closeServiceDrawer()
        }, el("span", {}, "Готово"))
      )
    );

    dom.drawerBody.replaceChildren(mainBlock, photosBlock, videosBlock, ratesBlock, extraBlock, footerActions);
  }

  // =========================================================
  // РАЗДЕЛ 2: ПЕРВЫЙ ЭКРАН И ПРОМО
  // =========================================================
  function renderHeroView() {
    const hero = state.data.hero;
    const offer = state.data.introOffer;
    const courses = state.data.coursesSection;

    const header = el("div", { className: "section-header" },
      el("div", { className: "section-header-copy" },
        el("p", { className: "eyebrow" }, el("span"), "Главный экран и акции"),
        el("h1", { className: "page-title" }, "Первый экран ", el("em", {}, "и Промо")),
        el("p", {}, "Настройте главный баннер с фотографиями, полоску «Сеанс-знакомство» и описание секции комплексов Vortex.")
      )
    );

    // 1. Тексты Hero
    const heroTextPanel = el("section", { className: "panel" },
      el("div", { className: "panel-header" },
        el("div", {},
          el("h2", { className: "card-heading" }, "Заголовки первого экрана"),
          el("p", {}, "Текст слева на самом верхнем баннере сайта")
        )
      ),
      el("div", { className: "form-grid" },
        el("div", { className: "field col-span-full" },
          el("label", {}, "Надзаголовок (строка с линией)"),
          el("input", {
            type: "text",
            value: hero.eyebrow,
            onInput: e => { hero.eyebrow = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Первая строка заголовка"),
          el("input", {
            type: "text",
            value: hero.titleLine1,
            onInput: e => { hero.titleLine1 = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Вторая строка (золотым курсивом)"),
          el("input", {
            type: "text",
            value: hero.titleEm,
            onInput: e => { hero.titleEm = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field col-span-full" },
          el("label", {}, "Вступительный текст под заголовком"),
          el("textarea", {
            rows: "3",
            value: hero.intro,
            onInput: e => { hero.intro = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Текст золотой кнопки"),
          el("input", {
            type: "text",
            value: hero.primaryCtaText,
            onInput: e => { hero.primaryCtaText = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Текст второй ссылки-кнопки"),
          el("input", {
            type: "text",
            value: hero.secondaryCtaText,
            onInput: e => { hero.secondaryCtaText = e.target.value; markDirty(true); }
          })
        )
      )
    );

    // 2. Слайды Hero
    const slidesContainer = el("div", { className: "dynamic-rows" });
    const rebuildSlides = () => {
      if (!hero.slides.length) {
        slidesContainer.replaceChildren(
          el("p", { style: { color: "var(--muted)" } }, "Слайдов пока нет. Добавьте хотя бы один слайд.")
        );
        return;
      }
      slidesContainer.replaceChildren(...hero.slides.map((slide, idx) => {
        const previewImg = el("img", {
          alt: slide.alt || slide.caption || "",
          style: { objectPosition: slide.objectPosition || "50% 50%" }
        });
        applyMediaImage(previewImg, slide.image);
        const captionPreview = el("span", { className: "slide-preview-caption" }, slide.caption || "Слайд " + (idx + 1));

        const customPosInput = el("input", {
          type: "text",
          value: slide.objectPosition || "50% 50%",
          placeholder: "Например: 58% 18%",
          onInput: e => {
            slide.objectPosition = e.target.value;
            previewImg.style.objectPosition = e.target.value || "50% 50%";
            markDirty(true);
          }
        });

        const isPreset = OBJECT_POSITION_PRESETS.some(p => p.value === (slide.objectPosition || "50% 50%"));
        const customWrap = el("div", { className: "field", hidden: isPreset },
          el("label", {}, "Свой фокус (X% Y%)"),
          customPosInput
        );

        const posSelect = el("select", {
          onChange: e => {
            if (e.target.value === "custom") {
              customWrap.hidden = false;
              customPosInput.focus();
            } else {
              customWrap.hidden = true;
              slide.objectPosition = e.target.value;
              customPosInput.value = e.target.value;
              previewImg.style.objectPosition = e.target.value;
              markDirty(true);
            }
          }
        },
          ...OBJECT_POSITION_PRESETS.map(p => el("option", {
            value: p.value,
            selected: (slide.objectPosition || "50% 50%") === p.value
          }, p.label)),
          el("option", { value: "custom", selected: !isPreset }, "Настроить вручную…")
        );

        const deskFileInput = el("input", { type: "file", className: "sr-file-input", accept: PHOTO_FILE_ACCEPT });
        deskFileInput.addEventListener("change", async () => {
          const file = deskFileInput.files?.[0];
          deskFileInput.value = "";
          if (!file) return;
          try {
            showToast("Загружаем фото слайда…");
            const res = await uploadImageFile(file);
            slide.image = res.url;
            applyMediaImage(previewImg, res.url);
            markDirty(true);
            showToast("Фото слайда обновлено", "success");
          } catch (err) {
            showToast(err?.message || "Ошибка загрузки", "error");
          }
        });

        const mobFileInput = el("input", { type: "file", className: "sr-file-input", accept: PHOTO_FILE_ACCEPT });
        mobFileInput.addEventListener("change", async () => {
          const file = mobFileInput.files?.[0];
          mobFileInput.value = "";
          if (!file) return;
          try {
            showToast("Загружаем мобильное фото…");
            const res = await uploadImageFile(file);
            slide.mobileImage = res.url;
            markDirty(true);
            rebuildSlides();
            showToast("Мобильное фото загружено", "success");
          } catch (err) {
            showToast(err?.message || "Ошибка загрузки", "error");
          }
        });

        return el("div", { className: "slide-card" },
          el("div", { className: "slide-preview-wrap" },
            el("div", { className: "slide-preview-box" }, previewImg, captionPreview),
            el("div", { style: { display: "flex", flexWrap: "wrap", gap: "0.35rem" } },
              el("label", { className: "pill pill-dark pill-sm" },
                svgIcon("i-upload"), el("span", {}, "Загрузить фото"), deskFileInput
              ),
              el("button", {
                type: "button",
                className: "pill pill-outline pill-sm",
                onClick: () => openMediaPicker({
                  kind: "image",
                  title: "Выбрать фото для слайда",
                  onSelect: url => {
                    slide.image = url;
                    applyMediaImage(previewImg, url);
                    markDirty(true);
                  }
                })
              }, svgIcon("i-images"), el("span", {}, "Медиатека"))
            ),
            el("div", { style: { display: "flex", gap: "0.3rem", alignItems: "center", justifyContent: "space-between", marginTop: "0.2rem" } },
              el("div", { className: "order-btns" },
                el("button", {
                  type: "button",
                  className: "icon-btn icon-btn-outline",
                  disabled: idx === 0,
                  title: "Выше",
                  onClick: () => { if (moveArrayItem(hero.slides, idx, -1)) { markDirty(true); rebuildSlides(); } }
                }, svgIcon("i-up")),
                el("button", {
                  type: "button",
                  className: "icon-btn icon-btn-outline",
                  disabled: idx === hero.slides.length - 1,
                  title: "Ниже",
                  onClick: () => { if (moveArrayItem(hero.slides, idx, 1)) { markDirty(true); rebuildSlides(); } }
                }, svgIcon("i-down"))
              ),
              el("button", {
                type: "button",
                className: "icon-btn icon-btn-danger",
                title: "Удалить слайд",
                onClick: () => {
                  hero.slides.splice(idx, 1);
                  markDirty(true);
                  rebuildSlides();
                }
              }, svgIcon("i-trash"))
            )
          ),
          el("div", { className: "slide-fields" },
            el("div", { className: "form-grid" },
              el("div", { className: "field" },
                el("label", {}, "Подпись слайда (в правом нижнем углу)"),
                el("input", {
                  type: "text",
                  value: slide.caption,
                  placeholder: "Например: Эстетика кожи",
                  onInput: e => {
                    slide.caption = e.target.value;
                    captionPreview.textContent = e.target.value || "Слайд " + (idx + 1);
                    markDirty(true);
                  }
                })
              ),
              el("div", { className: "field" },
                el("label", {}, "Фокус кадра (кадрирование)"),
                posSelect
              ),
              customWrap,
              el("div", { className: "field col-span-full" },
                el("label", {}, "Описание фото для поиска (alt)"),
                el("input", {
                  type: "text",
                  value: slide.alt,
                  onInput: e => { slide.alt = e.target.value; markDirty(true); }
                })
              )
            ),
            el("div", { className: "field" },
              el("span", { className: "field-label" }, "Отдельное фото для телефонов (необязательно)"),
              el("div", { style: { display: "flex", flexWrap: "wrap", gap: "0.45rem", alignItems: "center" } },
                el("span", { className: "field-hint", style: { flex: "1 1 12rem" } },
                  slide.mobileImage ? "Задано: " + slide.mobileImage : "Не задано — используется основное фото"
                ),
                el("label", { className: "pill pill-outline pill-sm" },
                  svgIcon("i-upload"), el("span", {}, slide.mobileImage ? "Заменить" : "Загрузить"), mobFileInput
                ),
                slide.mobileImage ? el("button", {
                  type: "button",
                  className: "pill pill-danger pill-sm",
                  onClick: () => { slide.mobileImage = ""; markDirty(true); rebuildSlides(); }
                }, "Убрать") : null
              )
            )
          )
        );
      }));
    };
    rebuildSlides();

    const slidesPanel = el("section", { className: "panel" },
      el("div", { className: "panel-header" },
        el("div", {},
          el("h2", { className: "card-heading" }, "Слайды главного экрана"),
          el("p", {}, "Переключаются кнопками в правом нижнем углу первого экрана")
        ),
        el("button", {
          type: "button",
          className: "pill pill-outline pill-sm",
          onClick: () => {
            hero.slides.push({
              id: "slide-" + Date.now().toString(36),
              caption: "Новый слайд",
              image: "",
              mobileImage: "",
              objectPosition: "50% 50%",
              alt: ""
            });
            markDirty(true);
            rebuildSlides();
          }
        }, svgIcon("i-plus"), el("span", {}, "Добавить слайд"))
      ),
      slidesContainer
    );

    // 3. Плашка «Сеанс-знакомство»
    const offerPanel = el("section", { className: "panel panel-warm" },
      el("div", { className: "panel-header" },
        el("div", {},
          el("h2", { className: "card-heading" }, "Акция «Сеанс-знакомство»"),
          el("p", {}, "Полоса под главным баннером, привлекающая внимание новых клиентов")
        ),
        el("label", { className: "switch-row", style: { background: "#fff", padding: "0.35rem 0.75rem" } },
          el("span", { style: { fontSize: "0.86rem", fontWeight: "550" } }, "Показывать на сайте"),
          el("input", {
            type: "checkbox",
            className: "toggle-input",
            checked: offer.enabled !== false,
            onChange: e => { offer.enabled = e.target.checked; markDirty(true); }
          })
        )
      ),
      el("div", { className: "form-grid" },
        el("div", { className: "field" },
          el("label", {}, "Заголовок акции"),
          el("input", {
            type: "text",
            value: offer.title,
            onInput: e => { offer.title = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Цена на полосе"),
          el("input", {
            type: "text",
            value: offer.price,
            onInput: e => { offer.price = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field col-span-full" },
          el("label", {}, "Описание предложения"),
          el("input", {
            type: "text",
            value: offer.description,
            onInput: e => { offer.description = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Процедура, которая откроется по клику"),
          el("select", {
            onChange: e => { offer.serviceId = e.target.value; markDirty(true); }
          },
            el("option", { value: "", selected: !offer.serviceId }, "Не выбрана"),
            ...state.data.services.map(s => el("option", {
              value: s.id,
              selected: offer.serviceId === s.id
            }, s.title || s.id))
          )
        ),
        el("div", { className: "field" },
          el("label", {}, "Текст ссылки-кнопки"),
          el("input", {
            type: "text",
            value: offer.buttonText,
            onInput: e => { offer.buttonText = e.target.value; markDirty(true); }
          })
        )
      )
    );

    // 4. Секция «Комплексы Vortex»
    const coursesPanel = el("section", { className: "panel" },
      el("div", { className: "panel-header" },
        el("div", {},
          el("h2", { className: "card-heading" }, "Блок «Комплексы Vortex»"),
          el("p", {}, "Тёмно-оливковая секция с аппаратом. Сами комплексы редактируются в разделе «Процедуры и Vortex».")
        )
      ),
      el("div", { className: "form-grid" },
        el("div", { className: "field" },
          el("label", {}, "Надзаголовок"),
          el("input", {
            type: "text",
            value: courses.eyebrow,
            onInput: e => { courses.eyebrow = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Заголовок (первая строка)"),
          el("input", {
            type: "text",
            value: courses.titlePrefix,
            onInput: e => { courses.titlePrefix = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Акцент курсивом (вторая строка)"),
          el("input", {
            type: "text",
            value: courses.titleEm,
            onInput: e => { courses.titleEm = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Описание фото аппарата (alt)"),
          el("input", {
            type: "text",
            value: courses.machineAlt,
            onInput: e => { courses.machineAlt = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field col-span-full" },
          el("label", {}, "Текст описания секции"),
          el("textarea", {
            rows: "3",
            value: courses.description,
            onInput: e => { courses.description = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "col-span-full" },
          createImagePickerControl({
            label: "Фотография аппарата Vortex",
            value: courses.machineImage,
            onChange: url => { courses.machineImage = url; }
          })
        )
      )
    );

    dom.viewHero.replaceChildren(header, heroTextPanel, slidesPanel, offerPanel, coursesPanel);
  }

  // =========================================================
  // РАЗДЕЛ 3: СКИДКИ И АКЦИИ
  // =========================================================
  function renderDiscountsView() {
    const disc = state.data.discountsSection;

    const header = el("div", { className: "section-header" },
      el("div", { className: "section-header-copy" },
        el("p", { className: "eyebrow" }, el("span"), "Выгодные условия"),
        el("h1", { className: "page-title" }, "Скидки ", el("em", {}, "студии")),
        el("p", {}, "Управляйте карточками скидок и условиями в секции «Скидки студии».")
      ),
      el("div", { className: "section-actions" },
        el("button", {
          type: "button",
          className: "pill pill-dark",
          onClick: () => {
            disc.cards.push({
              id: "discount-" + Date.now().toString(36),
              title: "Новая скидка",
              description: "Условия действия скидки.",
              accent: false,
              items: [{ label: "Условие", value: "10%" }]
            });
            markDirty(true);
            renderDiscountsView();
          }
        }, svgIcon("i-plus"), el("span", {}, "Добавить карточку скидки"))
      )
    );

    const headingPanel = el("section", { className: "panel" },
      el("div", { className: "form-grid" },
        el("div", { className: "field" },
          el("label", {}, "Заголовок секции"),
          el("input", {
            type: "text",
            value: disc.titlePrefix,
            onInput: e => { disc.titlePrefix = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Курсивная часть заголовка"),
          el("input", {
            type: "text",
            value: disc.titleEm,
            onInput: e => { disc.titleEm = e.target.value; markDirty(true); }
          })
        )
      )
    );

    const cardsWrap = el("div", { className: "dynamic-rows" });
    if (!disc.cards.length) {
      cardsWrap.appendChild(
        el("div", { className: "empty-state" },
          el("h3", {}, "Карточек скидок пока нет"),
          el("p", {}, "Добавьте первую карточку, чтобы показать скидки посетителям сайта.")
        )
      );
    } else {
      disc.cards.forEach((card, cIdx) => {
        const cardEl = el("article", {
          className: "discount-editor-card" + (card.accent ? " is-accent" : "")
        });

        const itemsWrap = el("div", { className: "dynamic-rows" });
        const rebuildItems = () => {
          if (!card.items.length) {
            itemsWrap.replaceChildren(el("p", { style: { color: "var(--muted)", fontSize: "0.88rem" } }, "Строки скидок не добавлены."));
            return;
          }
          itemsWrap.replaceChildren(...card.items.map((item, iIdx) => el("div", { className: "pair-row" },
            el("input", {
              type: "text",
              value: item.label,
              placeholder: "Условие (напр. 10 сеансов)",
              onInput: e => { item.label = e.target.value; markDirty(true); }
            }),
            el("input", {
              type: "text",
              value: item.value,
              placeholder: "Размер скидки (напр. 10%)",
              onInput: e => { item.value = e.target.value; markDirty(true); }
            }),
            el("div", { className: "row-tools" },
              el("button", {
                type: "button",
                className: "icon-btn icon-btn-danger",
                title: "Удалить строку",
                onClick: () => {
                  card.items.splice(iIdx, 1);
                  markDirty(true);
                  rebuildItems();
                }
              }, svgIcon("i-trash"))
            )
          )));
        };
        rebuildItems();

        const cardTitleHeading = el("h2", { className: "card-heading" }, card.title || "Карточка " + (cIdx + 1));

        cardEl.append(
          el("div", { className: "panel-header" },
            cardTitleHeading,
            el("div", { style: { display: "flex", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" } },
              el("button", {
                type: "button",
                className: "icon-btn icon-btn-outline",
                disabled: cIdx === 0,
                title: "Поднять выше",
                onClick: () => { if (moveArrayItem(disc.cards, cIdx, -1)) { markDirty(true); renderDiscountsView(); } }
              }, svgIcon("i-up")),
              el("button", {
                type: "button",
                className: "icon-btn icon-btn-outline",
                disabled: cIdx === disc.cards.length - 1,
                title: "Опустить ниже",
                onClick: () => { if (moveArrayItem(disc.cards, cIdx, 1)) { markDirty(true); renderDiscountsView(); } }
              }, svgIcon("i-down")),
              el("button", {
                type: "button",
                className: "icon-btn icon-btn-danger",
                title: "Удалить карточку",
                onClick: async () => {
                  const ok = await showConfirm({
                    title: "Удалить карточку скидки?",
                    message: "Карточка «" + (card.title || "без названия") + "» будет удалена.",
                    okLabel: "Удалить",
                    danger: true
                  });
                  if (!ok) return;
                  disc.cards.splice(cIdx, 1);
                  markDirty(true);
                  renderDiscountsView();
                }
              }, svgIcon("i-trash"))
            )
          ),
          el("div", { className: "form-grid" },
            el("div", { className: "field" },
              el("label", {}, "Заголовок карточки"),
              el("input", {
                type: "text",
                value: card.title,
                onInput: e => {
                  card.title = e.target.value;
                  cardTitleHeading.textContent = card.title || "Карточка " + (cIdx + 1);
                  markDirty(true);
                }
              })
            ),
            el("div", { className: "field" },
              el("span", { className: "field-label" }, "Оформление карточки"),
              el("label", { className: "switch-row", style: { background: "#fff" } },
                el("span", { style: { fontSize: "0.9rem" } }, "Выделить оливковым фоном"),
                el("input", {
                  type: "checkbox",
                  className: "toggle-input",
                  checked: Boolean(card.accent),
                  onChange: e => {
                    card.accent = e.target.checked;
                    cardEl.classList.toggle("is-accent", card.accent);
                    markDirty(true);
                  }
                })
              )
            ),
            el("div", { className: "field col-span-full" },
              el("label", {}, "Пояснение"),
              el("textarea", {
                rows: "2",
                value: card.description,
                onInput: e => { card.description = e.target.value; markDirty(true); }
              })
            )
          ),
          el("div", { className: "field" },
            el("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" } },
              el("span", { className: "field-label" }, "Значения и условия"),
              el("button", {
                type: "button",
                className: "pill pill-outline pill-sm",
                onClick: () => {
                  card.items.push({ label: "", value: "" });
                  markDirty(true);
                  rebuildItems();
                }
              }, svgIcon("i-plus"), el("span", {}, "Добавить строку"))
            ),
            itemsWrap
          )
        );
        cardsWrap.appendChild(cardEl);
      });
    }

    dom.viewDiscounts.replaceChildren(header, headingPanel, cardsWrap);
  }

  // =========================================================
  // РАЗДЕЛ 4: О СТУДИИ, КОНТАКТЫ И SEO
  // =========================================================
  function renderStudioView() {
    const st = state.data.studio;
    const hdr = state.data.header;
    const meta = state.data.meta;

    const header = el("div", { className: "section-header" },
      el("div", { className: "section-header-copy" },
        el("p", { className: "eyebrow" }, el("span"), "Адрес, мессенджеры, подвал"),
        el("h1", { className: "page-title" }, "О студии ", el("em", {}, "и Контакты")),
        el("p", {}, "Обновите рассказ о студии, адрес, телефон, ссылки на WhatsApp, MAX, ВКонтакте и QR-коды.")
      )
    );

    const aboutPanel = el("section", { className: "panel" },
      el("div", { className: "panel-header" },
        el("h2", { className: "card-heading" }, "Блок «О студии»")
      ),
      el("div", { className: "form-grid" },
        el("div", { className: "field" },
          el("label", {}, "Надзаголовок"),
          el("input", {
            type: "text",
            value: st.aboutEyebrow,
            onInput: e => { st.aboutEyebrow = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Заголовок (обычная часть)"),
          el("input", {
            type: "text",
            value: st.aboutTitlePrefix,
            onInput: e => { st.aboutTitlePrefix = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Курсивный акцент заголовка"),
          el("input", {
            type: "text",
            value: st.aboutTitleEm,
            onInput: e => { st.aboutTitleEm = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field col-span-full" },
          el("label", {}, "Текст о студии"),
          el("textarea", {
            rows: "4",
            value: st.aboutText,
            onInput: e => { st.aboutText = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "col-span-full" },
          createImagePickerControl({
            label: "Фирменный знак / логотип в блоке «О студии»",
            value: st.logoImage,
            onChange: url => { st.logoImage = url; }
          })
        )
      )
    );

    const phoneTelInput = el("input", {
      type: "tel",
      value: st.phoneTel,
      placeholder: "+79610543963",
      onInput: e => { st.phoneTel = e.target.value; markDirty(true); }
    });
    const whatsappInput = el("input", {
      type: "text",
      value: st.whatsappPhone,
      placeholder: "79610543963",
      onInput: e => { st.whatsappPhone = e.target.value; markDirty(true); }
    });
    const phoneDisplayInput = el("input", {
      type: "text",
      value: st.phoneDisplay,
      placeholder: "+7 961 054-39-63",
      onInput: e => { st.phoneDisplay = e.target.value; markDirty(true); }
    });

    const contactsPanel = el("section", { className: "panel panel-sage" },
      el("div", { className: "panel-header" },
        el("div", {},
          el("h2", { className: "card-heading" }, "Контакты и запись"),
          el("p", {}, "Карточка с адресом, телефоном и кнопкой выбора мессенджера")
        )
      ),
      el("div", { className: "form-grid" },
        el("div", { className: "field" },
          el("label", {}, "Надзаголовок карточки контактов"),
          el("input", {
            type: "text",
            value: st.contactsEyebrow,
            onInput: e => { st.contactsEyebrow = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Заголовок карточки"),
          el("input", {
            type: "text",
            value: st.contactsTitle,
            onInput: e => { st.contactsTitle = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field col-span-full" },
          el("label", {}, "Адрес и режим приёма"),
          el("input", {
            type: "text",
            value: st.address,
            onInput: e => { st.address = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Ссылка на карту 2ГИС"),
          el("input", {
            type: "url",
            value: st.mapUrl,
            onInput: e => { st.mapUrl = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Текст ссылки на карту"),
          el("input", {
            type: "text",
            value: st.mapLabel,
            onInput: e => { st.mapLabel = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Телефон на сайте (красивый вид)"),
          phoneDisplayInput,
          el("button", {
            type: "button",
            className: "chip-btn",
            style: { alignSelf: "flex-start" },
            onClick: () => {
              const tel = formatPhoneTel(phoneDisplayInput.value);
              const wa = formatWhatsappDigits(phoneDisplayInput.value);
              if (tel) {
                st.phoneTel = tel;
                phoneTelInput.value = tel;
              }
              if (wa) {
                st.whatsappPhone = wa;
                whatsappInput.value = wa;
              }
              markDirty(true);
              showToast("Поля для звонка и WhatsApp заполнены по этому номеру", "success");
            }
          }, "Заполнить звонок и WhatsApp из этого номера")
        ),
        el("div", { className: "field" },
          el("label", {}, "Телефон для звонка (без пробелов, с +7)"),
          phoneTelInput,
          el("span", { className: "field-hint" }, "Формат: +79610543963")
        ),
        el("div", { className: "field" },
          el("label", {}, "Номер WhatsApp (только цифры, с 7)"),
          whatsappInput,
          el("span", { className: "field-hint" }, "Формат без плюса и пробелов: 79610543963")
        ),
        el("div", { className: "field" },
          el("label", {}, "Текст кнопки выбора мессенджера"),
          el("input", {
            type: "text",
            value: st.bookMessengerLabel,
            onInput: e => { st.bookMessengerLabel = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field col-span-full" },
          el("label", {}, "Ссылка на личный чат в MAX (для кнопки «Личный MAX» при записи)"),
          el("input", {
            type: "url",
            value: st.maxPersonalUrl,
            onInput: e => { st.maxPersonalUrl = e.target.value; markDirty(true); }
          })
        )
      )
    );

    const channelsPanel = el("section", { className: "panel" },
      el("div", { className: "panel-header" },
        el("h2", { className: "card-heading" }, "Каналы MAX и ВКонтакте (QR-коды)")
      ),
      el("div", { className: "form-grid" },
        el("div", { className: "field" },
          el("label", {}, "Заголовок канала MAX"),
          el("input", {
            type: "text",
            value: st.maxChannelTitle,
            onInput: e => { st.maxChannelTitle = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Ссылка на канал в MAX"),
          el("input", {
            type: "url",
            value: st.maxChannelUrl,
            onInput: e => { st.maxChannelUrl = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "col-span-full" },
          createImagePickerControl({
            label: "QR-код канала MAX",
            value: st.maxQrImage,
            onChange: url => { st.maxQrImage = url; }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Заголовок канала ВКонтакте"),
          el("input", {
            type: "text",
            value: st.vkChannelTitle,
            onInput: e => { st.vkChannelTitle = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field" },
          el("label", {}, "Ссылка на канал ВКонтакте"),
          el("input", {
            type: "url",
            value: st.vkChannelUrl,
            onInput: e => { st.vkChannelUrl = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "col-span-full" },
          createImagePickerControl({
            label: "QR-код канала ВКонтакте",
            value: st.vkQrImage,
            onChange: url => { st.vkQrImage = url; }
          })
        )
      )
    );

    const footerPanel = el("section", { className: "panel" },
      el("div", { className: "panel-header" },
        el("h2", { className: "card-heading" }, "Нижняя часть сайта (футер)")
      ),
      el("div", { className: "form-grid" },
        el("div", { className: "field col-span-full" },
          el("label", {}, "Короткая подпись рядом с логотипом"),
          el("input", {
            type: "text",
            value: st.footerTagline,
            onInput: e => { st.footerTagline = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field col-span-full" },
          el("label", {}, "Примечание в самом низу (про оферту)"),
          el("textarea", {
            rows: "2",
            value: st.footerNote,
            onInput: e => { st.footerNote = e.target.value; markDirty(true); }
          })
        ),
        el("div", { className: "field col-span-full" },
          el("label", {}, "Пояснение в окне «Фотографии» (источники фото)"),
          el("textarea", {
            rows: "2",
            value: st.mediaNotice,
            onInput: e => { st.mediaNotice = e.target.value; markDirty(true); }
          })
        )
      )
    );

    const headerSeoDetails = el("details", { className: "details-card" },
      el("summary", {},
        el("span", {}, "Шапка сайта, пункты меню и настройки для поиска (SEO)"),
        el("span", { style: { fontSize: "0.84rem", color: "var(--muted)", fontWeight: "400" } }, "Заголовок вкладки браузера и меню")
      ),
      el("div", { className: "details-body" },
        el("div", { className: "form-grid" },
          el("div", { className: "field col-span-full" },
            el("label", {}, "Заголовок вкладки браузера (Title)"),
            el("input", {
              type: "text",
              value: meta.title,
              onInput: e => { meta.title = e.target.value; markDirty(true); }
            })
          ),
          el("div", { className: "field col-span-full" },
            el("label", {}, "Описание сайта для поисковиков и ссылок (Description)"),
            el("textarea", {
              rows: "2",
              value: meta.description,
              onInput: e => { meta.description = e.target.value; markDirty(true); }
            })
          ),
          el("div", { className: "field" },
            el("label", {}, "Подпись рядом с логотипом в шапке"),
            el("textarea", {
              rows: "2",
              value: meta.brandSubtitle,
              onInput: e => { meta.brandSubtitle = e.target.value; markDirty(true); }
            })
          ),
          el("div", { className: "field" },
            el("label", {}, "Адрес сайта (og:url)"),
            el("input", {
              type: "url",
              value: meta.ogUrl,
              onInput: e => { meta.ogUrl = e.target.value; markDirty(true); }
            })
          ),
          el("div", { className: "field" },
            el("label", {}, "Пункт меню «Процедуры»"),
            el("input", { type: "text", value: hdr.navProcedures, onInput: e => { hdr.navProcedures = e.target.value; markDirty(true); } })
          ),
          el("div", { className: "field" },
            el("label", {}, "Пункт меню «Комплексы»"),
            el("input", { type: "text", value: hdr.navCourses, onInput: e => { hdr.navCourses = e.target.value; markDirty(true); } })
          ),
          el("div", { className: "field" },
            el("label", {}, "Пункт меню «Скидки»"),
            el("input", { type: "text", value: hdr.navDiscounts, onInput: e => { hdr.navDiscounts = e.target.value; markDirty(true); } })
          ),
          el("div", { className: "field" },
            el("label", {}, "Пункт меню «О студии»"),
            el("input", { type: "text", value: hdr.navStudio, onInput: e => { hdr.navStudio = e.target.value; markDirty(true); } })
          ),
          el("div", { className: "field" },
            el("label", {}, "Пункт меню «Контакты»"),
            el("input", { type: "text", value: hdr.navContacts, onInput: e => { hdr.navContacts = e.target.value; markDirty(true); } })
          ),
          el("div", { className: "field" },
            el("label", {}, "Кнопка записи в шапке"),
            el("input", { type: "text", value: hdr.bookButtonText, onInput: e => { hdr.bookButtonText = e.target.value; markDirty(true); } })
          )
        )
      )
    );

    dom.viewStudio.replaceChildren(header, aboutPanel, contactsPanel, channelsPanel, footerPanel, headerSeoDetails);
  }

  // =========================================================
  // РАЗДЕЛ 5: МЕДИАТЕКА
  // =========================================================
  async function renderMediaView() {
    const imgInput = el("input", { type: "file", className: "sr-file-input", accept: PHOTO_FILE_ACCEPT, multiple: true });
    imgInput.addEventListener("change", async () => {
      const files = Array.from(imgInput.files || []);
      imgInput.value = "";
      if (!files.length) return;
      showToast("Загружаем фото (" + files.length + ")…");
      let count = 0;
      for (const f of files) {
        try {
          await uploadImageFile(f);
          count += 1;
        } catch (err) {
          showToast(err?.message || "Ошибка загрузки фото", "error");
        }
      }
      if (count) showToast("Загружено фото: " + count, "success");
      renderMediaView();
    });

    const vidInput = el("input", { type: "file", className: "sr-file-input", accept: VIDEO_FILE_ACCEPT });
    vidInput.addEventListener("change", async () => {
      const file = vidInput.files?.[0];
      vidInput.value = "";
      if (!file) return;
      try {
        showToast("Снимаем превью и загружаем видео…");
        await uploadVideoFile(file);
        showToast("Видео загружено в медиатеку", "success");
        renderMediaView();
      } catch (err) {
        showToast(err?.message || "Ошибка загрузки видео", "error");
      }
    });

    const header = el("div", { className: "section-header" },
      el("div", { className: "section-header-copy" },
        el("p", { className: "eyebrow" }, el("span"), "Файлы студии"),
        el("h1", { className: "page-title" }, "Медиатека ", el("em", {}, "сайта")),
        el("p", {}, "Просматривайте все загруженные фотографии и видео, проверяйте, где они используются, и удаляйте лишние файлы.")
      ),
      el("div", { className: "section-actions" },
        el("label", { className: "pill pill-dark" }, svgIcon("i-upload"), el("span", {}, "Загрузить фото"), imgInput),
        el("label", { className: "pill pill-outline" }, svgIcon("i-video"), el("span", {}, "Загрузить видео"), vidInput)
      )
    );

    const gridWrap = el("div", { className: "media-grid" });
    const toolbarWrap = el("div", { className: "panel catalog-toolbar" });

    dom.viewMedia.replaceChildren(header, toolbarWrap, gridWrap);
    gridWrap.replaceChildren(el("p", { style: { color: "var(--muted)" } }, "Загружаем список файлов…"));

    const list = await loadMediaList(true);
    if (state.activeTab !== "media") return;

    const enriched = list.map(item => {
      const usages = findMediaUsages(item.url);
      return { ...item, usages };
    });

    const unusedUploaded = enriched.filter(i => i.deletable && i.usages.length === 0);

    const filters = [
      { id: "all", label: "Все", count: enriched.length },
      { id: "image", label: "Фотографии", count: enriched.filter(i => i.kind === "image").length },
      { id: "video", label: "Видео", count: enriched.filter(i => i.kind === "video").length },
      { id: "uploaded", label: "Загруженные вручную", count: enriched.filter(i => i.uploaded).length },
      { id: "unused", label: "Неиспользуемые загрузки", count: unusedUploaded.length }
    ];

    const filtered = enriched.filter(item => {
      if (state.mediaFilter === "image") return item.kind === "image";
      if (state.mediaFilter === "video") return item.kind === "video";
      if (state.mediaFilter === "uploaded") return item.uploaded;
      if (state.mediaFilter === "unused") return item.deletable && item.usages.length === 0;
      return true;
    });

    const cleanupBtn = unusedUploaded.length
      ? el("button", {
          type: "button",
          className: "pill pill-danger pill-sm",
          onClick: async () => {
            const ok = await showConfirm({
              title: "Удалить неиспользуемые файлы?",
              message: "Будет удалено файлов: " + unusedUploaded.length + ". Это файлы, которые загружались вручную и сейчас не привязаны ни к одной процедуре или разделу.",
              okLabel: "Очистить (" + unusedUploaded.length + ")",
              danger: true
            });
            if (!ok) return;
            let removed = 0;
            for (const item of unusedUploaded) {
              try {
                const res = await window.StudioAdminAPI.deleteMedia(item.url);
                if (!res || res.ok !== false) {
                  state.mediaCache.delete(item.url);
                  removed += 1;
                }
              } catch {}
            }
            state.mediaList = null;
            showToast("Удалено неиспользуемых файлов: " + removed, "success");
            renderMediaView();
          }
        }, svgIcon("i-trash"), el("span", {}, "Удалить неиспользуемые (" + unusedUploaded.length + ")"))
      : null;

    toolbarWrap.replaceChildren(
      el("div", { style: { display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "0.75rem" } },
        el("div", { className: "filter-bar" },
          ...filters.map(f => el("button", {
            type: "button",
            className: "filter-pill",
            "aria-pressed": String(state.mediaFilter === f.id),
            onClick: () => {
              state.mediaFilter = f.id;
              renderMediaView();
            }
          }, el("span", {}, f.label), el("span", { className: "count" }, f.count)))
        ),
        cleanupBtn
      )
    );

    if (!filtered.length) {
      gridWrap.replaceChildren(
        el("div", { className: "empty-state col-span-full" },
          el("h3", {}, "Файлов в этом фильтре нет"),
          el("p", {}, "Выберите другой фильтр или загрузите новые фотографии и видео.")
        )
      );
      return;
    }

    gridWrap.replaceChildren(...filtered.map(item => {
      const thumb = el("div", {
        className: "media-card-thumb",
        onClick: () => openPreviewModal({
          title: item.name,
          type: item.kind === "video" ? "video" : "image",
          src: item.url,
          poster: item.posterUrl
        })
      });

      if (item.kind === "video") {
        if (item.posterUrl) {
          const img = el("img", { alt: item.name, loading: "lazy" });
          applyMediaImage(img, item.posterUrl);
          thumb.appendChild(img);
        } else {
          const vid = el("video", { muted: true, preload: "metadata" });
          applyMediaVideo(vid, item.url, "");
          thumb.appendChild(vid);
        }
      } else {
        const img = el("img", { alt: item.name, loading: "lazy" });
        applyMediaImage(img, item.url);
        thumb.appendChild(img);
      }

      thumb.appendChild(
        el("span", { className: "media-kind-badge" }, item.kind === "video" ? "Видео" : "Фото")
      );

      const usageText = item.usages.length
        ? "Используется: " + item.usages.slice(0, 2).join(", ") + (item.usages.length > 2 ? " и ещё " + (item.usages.length - 2) : "")
        : "Не используется на сайте";

      const sizeStr = formatBytes(item.size);

      return el("article", { className: "media-card" },
        thumb,
        el("div", { className: "media-card-body" },
          el("div", { className: "media-name" }, item.name),
          sizeStr ? el("span", { style: { fontSize: "0.75rem", color: "var(--muted)" } }, sizeStr) : null,
          el("div", { className: "media-usage" + (item.usages.length ? " is-used" : "") }, usageText),
          el("div", { className: "media-card-actions" },
            el("button", {
              type: "button",
              className: "pill pill-soft pill-sm",
              onClick: async () => {
                try {
                  await navigator.clipboard.writeText(item.url);
                  showToast("Путь к файлу скопирован", "success");
                } catch {
                  showToast(item.url);
                }
              }
            }, svgIcon("i-copy"), el("span", {}, "Путь")),
            item.deletable
              ? el("button", {
                  type: "button",
                  className: "pill pill-danger pill-sm",
                  onClick: async () => {
                    const removed = await deleteMediaWithConfirm(item.url, item.name);
                    if (removed) renderMediaView();
                  }
                }, svgIcon("i-trash"), el("span", {}, "Удалить"))
              : el("span", { className: "badge", style: { marginLeft: "auto" } }, "Встроенный")
          )
        )
      );
    }));
  }

  // =========================================================
  // РАЗДЕЛ 6: ДОСТУП И РЕЗЕРВНЫЕ КОПИИ
  // =========================================================
  function makePasswordField(id, labelText, autocomplete, { required = true, placeholder = "" } = {}) {
    const input = el("input", {
      id,
      type: "password",
      autocomplete: autocomplete || "off",
      required,
      placeholder
    });
    const eyeBtn = el("button", {
      type: "button",
      className: "icon-btn toggle-pass-btn",
      "aria-label": "Показать пароль",
      onClick: () => {
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        eyeBtn.replaceChildren(svgIcon(show ? "i-eye-off" : "i-eye"));
      }
    }, svgIcon("i-eye"));

    return {
      input,
      node: el("div", { className: "field" },
        el("label", { for: id }, labelText),
        el("div", { className: "password-wrap" }, input, eyeBtn)
      )
    };
  }

  function renderSettingsView() {
    const server = isServerMode(state.mode);
    const github = state.mode === "github";
    const localFile = isLocalFileMode(state.mode);

    const header = el("div", { className: "section-header" },
      el("div", { className: "section-header-copy" },
        el("p", { className: "eyebrow" }, el("span"), "Безопасность и сохранность"),
        el("h1", { className: "page-title" }, "Доступ и ", el("em", {}, "резервные копии")),
        el("p", {}, "Смена логина и пароля для входа, скачивание резервной копии сайта и восстановление данных.")
      )
    );

    const modePanel = el("section", { className: "panel " + (server ? "panel-sage" : "panel-warm") },
      el("div", { className: "panel-header" },
        el("h2", { className: "card-heading" }, github ? "GitHub подключён" : (server ? "Сервер подключён" : (localFile ? "Локальный режим из папки (file://)" : "Сервер не подключён")))
      ),
      el("p", { style: { color: "var(--muted)", fontSize: "0.94rem" } },
        github
          ? "Сохранение создаёт коммит в GitHub. GitHub Pages обновляет сайт через несколько минут. Токен действует только в этой вкладке."
          : server
          ? "Кабинет работает с сервером студии. Все нажатия «Сохранить изменения» сразу обновляют сайт для всех посетителей."
          : localFile
            ? "Сейчас кабинет открыт напрямую из папки без сервера. Правки сразу видны в index.html в этом браузере, а ниже можно записать обновлённые studio-data.json и studio-seed.js в папку dist/data."
            : "Нет связи с сервером студии. Сохранение изменений временно недоступно."
      )
    );

    // Смена логина и/или пароля
    const curLoginInput = el("input", {
      id: "cur-login",
      type: "text",
      autocomplete: "username",
      required: true,
      placeholder: "Ваш текущий логин"
    });
    const curLoginField = el("div", { className: "field" },
      el("label", { for: "cur-login" }, "Текущий логин"),
      curLoginInput
    );
    const curPass = makePasswordField("cur-pass", "Текущий пароль", "current-password", { required: true });

    const newLoginInput = el("input", {
      id: "new-login",
      type: "text",
      autocomplete: "username",
      placeholder: "Оставьте пустым, чтобы не менять (3–64 символа)"
    });
    const newLoginField = el("div", { className: "field col-span-full" },
      el("label", { for: "new-login" }, "Новый логин"),
      newLoginInput
    );

    const newPass = makePasswordField("new-pass", "Новый пароль (минимум 8 символов)", "new-password", {
      required: false,
      placeholder: "Оставьте пустым, чтобы не менять"
    });
    const repPass = makePasswordField("rep-pass", "Повтор пароля", "new-password", {
      required: false,
      placeholder: "Повторите новый пароль"
    });
    const credAlert = el("p", { className: "form-alert", hidden: true });

    const credForm = el("form", {
      className: "form-grid",
      onSubmit: async e => {
        e.preventDefault();
        credAlert.hidden = true;
        const cLogin = curLoginInput.value.trim();
        const cPass = curPass.input.value;
        const nLogin = newLoginInput.value.trim();
        const nPass = newPass.input.value;
        const rPass = repPass.input.value;

        const showCredErr = msg => {
          credAlert.className = "form-alert form-alert-error col-span-full";
          credAlert.textContent = msg;
          credAlert.hidden = false;
        };

        if (!cLogin || !cPass) {
          showCredErr("Укажите текущий логин и текущий пароль.");
          return;
        }
        if (!nLogin && !nPass) {
          showCredErr("Заполните новый логин и/или новый пароль.");
          return;
        }
        if (nLogin && (nLogin.length < 3 || nLogin.length > 64)) {
          showCredErr("Новый логин должен содержать от 3 до 64 символов.");
          return;
        }
        if ((nPass || rPass) && (nPass.length < 8 || nPass.length > 128)) {
          showCredErr("Новый пароль должен содержать от 8 до 128 символов.");
          return;
        }
        if (nPass !== rPass) {
          showCredErr("Новый пароль и повтор не совпадают.");
          return;
        }

        try {
          const res = await window.StudioAdminAPI.changeCredentials({
            currentLogin: cLogin,
            currentPassword: cPass,
            newLogin: nLogin,
            newPassword: nPass
          });
          if (res && res.unauthorized) {
            handleUnauthorizedSession();
            return;
          }
          if (res && res.ok === false) {
            throw new Error(res.error || "Не удалось обновить данные для входа");
          }
          curLoginInput.value = "";
          curPass.input.value = "";
          newLoginInput.value = "";
          newPass.input.value = "";
          repPass.input.value = "";
          credAlert.className = "form-alert form-alert-success col-span-full";
          credAlert.textContent = "Данные для входа обновлены. Старые сессии на других устройствах завершены.";
          credAlert.hidden = false;
          showToast("Логин и пароль обновлены", "success");
        } catch (err) {
          showCredErr(err?.message || "Не удалось обновить учётные данные.");
        }
      }
    },
      curLoginField,
      curPass.node,
      newLoginField,
      newPass.node,
      repPass.node,
      credAlert,
      el("div", { className: "col-span-full" },
        el("button", { type: "submit", className: "pill pill-dark" }, "Обновить логин и пароль")
      )
    );

    const passwordPanel = github
      ? el("section", { className: "panel" },
          el("div", { className: "panel-header" },
            el("div", {}, el("h2", { className: "card-heading" }, "Доступ к GitHub"),
              el("p", {}, "Токен создаётся и отзывается в настройках GitHub. Для нового токена выйдите из кабинета и войдите снова."))))
      : server
      ? el("section", { className: "panel" },
          el("div", { className: "panel-header" },
            el("div", {},
              el("h2", { className: "card-heading" }, "Логин и пароль для входа"),
              el("p", {}, "При смене логина или пароля все остальные активные сессии будут автоматически завершены.")
            )
          ),
          credForm
        )
      : el("section", { className: "panel" },
          el("div", { className: "panel-header" },
            el("div", {},
              el("h2", { className: "card-heading" }, "Логин и пароль для входа"),
              el("p", {}, "Управление логином и паролем работает на сервере (при запуске через Запустить-сайт.bat, npm start или на хостинге). В файлах сайта пароли никогда не хранятся.")
            )
          )
        );

    // Резервное копирование
    const importInput = el("input", {
      type: "file",
      className: "sr-file-input",
      accept: ".json,application/json"
    });
    importInput.addEventListener("change", async () => {
      const file = importInput.files?.[0];
      importInput.value = "";
      if (!file) return;
      const ok = await showConfirm({
        title: "Восстановить из резервной копии?",
        message: "Содержимое файла «" + file.name + "» заменит текущие тексты, цены и список процедур в редакторе.",
        okLabel: "Загрузить файл"
      });
      if (!ok) return;
      try {
        const text = await file.text();
        const res = await window.StudioAdminAPI.importBackup(text);
        if (res && res.ok === false) {
          throw new Error(res.error || "Не удалось прочитать файл резервной копии");
        }
        const imported = (res && res.data && typeof res.data === "object") ? res.data : res;
        if (imported && Array.isArray(imported.services)) {
          state.data = ensureDataShape(imported);
          markDirty(true);
          showToast("Резервная копия загружена. Нажмите «Сохранить изменения», чтобы применить на сайте.", "success", 6000);
        } else {
          // Если API уже само применило импорт и не вернуло данные — перечитаем контент
          const fresh = await window.StudioAdminAPI.loadContent();
          state.data = ensureDataShape(fresh?.data || fresh);
          markDirty(false);
          showToast("Резервная копия восстановлена", "success");
        }
      } catch (err) {
        showToast(err?.message || "Ошибка при чтении JSON-файла", "error", 5000);
      }
    });

    const backupPanel = el("section", { className: "panel" },
      el("div", { className: "panel-header" },
        el("div", {},
          el("h2", { className: "card-heading" }, "Резервная копия (JSON)"),
          el("p", {}, "Скачайте копию перед большими изменениями или перенесите настройки из другого браузера.")
        )
      ),
      el("div", { style: { display: "flex", flexWrap: "wrap", gap: "0.75rem" } },
        localFile && typeof window.StudioAdminAPI.saveFolderFiles === "function"
          ? el("button", {
              type: "button",
              className: "pill pill-gold",
              onClick: async () => {
                try {
                  const out = await window.StudioAdminAPI.saveFolderFiles(cloneData(state.data));
                  if (out?.cancelled) return;
                  if (out?.method === "directory") {
                    showToast("Файлы studio-data.json и studio-seed.js записаны в папку «" + out.folderName + "»", "success", 5000);
                  } else {
                    showToast("Скачаны studio-data.json и studio-seed.js — замените ими файлы в dist/data/", "success", 5500);
                  }
                } catch (err) {
                  showToast(err?.message || "Не удалось записать файлы", "error");
                }
              }
            }, svgIcon("i-download"), el("span", {}, "Записать в папку dist/data"))
          : null,
        el("button", {
          type: "button",
          className: "pill pill-dark",
          onClick: () => {
            try {
              window.StudioAdminAPI.exportBackup(cloneData(state.data));
              showToast("Резервная копия скачана", "success");
            } catch (err) {
              showToast(err?.message || "Не удалось скачать копию", "error");
            }
          }
        }, svgIcon("i-download"), el("span", {}, "Скачать резервную копию (.json)")),
        el("label", { className: "pill pill-outline" },
          svgIcon("i-upload"),
          el("span", {}, "Восстановить из файла (.json)"),
          importInput
        )
      )
    );

    // Сброс
    const resetPanel = el("section", { className: "panel" },
      el("div", { className: "panel-header" },
        el("div", {},
          el("h2", { className: "card-heading" }, "Сброс к исходному состоянию"),
          el("p", {}, "Вернёт все тексты, процедуры и цены к первоначальному виду при запуске сайта.")
        )
      ),
      el("button", {
        type: "button",
        className: "pill pill-danger",
        onClick: async () => {
          const ok = await showConfirm({
            title: "Сбросить весь контент сайта?",
            message: "Все ваши правки текстов, тарифов и порядка процедур будут сброшены к исходному варианту.",
            extra: "Рекомендуем сначала скачать резервную копию (.json).",
            okLabel: "Сбросить всё",
            danger: true
          });
          if (!ok) return;
          try {
            const res = await window.StudioAdminAPI.resetContent();
            if (res && res.unauthorized) {
              handleUnauthorizedSession();
              return;
            }
            if (res && res.ok === false) {
              throw new Error(res.error || "Не удалось выполнить сброс");
            }
            const loaded = await window.StudioAdminAPI.loadContent();
            state.data = ensureDataShape(loaded?.data || loaded);
            state.editingServiceId = null;
            dom.drawerBackdrop.hidden = true;
            document.body.classList.remove("drawer-open");
            markDirty(false);
            showToast("Контент возвращён к исходному состоянию", "success");
          } catch (err) {
            showToast(err?.message || "Ошибка при сбросе", "error");
          }
        }
      }, svgIcon("i-alert"), el("span", {}, "Сбросить к исходному состоянию"))
    );

    dom.viewSettings.replaceChildren(header, modePanel, passwordPanel, backupPanel, resetPanel);
  }

  // =========================================================
  // ЭКРАН ВХОДА И ВЫХОДА
  // =========================================================
  function showLoginScreen() {
    state.authenticated = false;
    dom.bootScreen.hidden = true;
    dom.appShell.hidden = true;
    dom.loginScreen.hidden = false;
    dom.loginError.hidden = true;

    const server = isServerMode(state.mode);
    const localFile = isLocalFileMode(state.mode);
    if (dom.loginForm) dom.loginForm.hidden = !server;
    if (dom.localFileBox) dom.localFileBox.hidden = !localFile;
    if (dom.serverOfflineBox) dom.serverOfflineBox.hidden = server || localFile;

    updateModeBadges();
    updateSaveControls();
    if (server && dom.loginUsername) {
      setTimeout(() => dom.loginUsername.focus(), 50);
    }
  }

  async function maybeOfferPendingDraftRestore() {
    const pending = readPendingDraft();
    if (!pending || !pending.data) return;
    clearPendingDraft();
    try {
      const validated = window.StudioAdminAPI.importBackup(pending.data);
      const restore = await showConfirm({
        title: "Восстановить несохранённый черновик?",
        message: "До истечения предыдущей сессии в этой вкладке остались несохранённые изменения. Перенести их в редактор?",
        okLabel: "Восстановить черновик",
        cancelLabel: "Отбросить"
      });
      if (restore) {
        state.data = ensureDataShape(validated);
        markDirty(true);
        renderActiveTab();
        showToast("Черновик восстановлен. Нажмите «Сохранить изменения» для записи на сайт.", "success", 5500);
      }
    } catch {
      // ignore invalid pending draft
    }
  }

  async function enterApp(authInfo) {
    if (!canEditInMode(state.mode)) {
      showLoginScreen();
      return;
    }
    if (isServerMode(state.mode) && !authInfo?.authenticated) {
      showLoginScreen();
      return;
    }
    dom.bootScreen.hidden = false;
    dom.loginScreen.hidden = true;
    try {
      const loaded = await window.StudioAdminAPI.loadContent();
      const raw = loaded && loaded.data && loaded.data.services ? loaded.data : loaded;
      state.data = ensureDataShape(raw);
      state.authenticated = true;
      state.isDirty = false;
      dom.bootScreen.hidden = true;
      dom.appShell.hidden = false;
      updateModeBadges();
      updateSaveControls();
      setActiveTab(state.activeTab || "services");
      await maybeOfferPendingDraftRestore();
    } catch (err) {
      dom.bootScreen.hidden = true;
      showLoginScreen();
      dom.loginError.textContent = err?.message || "Не удалось загрузить данные сайта";
      dom.loginError.hidden = false;
    }
  }

  async function handleLogout() {
    if (state.isDirty) {
      const ok = await showConfirm({
        title: "Выйти без сохранения?",
        message: "У вас есть несохранённые изменения. Если выйти сейчас, они пропадут.",
        okLabel: "Выйти",
        danger: true
      });
      if (!ok) return;
    }
    try {
      await window.StudioAdminAPI.logout();
    } catch {}
    clearPendingDraft();
    state.data = null;
    state.isDirty = false;
    closeServiceDrawer();
    showLoginScreen();
  }

  // =========================================================
  // ИНИЦИАЛИЗАЦИЯ ПРИЛОЖЕНИЯ
  // =========================================================
  function cacheDom() {
    dom.bootScreen = qs("#boot-screen");
    dom.loginScreen = qs("#login-screen");
    dom.loginModePill = qs("#login-mode-pill");
    dom.loginForm = qs("#login-form");
    dom.loginUsername = qs("#login-username");
    dom.loginPassword = qs("#login-password");
    dom.loginError = qs("#login-error");
    dom.loginSubmit = qs("#login-submit");
    dom.serverOfflineBox = qs("#server-offline-box");
    dom.retryConnectBtn = qs("#retry-connect-btn");
    dom.localFileBox = qs("#local-file-box");
    dom.enterLocalBtn = qs("#enter-local-btn");

    dom.appShell = qs("#app-shell");
    dom.modeBadge = qs("#mode-badge");
    dom.modeBadgeText = qs("#mode-badge-text");
    dom.saveBtn = qs("#save-btn");
    dom.saveBtnText = qs("#save-btn-text");
    dom.logoutBtn = qs("#logout-btn");
    dom.mobileSaveBar = qs("#mobile-save-bar");
    dom.mobileSaveBtn = qs("#mobile-save-btn");

    dom.viewServices = qs("#view-services");
    dom.viewHero = qs("#view-hero");
    dom.viewDiscounts = qs("#view-discounts");
    dom.viewStudio = qs("#view-studio");
    dom.viewMedia = qs("#view-media");
    dom.viewSettings = qs("#view-settings");

    dom.drawerBackdrop = qs("#service-drawer-backdrop");
    dom.drawerSubtitle = qs("#drawer-subtitle");
    dom.drawerTitle = qs("#drawer-title");
    dom.drawerBody = qs("#drawer-body");
    dom.drawerCloseBack = qs("#drawer-close-back");
    dom.drawerSaveBtn = qs("#drawer-save-btn");
    dom.drawerDoneBtn = qs("#drawer-done-btn");

    dom.mediaPickerDialog = qs("#media-picker-dialog");
    dom.mediaPickerTitle = qs("#media-picker-title");
    dom.mediaPickerBody = qs("#media-picker-body");

    dom.confirmDialog = qs("#confirm-dialog");
    dom.confirmTitle = qs("#confirm-title");
    dom.confirmMessage = qs("#confirm-message");
    dom.confirmExtra = qs("#confirm-extra");
    dom.confirmOkBtn = qs("#confirm-ok-btn");
    dom.confirmCancelBtn = qs("#confirm-cancel-btn");

    dom.previewDialog = qs("#preview-dialog");
    dom.previewTitle = qs("#preview-title");
    dom.previewBody = qs("#preview-body");

    dom.toastRegion = qs("#toast-region");
  }

  function bindGlobalEvents() {
    // Показ/скрытие пароля на форме входа
    qsa("[data-toggle-password]").forEach(btn => {
      btn.addEventListener("click", () => {
        const input = document.getElementById(btn.dataset.togglePassword);
        if (!input) return;
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.replaceChildren(svgIcon(show ? "i-eye-off" : "i-eye"));
      });
    });

    // Вход в локальный режим напрямую из папки (file://)
    if (dom.enterLocalBtn) {
      dom.enterLocalBtn.addEventListener("click", async () => {
        if (!isLocalFileMode(state.mode)) return;
        await enterApp({ authenticated: false, mode: "local-file" });
      });
    }

    // Кнопка повторного подключения к серверу
    if (dom.retryConnectBtn) {
      dom.retryConnectBtn.addEventListener("click", async () => {
        dom.retryConnectBtn.disabled = true;
        dom.retryConnectBtn.textContent = "Проверяем подключение…";
        try {
          const info = await window.StudioAdminAPI.init();
          state.mode = info?.mode || "static";
          if (info?.authenticated === true) {
            await enterApp(info);
          } else {
            showLoginScreen();
          }
        } finally {
          dom.retryConnectBtn.disabled = false;
          dom.retryConnectBtn.textContent = "Повторить подключение";
        }
      });
    }

    // Форма входа (логин + пароль)
    dom.loginForm.addEventListener("submit", async e => {
      e.preventDefault();
      dom.loginError.hidden = true;
      const login = dom.loginUsername ? dom.loginUsername.value.trim() : "";
      const password = dom.loginPassword.value;
      if (!login || !password) {
        dom.loginError.textContent = "Введите логин и пароль";
        dom.loginError.hidden = false;
        return;
      }
      dom.loginSubmit.disabled = true;
      dom.loginSubmit.textContent = "Входим…";
      try {
        const res = await window.StudioAdminAPI.login(login, password);
        if (res === false || (res && res.ok === false)) {
          throw new Error(res?.error || "Неверный логин или пароль");
        }
        dom.loginPassword.value = "";
        const info = await window.StudioAdminAPI.init();
        state.mode = info?.mode || state.mode;
        if (info?.authenticated !== true) {
          throw new Error("Не удалось подтвердить сессию на сервере");
        }
        await enterApp(info);
      } catch (err) {
        dom.loginError.textContent = err?.message || "Неверный логин или пароль";
        dom.loginError.hidden = false;
      } finally {
        dom.loginSubmit.disabled = false;
        dom.loginSubmit.textContent = "Войти в кабинет";
      }
    });

    // Вкладки меню
    qsa(".nav-item").forEach(btn => {
      btn.addEventListener("click", () => setActiveTab(btn.dataset.tab));
    });

    // Кнопки сохранения и выхода
    dom.saveBtn.addEventListener("click", saveChanges);
    dom.mobileSaveBtn.addEventListener("click", saveChanges);
    dom.logoutBtn.addEventListener("click", handleLogout);

    // Редактор процедуры
    dom.drawerCloseBack.addEventListener("click", closeServiceDrawer);
    if (dom.drawerSaveBtn) {
      dom.drawerSaveBtn.addEventListener("click", saveChanges);
    }
    dom.drawerDoneBtn.addEventListener("click", closeServiceDrawer);
    dom.drawerBackdrop.addEventListener("click", e => {
      if (e.target === dom.drawerBackdrop) closeServiceDrawer();
    });

    // Закрытие диалогов по кнопке [data-dialog-close] и по фону
    qsa("dialog.admin-dialog").forEach(dlg => {
      const closeBtn = qs("[data-dialog-close]", dlg);
      if (closeBtn) {
        closeBtn.addEventListener("click", () => dlg.close());
      }
      dlg.addEventListener("click", e => {
        if (e.target !== dlg) return;
        const rect = dlg.getBoundingClientRect();
        if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
          dlg.close();
        }
      });
      dlg.addEventListener("close", () => {
        if (dlg === dom.previewDialog) {
          qsa("video", dlg).forEach(v => v.pause());
          dom.previewBody.replaceChildren();
        }
        if (!qs("dialog[open]")) {
          document.body.classList.remove("modal-open");
        }
      });
    });

    // Клавиатура: Escape для drawer, Ctrl/Cmd+S для сохранения
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && state.editingServiceId && !qs("dialog[open]")) {
        e.preventDefault();
        closeServiceDrawer();
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "ы" || e.code === "KeyS")) {
        if (state.authenticated) {
          e.preventDefault();
          if (state.isDirty) saveChanges();
        }
      }
    });

    // Предупреждение о несохранённых правках при закрытии вкладки
    window.addEventListener("beforeunload", e => {
      if (state.authenticated && state.isDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }

  async function bootstrap() {
    cacheDom();
    bindGlobalEvents();

    try {
      if (!window.StudioAdminAPI) {
        throw new Error("Не загружен модуль StudioAdminAPI (admin-api.js)");
      }
      const info = await window.StudioAdminAPI.init();
      state.mode = info?.mode || "static";

      if (info?.authenticated === true) {
        await enterApp(info);
      } else {
        showLoginScreen();
      }
    } catch (err) {
      dom.bootScreen.hidden = false;
      dom.bootScreen.replaceChildren(
        el("div", { className: "boot-card" },
          el("img", { src: "assets/wordmark.webp", alt: "Студия «Ю-ль»", className: "boot-logo" }),
          el("p", { className: "form-alert form-alert-error" }, err?.message || "Не удалось запустить кабинет")
        )
      );
    }
  }

  document.addEventListener("DOMContentLoaded", bootstrap);
})();
