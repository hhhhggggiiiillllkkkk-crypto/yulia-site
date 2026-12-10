(async () => {
  "use strict";

  const pick = (selector, root = document) => root.querySelector(selector);
  const all = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function isSafeRelativeAssetsPath(trimmed) {
    if (!trimmed.startsWith("assets/") || trimmed.startsWith("assets//")) return false;
    const pathPart = trimmed.split(/[?#]/)[0];
    const segments = pathPart.split("/");
    return !segments.some(
      seg => !seg || seg === "." || seg === ".." || seg.endsWith(".") || seg.endsWith(" ")
    );
  }

  function sanitizeHref(rawUrl) {
    if (typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed || /[\x00-\x1f\x7f\\]/.test(trimmed)) return "";
    if (isSafeRelativeAssetsPath(trimmed)) return trimmed;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return trimmed;
    } catch {
      return "";
    }
    return "";
  }

  function sanitizeMediaSrc(rawUrl, allowBlob = false) {
    if (typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed || /[\x00-\x1f\x7f\\]/.test(trimmed)) return "";
    if (isSafeRelativeAssetsPath(trimmed)) return trimmed;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return trimmed;
      if (allowBlob && parsed.protocol === "blob:") return trimmed;
    } catch {
      return "";
    }
    return "";
  }

  async function resolveMedia(src) {
    if (!src || typeof src !== "string") return "";
    let resolved = src.trim();
    if (!resolved) return "";
    if (window.StudioAdminAPI && typeof window.StudioAdminAPI.resolveMediaUrl === "function") {
      try {
        const candidate = await window.StudioAdminAPI.resolveMediaUrl(resolved);
        resolved = typeof candidate === "string" ? candidate.trim() : "";
      } catch {
        resolved = "";
      }
    }
    return sanitizeMediaSrc(resolved, true);
  }

  async function loadPublicData() {
    if (window.StudioAdminAPI && typeof window.StudioAdminAPI.loadPublicData === "function") {
      try {
        const data = await window.StudioAdminAPI.loadPublicData();
        if (data && Array.isArray(data.services)) return data;
      } catch (err) {
        console.warn("StudioAdminAPI.loadPublicData failed, falling back:", err);
      }
    }
    if (window.location.protocol !== "file:") {
      try {
        const response = await fetch("data/studio-data.json", { cache: "no-store" });
        if (response.ok) {
          const json = await response.json();
          if (json && Array.isArray(json.services)) return json;
        }
      } catch {
        // Fallback to window.__STUDIO_DATA__
      }
    }
    if (window.__STUDIO_DATA__ && Array.isArray(window.__STUDIO_DATA__.services)) {
      return window.__STUDIO_DATA__;
    }
    throw new Error("Данные студии недоступны");
  }

  function setLines(element, text) {
    if (!element) return;
    const parts = String(text || "").split("\n");
    const nodes = [];
    parts.forEach((part, index) => {
      if (index > 0) nodes.push(document.createElement("br"));
      nodes.push(document.createTextNode(part));
    });
    element.replaceChildren(...nodes);
  }

  function setEyebrow(element, text) {
    if (!element) return;
    const line = document.createElement("span");
    element.replaceChildren(line, document.createTextNode(String(text || "")));
  }

  function setEmphasisHeading(element, prefix, emText, useBreak = false) {
    if (!element) return;
    const nodes = [];
    if (prefix) nodes.push(document.createTextNode(prefix));
    if (emText) {
      if (prefix) nodes.push(useBreak ? document.createElement("br") : document.createTextNode(" "));
      const em = document.createElement("em");
      em.textContent = emText;
      nodes.push(em);
    }
    element.replaceChildren(...nodes);
  }

  function normalizePriceSheet(sheet) {
    if (!sheet || typeof sheet !== "string") return "";
    const trimmed = sheet.trim();
    if (!trimmed) return "";
    if (
      trimmed.includes("/") ||
      trimmed.startsWith("idb:") ||
      trimmed.startsWith("blob:") ||
      trimmed.startsWith("data:") ||
      /^https?:\/\//i.test(trimmed)
    ) {
      return trimmed;
    }
    return "assets/prices/" + trimmed + ".webp";
  }

  let data;
  try {
    data = await loadPublicData();
  } catch (err) {
    console.error(err);
    return;
  }

  const allServices = Array.isArray(data.services) ? data.services : [];
  const visibleServices = allServices
    .filter(service => service && service.visible !== false)
    .map(service => ({
      ...service,
      rates: Array.isArray(service.rates) && service.rates.length
        ? service.rates
        : [["Стоимость уточнить в студии", null]]
    }));
  const byId = new Map(visibleServices.map(service => [service.id, service]));
  const procedures = visibleServices.filter(service => !(service.groups || []).includes("courses"));
  const courses = visibleServices.filter(service => (service.groups || []).includes("courses"));
  const initialCount = Math.max(1, Number(data.catalogSection?.initialCount) || 6);
  const number = new Intl.NumberFormat("ru-RU", { useGrouping: "always" });

  const grid = pick("#service-grid");
  const serviceDialog = pick("#service-dialog");
  const creditsDialog = pick("#credits-dialog");
  const detailGallery = pick(".detail-gallery");
  const imageArea = pick("#detail-image");
  const detailVideo = pick("#detail-video");
  const detailPlaceholder = pick("#detail-placeholder");
  const illustrationLabel = pick(".illustration-label");
  const thumbs = pick(".detail-thumbs");
  const rates = pick("#detail-rates");
  const detailBook = pick("#detail-book");
  const detailAdd = pick("#detail-add");
  const openerFor = new WeakMap();

  let currentFilter = "all";
  let allExpanded = false;
  let currentService = null;
  let currentGallery = [];
  let currentPhoto = 0;
  let rateIndex = 0;
  let openToken = 0;
  let catalogToken = 0;
  let heroSlides = [];
  let requestedSlide = 0;

  function showDialog(dialog, opener, heading) {
    if (!dialog.open) {
      openerFor.set(dialog, opener);
      dialog.showModal();
      document.body.classList.add("modal-open");
    }
    heading.focus({ preventScroll: true });
  }

  function returnToCatalog(dialog) {
    const heading = pick("#procedures-title");
    openerFor.set(dialog, heading);
    dialog.close();
    heading.focus({ preventScroll: true });
    pick("#procedures").scrollIntoView({ block: "start" });
  }

  function formatPrice(price) {
    if (price === null || price === undefined) return "По запросу";
    const value = Array.isArray(price)
      ? price.map(amount => number.format(amount)).join("–")
      : number.format(price);
    return value + "\u00A0₽";
  }

  const booking = createBooking(byId, formatPrice, showDialog, returnToCatalog, () => data.studio || {});

  function renderMetaAndHeader() {
    const meta = data.meta || {};
    const header = data.header || {};
    const studio = data.studio || {};

    if (meta.title) {
      document.title = meta.title;
      const ogTitle = pick('meta[property="og:title"]');
      if (ogTitle) ogTitle.content = meta.title;
    }
    if (meta.description) {
      const desc = pick('meta[name="description"]');
      if (desc) desc.content = meta.description;
    }
    const ogUrl = pick('meta[property="og:url"]');
    if (ogUrl) {
      ogUrl.content = meta.ogUrl || (location.protocol.startsWith("http") ? location.origin + location.pathname : "");
    }
    const ogImage = pick('meta[property="og:image"]');
    if (ogImage && ogImage.content && location.protocol.startsWith("http")) {
      try {
        ogImage.content = new URL(ogImage.content, location.href).href;
      } catch {
        // leave relative
      }
    }
    setLines(pick("#brand-subtitle"), meta.brandSubtitle || "Студия эстетики\nтела и лица");

    const navMap = {
      procedures: header.navProcedures,
      courses: header.navCourses,
      discounts: header.navDiscounts,
      studio: header.navStudio,
      contacts: header.navContacts
    };
    Object.entries(navMap).forEach(([key, label]) => {
      const link = pick('[data-nav="' + key + '"]');
      if (link && label) link.textContent = label;
    });

    const headerPhone = pick("#header-phone");
    if (headerPhone) {
      headerPhone.textContent = studio.phoneDisplay || "+7 961 054-39-63";
      const safeTel = String(studio.phoneTel || "+79610543963").replace(/[^\d+]/g, "") || "+79610543963";
      headerPhone.href = "tel:" + safeTel;
    }
    const bookLabel = pick("#header-book-label");
    if (bookLabel && header.bookButtonText) bookLabel.textContent = header.bookButtonText;
  }

  function createSlideLayer(slide, desktopSrc, mobileSrc, isCurrent) {
    const pos = slide.objectPosition || "50% 30%";
    const picture = document.createElement("picture");
    picture.className = "hero-layer" + (isCurrent ? " current" : "");
    if (mobileSrc && mobileSrc !== desktopSrc) {
      const source = document.createElement("source");
      source.media = "(max-width: 620px)";
      source.srcset = mobileSrc;
      picture.append(source);
    }
    const img = document.createElement("img");
    img.src = desktopSrc;
    img.alt = "";
    img.style.objectPosition = pos;
    if (isCurrent) img.fetchPriority = "high";
    picture.append(img);
    return picture;
  }

  async function setSlide(index) {
    if (!heroSlides.length || index < 0 || index >= heroSlides.length) return;
    requestedSlide = index;
    const visual = pick("#hero-visual");
    const selectors = all("[data-slide]", pick("#hero-selectors"));
    const layers = all(".hero-layer", visual);
    const next = layers[index];
    const slideData = heroSlides[index];
    if (!next || !slideData) return;

    if (!pick("img", next)) {
      const desktopSrc = await resolveMedia(slideData.image || slideData.mobileImage);
      const mobileSrc = await resolveMedia(slideData.mobileImage || slideData.image);
      if (requestedSlide !== index || !desktopSrc) return;
      const picture = createSlideLayer(slideData, desktopSrc, mobileSrc, false);
      next.replaceWith(picture);
    }

    const updatedLayers = all(".hero-layer", visual);
    const targetLayer = updatedLayers[index];
    const img = pick("img", targetLayer);
    if (!img) return;
    try {
      await img.decode();
    } catch {
      if (!img.naturalWidth) return;
    }
    if (requestedSlide !== index) return;

    updatedLayers.forEach((layer, i) => layer.classList.toggle("current", i === index));
    selectors.forEach((button, i) => button.setAttribute("aria-pressed", String(i === index)));
    const captionEl = pick("#hero-caption");
    if (captionEl) captionEl.textContent = slideData.caption || "";
  }

  async function renderHero() {
    const hero = data.hero || {};
    setEyebrow(pick("#hero-eyebrow"), hero.eyebrow || "");
    setEmphasisHeading(pick("#hero-title"), hero.titleLine1 || "", hero.titleEm || "", true);
    const intro = pick("#hero-intro");
    if (intro) intro.textContent = hero.intro || "";
    const primaryCta = pick("#hero-primary-cta");
    if (primaryCta && hero.primaryCtaText) primaryCta.textContent = hero.primaryCtaText;
    const secondaryCta = pick("#hero-secondary-cta");
    if (secondaryCta && hero.secondaryCtaText) secondaryCta.textContent = hero.secondaryCtaText;

    const rawSlides = Array.isArray(hero.slides) ? hero.slides : [];
    const resolvedSlides = [];
    for (const slide of rawSlides) {
      if (!slide) continue;
      const desktopSrc = await resolveMedia(slide.image || slide.mobileImage);
      const mobileSrc = await resolveMedia(slide.mobileImage || slide.image);
      if (!desktopSrc && !mobileSrc) continue;
      resolvedSlides.push({
        ...slide,
        _desktopSrc: desktopSrc || mobileSrc,
        _mobileSrc: mobileSrc || desktopSrc
      });
    }
    heroSlides = resolvedSlides;

    const visual = pick("#hero-visual");
    const selectorsWrap = pick("#hero-selectors");
    const galleryBar = pick("#hero-gallery");
    const captionEl = pick("#hero-caption");

    if (!heroSlides.length) {
      visual.replaceChildren();
      selectorsWrap.replaceChildren();
      if (galleryBar) galleryBar.hidden = true;
      return;
    }

    if (galleryBar) galleryBar.hidden = false;
    const layerNodes = heroSlides.map((slide, index) => {
      if (index === 0) {
        return createSlideLayer(slide, slide._desktopSrc, slide._mobileSrc, true);
      }
      const placeholderLayer = document.createElement("div");
      placeholderLayer.className = "hero-layer";
      return placeholderLayer;
    });
    visual.replaceChildren(...layerNodes);

    if (captionEl) captionEl.textContent = heroSlides[0].caption || "";

    if (heroSlides.length <= 1) {
      selectorsWrap.replaceChildren();
      selectorsWrap.hidden = true;
    } else {
      selectorsWrap.hidden = false;
      const buttons = heroSlides.map((slide, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.slide = String(index);
        button.setAttribute("aria-pressed", String(index === 0));
        button.setAttribute("aria-label", "Показать: " + (slide.caption || slide.alt || "слайд " + (index + 1)));
        const bar = document.createElement("span");
        button.append(bar);
        button.addEventListener("click", () => setSlide(index));
        return button;
      });
      selectorsWrap.replaceChildren(...buttons);
    }
  }

  function renderIntroOffer() {
    const offer = data.introOffer;
    const section = pick("#intro-offer");
    if (!section) return;
    if (!offer || offer.enabled === false) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    pick("#offer-title").textContent = offer.title || "";
    pick("#offer-description").textContent = offer.description || "";
    pick("#offer-price").textContent = offer.price || "";
    const btn = pick("#offer-button");
    btn.textContent = offer.buttonText || "Подробнее";
    if (offer.serviceId && byId.has(offer.serviceId)) {
      btn.hidden = false;
      btn.dataset.service = offer.serviceId;
    } else {
      btn.hidden = true;
      delete btn.dataset.service;
    }
  }

  function renderCatalogChrome() {
    const catalogSection = data.catalogSection || {};
    setEmphasisHeading(
      pick("#procedures-title"),
      catalogSection.titlePrefix || "Процедуры",
      catalogSection.titleEm || "и цены",
      false
    );

    const categories = Array.isArray(data.categories) && data.categories.length
      ? data.categories
      : [{ id: "all", label: "Все" }];
    if (!categories.some(cat => cat.id === currentFilter)) currentFilter = categories[0].id;

    const filterWrap = pick("#catalog-filters");
    const buttons = categories.map(cat => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.filter = cat.id;
      btn.textContent = cat.label;
      btn.setAttribute("aria-pressed", String(cat.id === currentFilter));
      return btn;
    });
    filterWrap.replaceChildren(...buttons);
  }

  async function renderCoursesSection() {
    const cs = data.coursesSection || {};
    setEyebrow(pick("#courses-eyebrow"), cs.eyebrow || "Курсы процедур");
    setEmphasisHeading(pick("#courses-title"), cs.titlePrefix || "Комплексы", cs.titleEm || "Vortex", true);
    const desc = pick("#courses-description");
    if (desc) desc.textContent = cs.description || "";

    const machineWrap = pick("#courses-machine");
    const machineImg = pick("#courses-machine-image");
    const machineSrc = await resolveMedia(cs.machineImage || "");
    if (machineWrap && machineImg && machineSrc) {
      machineWrap.hidden = false;
      machineImg.src = machineSrc;
      machineImg.alt = cs.machineAlt || "";
    } else if (machineWrap) {
      machineWrap.hidden = true;
    }
  }

  function renderDiscounts() {
    const ds = data.discountsSection || {};
    setEmphasisHeading(pick("#discount-title"), ds.titlePrefix || "Скидки", ds.titleEm || "студии", false);
    const gridEl = pick("#discount-grid");
    const cards = Array.isArray(ds.cards) ? ds.cards : [];

    const nodes = cards.map(card => {
      const article = document.createElement("article");
      article.className = "discount-card" + (card.accent ? " birthday" : "");

      const h3 = document.createElement("h3");
      h3.textContent = card.title || "";
      const p = document.createElement("p");
      p.textContent = card.description || "";

      const dl = document.createElement("dl");
      dl.className = "discount-values";
      (Array.isArray(card.items) ? card.items : []).forEach(item => {
        const row = document.createElement("div");
        const dt = document.createElement("dt");
        dt.textContent = item.label || "";
        const dd = document.createElement("dd");
        dd.textContent = item.value || "";
        row.append(dt, dd);
        dl.append(row);
      });

      article.append(h3, p, dl);
      return article;
    });
    gridEl.replaceChildren(...nodes);
  }

  async function renderStudioAndFooter() {
    const studio = data.studio || {};
    setEyebrow(pick("#studio-about-eyebrow"), studio.aboutEyebrow || "О студии");
    setEmphasisHeading(pick("#studio-title"), studio.aboutTitlePrefix || "Студия", studio.aboutTitleEm || "«Ю-ль»", false);
    const aboutText = pick("#studio-about-text");
    if (aboutText) aboutText.textContent = studio.aboutText || "";

    const logoEl = pick("#studio-logo");
    const logoSrc = await resolveMedia(studio.logoImage || "assets/studio-logo.webp");
    if (logoEl && logoSrc) {
      logoEl.hidden = false;
      logoEl.src = logoSrc;
    } else if (logoEl) {
      logoEl.hidden = true;
    }

    setEyebrow(pick("#contacts-eyebrow"), studio.contactsEyebrow || "Контакты");
    const contactsTitle = pick("#contacts-title");
    if (contactsTitle) contactsTitle.textContent = studio.contactsTitle || "Запись в студию";
    const contactsAddress = pick("#contacts-address");
    if (contactsAddress) contactsAddress.textContent = studio.address || "";

    const mapLink = pick("#contacts-map");
    const safeMapUrl = sanitizeHref(studio.mapUrl);
    if (mapLink) {
      if (safeMapUrl) {
        mapLink.hidden = false;
        mapLink.href = safeMapUrl;
        mapLink.textContent = studio.mapLabel || "Открыть на карте";
      } else {
        mapLink.hidden = true;
      }
    }

    const contactsPhone = pick("#contacts-phone");
    if (contactsPhone) {
      contactsPhone.textContent = studio.phoneDisplay || "+7 961 054-39-63";
      const safeTel = String(studio.phoneTel || "+79610543963").replace(/[^\d+]/g, "") || "+79610543963";
      contactsPhone.href = "tel:" + safeTel;
    }
    const bookLabel = pick("#contacts-book-label");
    if (bookLabel) bookLabel.textContent = studio.bookMessengerLabel || "Выбрать мессенджер";

    const safeMaxChannelUrl = sanitizeHref(studio.maxChannelUrl);
    const safeVkChannelUrl = sanitizeHref(studio.vkChannelUrl);

    const socialsWrap = pick("#studio-socials");
    const socialConfigs = [
      {
        title: studio.maxChannelTitle || "Канал студии в MAX",
        url: safeMaxChannelUrl,
        qr: await resolveMedia(studio.maxQrImage || ""),
        qrAlt: "QR-код канала студии в MAX",
        qrLabel: "Увеличить QR-код канала MAX"
      },
      {
        title: studio.vkChannelTitle || "Канал студии во ВКонтакте",
        url: safeVkChannelUrl,
        qr: await resolveMedia(studio.vkQrImage || ""),
        qrAlt: "QR-код канала студии во ВКонтакте",
        qrLabel: "Увеличить QR-код канала во ВКонтакте"
      }
    ].filter(item => item.url || item.qr);

    const socialNodes = socialConfigs.map(item => {
      const article = document.createElement("article");
      article.className = "social-item";

      if (item.qr) {
        const qrImg = document.createElement("img");
        qrImg.src = item.qr;
        qrImg.alt = item.qrAlt;
        qrImg.width = 96;
        qrImg.height = 96;
        qrImg.loading = "lazy";
        const safeQrHref = sanitizeHref(item.qr);
        if (safeQrHref) {
          const qrLink = document.createElement("a");
          qrLink.href = safeQrHref;
          qrLink.target = "_blank";
          qrLink.rel = "noopener";
          qrLink.setAttribute("aria-label", item.qrLabel);
          qrLink.append(qrImg);
          article.append(qrLink);
        } else {
          article.append(qrImg);
        }
      }

      const info = document.createElement("div");
      const h3 = document.createElement("h3");
      h3.textContent = item.title;
      info.append(h3);
      if (item.url) {
        const link = document.createElement("a");
        link.className = "text-link";
        link.href = item.url;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = "Перейти и подписаться";
        info.append(link);
      }
      article.append(info);
      return article;
    });
    socialsWrap.replaceChildren(...socialNodes);

    const footerTagline = pick("#footer-tagline");
    if (footerTagline) footerTagline.textContent = studio.footerTagline || "";
    const footerVk = pick("#footer-vk");
    if (footerVk) {
      footerVk.hidden = !safeVkChannelUrl;
      if (safeVkChannelUrl) footerVk.href = safeVkChannelUrl;
    }
    const footerMax = pick("#footer-max");
    if (footerMax) {
      footerMax.hidden = !safeMaxChannelUrl;
      if (safeMaxChannelUrl) footerMax.href = safeMaxChannelUrl;
    }
    const footerNote = pick("#footer-note");
    if (footerNote) footerNote.textContent = studio.footerNote || "";
  }

  function fillServiceButton(button, service) {
    button.dataset.service = service.id;
    button.setAttribute("aria-label", service.title + ", " + service.price + ". Подробнее и цены");
    button.setAttribute("aria-haspopup", "dialog");
  }

  function configurePhotoBadge(badge, photoCount, videoCount) {
    if (photoCount > 0) {
      badge.hidden = false;
      const iconUse = pick("svg use", badge);
      if (iconUse) iconUse.setAttribute("href", "#i-images");
      pick(".card-photos-label", badge).textContent = String(photoCount);
      const existingVideoIcon = pick(".card-photos-video", badge);
      if (videoCount > 0 && !existingVideoIcon) {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("class", "icon card-photos-video");
        svg.setAttribute("aria-hidden", "true");
        const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
        use.setAttribute("href", "#i-play");
        svg.append(use);
        badge.append(svg);
      } else if (videoCount === 0 && existingVideoIcon) {
        existingVideoIcon.remove();
      }
    } else if (videoCount > 0) {
      badge.hidden = false;
      const iconUse = pick("svg use", badge);
      if (iconUse) iconUse.setAttribute("href", "#i-play");
      pick(".card-photos-label", badge).textContent = "Видео";
      const existingVideoIcon = pick(".card-photos-video", badge);
      if (existingVideoIcon) existingVideoIcon.remove();
    } else {
      badge.hidden = true;
    }
  }

  async function makeCard(service) {
    const node = pick("#service-card-template").content.firstElementChild.cloneNode(true);
    const image = pick(".card-cover", node);
    const placeholder = pick(".card-placeholder", node);
    const badge = pick(".card-photos", node);

    const photos = Array.isArray(service.photos) ? service.photos : [];
    const videos = Array.isArray(service.videos) ? service.videos : [];
    const candidateSrc = photos.length > 0 ? photos[0]?.src : (videos.length > 0 ? videos[0]?.poster : "");
    const resolvedCover = await resolveMedia(candidateSrc);

    if (resolvedCover) {
      image.hidden = false;
      placeholder.hidden = true;
      image.src = resolvedCover;
      image.alt = photos.length > 0
        ? (photos[0]?.alt || service.title)
        : (videos[0]?.title || service.title);
      image.addEventListener("error", () => {
        image.hidden = true;
        image.removeAttribute("src");
        placeholder.hidden = false;
      }, { once: true });
    } else {
      image.hidden = true;
      image.removeAttribute("src");
      placeholder.hidden = false;
    }

    configurePhotoBadge(badge, photos.length, videos.length);
    pick(".card-category", node).textContent = service.category || "";
    pick("h3", node).textContent = service.title || "";
    pick(".card-caption", node).textContent = service.caption || "";
    pick(".card-price", node).textContent = service.price || "";
    fillServiceButton(pick("button", node), service);
    return node;
  }

  async function showProcedures(animate = false) {
    const token = ++catalogToken;
    const isAll = currentFilter === "all";
    const matches = isAll
      ? procedures
      : procedures.filter(service => Array.isArray(service.groups) && service.groups.includes(currentFilter));
    const visible = isAll && !allExpanded ? matches.slice(0, initialCount) : matches;

    const cards = await Promise.all(visible.map(async service => {
      const node = await makeCard(service);
      if (animate) node.classList.add("entering");
      return node;
    }));
    if (token !== catalogToken) return;

    if (cards.length) {
      grid.replaceChildren(...cards);
    } else {
      const empty = document.createElement("p");
      empty.className = "catalog-empty";
      empty.textContent = "В этом разделе пока нет доступных процедур.";
      grid.replaceChildren(empty);
    }

    const moreWrap = pick("#catalog-more");
    moreWrap.hidden = !isAll || matches.length <= initialCount;
    const moreButton = pick("#show-more");
    const showAllBase = data.catalogSection?.showAllLabel || "Показать все процедуры";
    const collapseLabel = data.catalogSection?.collapseLabel || "Свернуть каталог";
    moreButton.textContent = allExpanded
      ? collapseLabel
      : (showAllBase.includes("{count}")
        ? showAllBase.replace("{count}", String(matches.length))
        : showAllBase + " (" + matches.length + ")");
    moreButton.setAttribute("aria-expanded", String(isAll && allExpanded));
    moreButton.setAttribute("aria-controls", "service-grid");
    pick("#catalog-status").textContent = "В каталоге показано " + visible.length + " из " + matches.length + ".";
    booking.updateDock();
  }

  pick("#catalog-filters").addEventListener("click", event => {
    const button = event.target.closest("button[data-filter]");
    if (!button || currentFilter === button.dataset.filter) return;
    currentFilter = button.dataset.filter;
    allExpanded = false;
    all("[data-filter]", pick("#catalog-filters")).forEach(item => {
      item.setAttribute("aria-pressed", String(item === button));
    });
    showProcedures(true);
  });

  pick("#show-more").addEventListener("click", async () => {
    allExpanded = !allExpanded;
    await showProcedures(false);
    if (allExpanded) {
      const firstNew = grid.children[initialCount];
      const targetBtn = firstNew ? pick("button", firstNew) : null;
      if (targetBtn) targetBtn.focus();
    } else {
      const active = pick('[data-filter="all"]');
      if (active) active.focus({ preventScroll: true });
      pick("#procedures").scrollIntoView({ block: "start" });
    }
  });

  function showCourses() {
    pick("#course-list").replaceChildren(...courses.map(service => {
      const node = pick("#course-template").content.firstElementChild.cloneNode(true);
      pick("h3", node).textContent = service.title || "";
      pick(".course-label p", node).textContent = service.caption || "";
      pick(".course-price", node).textContent = service.price || "";
      fillServiceButton(pick("button", node), service);
      return node;
    }));
  }

  function selectMedia(index) {
    if (!currentGallery.length) return;
    currentPhoto = index;
    const item = currentGallery[index];
    const isVideo = item?.type === "video";

    detailVideo.pause();
    detailVideo.hidden = !isVideo;
    detailGallery.classList.toggle("showing-video", isVideo);

    if (isVideo) {
      imageArea.hidden = true;
      detailPlaceholder.hidden = true;
      illustrationLabel.hidden = true;
      if (detailVideo.getAttribute("src") !== item.src) {
        detailVideo.src = item.src;
        if (item.poster) detailVideo.poster = item.poster;
        else detailVideo.removeAttribute("poster");
        detailVideo.load();
      }
    } else if (item?.type === "photo") {
      detailVideo.hidden = true;
      imageArea.hidden = false;
      detailPlaceholder.hidden = true;
      illustrationLabel.hidden = false;
      illustrationLabel.textContent = "Материал студии";
      imageArea.src = item.src;
      imageArea.alt = item.alt || currentService?.title || "";
    }

    all("button", thumbs).forEach((button, i) => {
      button.setAttribute("aria-pressed", String(index === i));
    });
  }

  function fillGallery(galleryItems) {
    currentGallery = galleryItems;
    if (!galleryItems.length) {
      thumbs.replaceChildren();
      thumbs.hidden = true;
      detailVideo.pause();
      detailVideo.hidden = true;
      detailVideo.removeAttribute("src");
      detailVideo.removeAttribute("poster");
      imageArea.hidden = true;
      imageArea.removeAttribute("src");
      imageArea.alt = "";
      illustrationLabel.hidden = true;
      detailGallery.classList.remove("showing-video");
      detailPlaceholder.hidden = false;
      return;
    }

    detailPlaceholder.hidden = true;
    let photoIdx = 0;
    let videoIdx = 0;
    const thumbButtons = galleryItems.map((item, index) => {
      const button = document.createElement("button");
      button.type = "button";
      if (item.type === "photo") {
        photoIdx += 1;
        button.setAttribute("aria-label", "Фото " + photoIdx + ". " + (item.alt || ""));
        const img = new Image();
        img.src = item.src;
        img.alt = "";
        button.append(img);
      } else {
        videoIdx += 1;
        button.className = "video-thumb";
        button.setAttribute("aria-label", item.title || ("Посмотреть видео " + videoIdx));
        if (item.poster) {
          const poster = new Image();
          poster.src = item.poster;
          poster.alt = "";
          button.append(poster);
        }
        const play = document.createElement("span");
        play.textContent = "▶";
        play.setAttribute("aria-hidden", "true");
        button.append(play);
      }
      button.addEventListener("click", () => selectMedia(index));
      return button;
    });

    thumbs.replaceChildren(...thumbButtons);
    thumbs.hidden = galleryItems.length <= 1;
    selectMedia(0);
  }

  imageArea.addEventListener("error", () => {
    if (!imageArea.hidden) {
      imageArea.hidden = true;
      imageArea.removeAttribute("src");
      illustrationLabel.hidden = true;
      detailPlaceholder.hidden = false;
    }
  });

  thumbs.addEventListener("keydown", event => {
    if ((event.key !== "ArrowRight" && event.key !== "ArrowLeft") || thumbs.children.length < 2) return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const index = (currentPhoto + direction + thumbs.children.length) % thumbs.children.length;
    selectMedia(index);
    thumbs.children[index].focus();
  });

  function selectRate(index) {
    rateIndex = index;
    detailAdd.textContent = booking.has(currentService, index) ? "Уже в заявке · выбрать ещё" : "Добавить и выбрать ещё";
  }

  function fillRates(service) {
    const rateRows = service.rates;
    const legend = document.createElement("legend");
    legend.textContent = service.rateTitle || "Стоимость";
    rates.replaceChildren(legend, ...rateRows.map(([name, price], index) => {
      const label = document.createElement("label");
      label.className = "rate";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "service-rate";
      radio.value = String(index);
      radio.checked = index === 0;
      const title = document.createElement("span");
      title.textContent = name;
      const amount = document.createElement("strong");
      amount.textContent = formatPrice(price);
      label.append(radio, title, amount);
      return label;
    }));
    selectRate(0);
  }

  rates.addEventListener("change", event => {
    if (event.target.name === "service-rate") selectRate(Number(event.target.value));
  });

  detailBook.addEventListener("click", () => {
    if (!currentService) return;
    booking.add(currentService, rateIndex);
    const opener = openerFor.get(serviceDialog);
    serviceDialog.close();
    booking.open(opener);
  });

  detailAdd.addEventListener("click", () => {
    if (!currentService) return;
    booking.add(currentService, rateIndex);
    returnToCatalog(serviceDialog);
  });

  async function openService(id, opener) {
    const service = byId.get(id);
    if (!service) return;
    const token = ++openToken;
    currentService = service;

    const rawPhotos = Array.isArray(service.photos) ? service.photos : [];
    const rawVideos = Array.isArray(service.videos) ? service.videos : [];
    const sheetPath = normalizePriceSheet(service.priceSheet);

    const [resolvedPhotos, resolvedVideos, resolvedSheet] = await Promise.all([
      Promise.all(rawPhotos.map(async photo => {
        const src = await resolveMedia(photo?.src);
        return src ? { type: "photo", src, alt: photo?.alt || service.title } : null;
      })),
      Promise.all(rawVideos.map(async video => {
        const src = await resolveMedia(video?.src);
        if (!src) return null;
        const poster = await resolveMedia(video?.poster);
        return { type: "video", src, poster, title: video?.title || "Видео процедуры" };
      })),
      resolveMedia(sheetPath)
    ]);

    if (token !== openToken) return;

    pick("#detail-category").textContent = service.category || "";
    pick("#detail-title").textContent = service.title || "";
    pick("#detail-description").textContent = service.description || "";

    const schedule = pick("#detail-schedule");
    schedule.replaceChildren(...(service.schedule || []).flatMap(([label, text]) => {
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = text;
      return [dt, dd];
    }));

    detailVideo.pause();
    detailVideo.hidden = true;
    detailVideo.removeAttribute("src");
    detailVideo.removeAttribute("poster");

    const galleryItems = [
      ...resolvedPhotos.filter(Boolean),
      ...resolvedVideos.filter(Boolean)
    ];
    fillGallery(galleryItems);
    fillRates(service);

    const notes = pick("#detail-notes");
    notes.replaceChildren(...(service.notes || []).map(note => {
      const p = document.createElement("p");
      p.textContent = note;
      return p;
    }));
    if (service.related && byId.has(service.related)) {
      const related = document.createElement("button");
      related.type = "button";
      related.dataset.service = service.related;
      related.textContent = service.relatedLabel || "Подробнее о дополнении";
      if (notes.lastElementChild) {
        notes.lastElementChild.append(" ", related);
      } else {
        const p = document.createElement("p");
        p.append(related);
        notes.append(p);
      }
    }

    const originalPrice = pick("#original-price");
    const safeSheetHref = sanitizeHref(resolvedSheet);
    if (safeSheetHref) {
      originalPrice.hidden = false;
      originalPrice.href = safeSheetHref;
    } else {
      originalPrice.hidden = true;
      originalPrice.removeAttribute("href");
    }

    showDialog(serviceDialog, opener, pick("#detail-title"));
    pick(".detail-content").scrollTop = 0;
    pick(".detail-layout").scrollTop = 0;
  }

  document.addEventListener("click", event => {
    const serviceOpener = event.target.closest("[data-service]");
    if (serviceOpener) {
      openService(serviceOpener.dataset.service, serviceOpener);
      return;
    }
    const bookOpener = event.target.closest("[data-book]");
    if (bookOpener) {
      booking.open(bookOpener);
    }
  });

  function formatMediaSummary(photoCount, videoCount, hasPriceSheet) {
    const parts = [];
    if (photoCount > 0) parts.push(photoCount + " фото");
    if (videoCount > 0) parts.push(videoCount + " видео");
    if (hasPriceSheet) parts.push("прайс-лист студии");
    if (!parts.length) return "Скоро появятся фотографии";
    return "Материалы студии: " + parts.join(", ");
  }

  function addCreditRow(title, summary) {
    const row = document.createElement("div");
    row.className = "credit-row";
    const label = document.createElement("span");
    label.textContent = title;
    const meta = document.createElement("p");
    meta.className = "credit-row-meta";
    meta.textContent = summary;
    row.append(label, meta);
    return row;
  }

  pick("#open-credits").addEventListener("click", event => {
    const noticeEl = pick("#credits-notice");
    noticeEl.textContent = data.studio?.mediaNotice || "На сайте используются только собственные фото- и видеоматериалы студии.";
    const list = pick("#credit-list");
    const rows = [
      addCreditRow(
        "Слайды на главной",
        heroSlides.length ? "Фотографии студии: " + heroSlides.length : "Скоро появятся фотографии"
      ),
      ...visibleServices.map(service => addCreditRow(
        service.title,
        formatMediaSummary(
          Array.isArray(service.photos) ? service.photos.length : 0,
          Array.isArray(service.videos) ? service.videos.length : 0,
          Boolean(service.priceSheet)
        )
      ))
    ];
    list.replaceChildren(...rows);
    showDialog(creditsDialog, event.currentTarget, pick("#credits-title"));
  });

  const legalDialog = pick("#legal-dialog");
  pick("#open-legal")?.addEventListener("click", event => {
    if (legalDialog) showDialog(legalDialog, event.currentTarget, pick("#legal-title"));
  });

  const cookieBanner = pick("#cookie-banner");
  const COOKIE_CONSENT_KEY = "yu-l.cookie-consent.v1";
  let hasConsent = false;
  try { hasConsent = localStorage.getItem(COOKIE_CONSENT_KEY) === "1"; } catch {}
  if (cookieBanner && !hasConsent) {
    cookieBanner.hidden = false;
  }
  pick("#cookie-accept")?.addEventListener("click", () => {
    try { localStorage.setItem(COOKIE_CONSENT_KEY, "1"); } catch {}
    if (cookieBanner) cookieBanner.hidden = true;
  });
  pick("#cookie-more")?.addEventListener("click", event => {
    if (legalDialog) showDialog(legalDialog, event.currentTarget, pick("#legal-title"));
  });

  all("dialog").forEach(dialog => {
    pick(".dialog-close", dialog).addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", event => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (
        event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom
      ) {
        dialog.close();
      }
    });
    dialog.addEventListener("close", () => {
      if (dialog === serviceDialog) detailVideo.pause();
      if (pick("dialog[open]")) return;
      document.body.classList.remove("modal-open");
      const previous = openerFor.get(dialog);
      if (previous?.isConnected && previous.getClientRects().length) {
        previous.focus({ preventScroll: true });
      } else {
        pick(".header-book").focus({ preventScroll: true });
      }
    });
  });

  const nav = pick("#main-nav");
  const menu = pick(".menu-toggle");
  function setMenu(open) {
    nav.classList.toggle("is-open", open);
    menu.setAttribute("aria-expanded", String(open));
    menu.setAttribute("aria-label", open ? "Закрыть меню" : "Открыть меню");
    pick("use", menu).setAttribute("href", open ? "#i-close" : "#i-menu");
  }
  menu.addEventListener("click", () => setMenu(menu.getAttribute("aria-expanded") !== "true"));
  nav.addEventListener("click", () => setMenu(false));
  document.addEventListener("click", event => {
    if (!event.target.closest(".site-header")) setMenu(false);
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && nav.classList.contains("is-open")) {
      setMenu(false);
      menu.focus();
    }
  });
  window.matchMedia("(max-width: 59rem)").addEventListener("change", () => setMenu(false));

  renderMetaAndHeader();
  renderIntroOffer();
  renderCatalogChrome();
  renderDiscounts();
  showCourses();
  await Promise.all([
    renderHero(),
    renderCoursesSection(),
    renderStudioAndFooter(),
    showProcedures(false)
  ]);
  booking.updateDock();
})();
