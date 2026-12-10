function createBooking(services, formatPrice, showDialog, returnToCatalog, getStudioConfig) {
  "use strict";
  const dialog = document.getElementById("booking-dialog");
  const items = document.getElementById("booking-items");
  const total = document.getElementById("booking-total");
  const message = document.getElementById("booking-message");
  const copyStatus = document.getElementById("copy-status");
  const storageKey = "yu-l.booking.v1";
  const selection = new Map();

  function sanitizeHref(rawUrl) {
    if (typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed || /[\x00-\x1f\x7f\\]/.test(trimmed)) return "";
    if (trimmed.startsWith("assets/") && !trimmed.startsWith("assets//")) {
      const segs = trimmed.split(/[?#]/)[0].split("/");
      if (!segs.some(seg => !seg || seg === "." || seg === ".." || seg.endsWith(".") || seg.endsWith(" "))) {
        return trimmed;
      }
      return "";
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return trimmed;
    } catch {
      return "";
    }
    return "";
  }

  // Процедуры с allowMultipleRates позволяют выбирать сразу несколько зон или вариантов.
  function keyFor(id, index) {
    const service = services.get(id);
    return service?.allowMultipleRates ? id + "/" + index : id;
  }

  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || "[]");
    if (Array.isArray(saved)) {
      for (const row of saved) {
        if (!row || !Number.isInteger(row.index) || !services.get(row.id)?.rates?.[row.index]) continue;
        selection.set(keyFor(row.id, row.index), { id: row.id, index: row.index });
      }
    }
  } catch { /* Выбор остаётся доступен и при отключённом хранилище браузера. */ }

  function updateDock() {
    document.getElementById("booking-dock").hidden = selection.size === 0;
    document.getElementById("selection-count").textContent = String(selection.size);
    document.body.classList.toggle("has-selection", selection.size > 0);
    const ids = new Set(Array.from(selection.values(), row => row.id));
    document.querySelectorAll(".card-hit[data-service]").forEach(button => {
      button.closest("article")?.classList.toggle("in-booking", ids.has(button.dataset.service));
    });
  }

  function persist() {
    try { sessionStorage.setItem(storageKey, JSON.stringify(Array.from(selection.values()))); }
    catch { /* В этом случае выбор хранится до перезагрузки. */ }
    updateDock();
  }

  function add(service, index) {
    if (!service?.rates?.[index]) return;
    selection.set(keyFor(service.id, index), { id: service.id, index });
    persist();
  }

  function has(service, index) {
    return selection.get(keyFor(service.id, index))?.index === index;
  }

  function render() {
    const studio = typeof getStudioConfig === "function" ? (getStudioConfig() || {}) : {};
    const studioTitleEm = (studio.aboutTitleEm || "«Ю-ль»").trim();
    const whatsappPhone = String(studio.whatsappPhone || "79610543963").replace(/\D/g, "");
    const maxPersonalUrl = sanitizeHref(studio.maxPersonalUrl || "");

    let minimum = 0;
    let maximum = 0;
    let hasUnpriced = false;
    const lines = [];
    const rows = [];
    for (const [key, entry] of selection) {
      const service = services.get(entry.id);
      if (!service || !service.rates?.[entry.index]) continue;
      const [variant, amount] = service.rates[entry.index];
      hasUnpriced ||= amount === null;
      const [low, high] = Array.isArray(amount) ? amount : [amount || 0, amount || 0];
      minimum += low;
      maximum += high;
      const price = formatPrice(amount);
      lines.push("• " + service.title + " — " + variant + ", " + price);

      const li = document.createElement("li");
      const text = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = service.title;
      const description = document.createElement("span");
      description.textContent = variant + " · " + price;
      text.append(title, description);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "remove-item";
      remove.textContent = "Убрать";
      remove.dataset.remove = key;
      remove.setAttribute("aria-label", "Убрать из заявки «" + service.title + "», " + variant);
      li.append(text, remove);
      rows.push(li);
    }
    items.replaceChildren(...rows);
    const hasItems = rows.length > 0;
    total.hidden = !hasItems;
    const totalPrice = formatPrice(minimum === maximum ? minimum : [minimum, maximum]) + (hasUnpriced ? " + услуги по запросу" : "");
    total.querySelector("strong").textContent = totalPrice;
    document.getElementById("booking-intro").textContent = hasItems
      ? "Администратор студии подтвердит время и подходящую скидку в переписке."
      : "Свяжитесь со студией или сначала выберите процедуры из каталога.";
    document.getElementById("choose-more").textContent = hasItems ? "Добавить ещё процедуры" : "Выбрать процедуры";
    message.value = hasItems
      ? ["Здравствуйте! Хочу записаться на процедуры.", ...lines, "Сумма по прайсу — " + totalPrice + ".", "Подскажите, пожалуйста, свободное время."].join("\n")
      : "Здравствуйте! Хочу записаться в студию " + studioTitleEm + ". Подскажите, пожалуйста, свободное время.";

    const whatsappLink = document.getElementById("send-whatsapp");
    if (whatsappPhone) {
      whatsappLink.hidden = false;
      whatsappLink.href = "https://wa.me/" + whatsappPhone + "?text=" + encodeURIComponent(message.value);
    } else {
      whatsappLink.hidden = true;
    }

    const maxLink = document.getElementById("send-max");
    if (maxPersonalUrl) {
      maxLink.hidden = false;
      maxLink.href = maxPersonalUrl;
    } else {
      maxLink.hidden = true;
    }

    copyStatus.textContent = "";
  }

  function open(opener) {
    render();
    document.getElementById("message-details").open = false;
    dialog.querySelector(".booking-content").scrollTop = 0;
    showDialog(dialog, opener, document.getElementById("booking-title"));
  }

  items.addEventListener("click", event => {
    const button = event.target.closest("button[data-remove]");
    if (!button) return;
    const position = Array.from(items.children).indexOf(button.closest("li"));
    selection.delete(button.dataset.remove);
    persist();
    render();
    const remaining = items.querySelectorAll("button");
    (remaining[Math.min(position, remaining.length - 1)] || document.getElementById("choose-more")).focus();
  });

  document.getElementById("choose-more").addEventListener("click", () => returnToCatalog(dialog));

  document.getElementById("copy-request").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(message.value);
      copyStatus.textContent = "Текст скопирован.";
    } catch {
      document.getElementById("message-details").open = true;
      message.focus();
      message.select();
      let copied = false;
      try { copied = document.execCommand("copy"); } catch { /* Доступно ручное копирование. */ }
      copyStatus.textContent = copied ? "Текст скопирован." : "Текст выделен. Скопируйте его для отправки.";
    }
  });

  return { add, has, open, updateDock };
}
