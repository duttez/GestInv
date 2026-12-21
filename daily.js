/**
 * Módulo de Pedido Diario.
 * Carga los artículos marcados con inventarioDiario === true en el catálogo maestro
 * (vía getDailyInventoryItems() de catalog.js) y los combina con las personalizaciones
 * y conteos guardados en localStorage (vía storage.js).
 * Permite contar exclusivamente Cajas y Unidades, gestionar la lista desde la propia app
 * y exportar el resultado a Excel (.xlsx), dejando preparada la estructura para PDF y
 * el modal de revisión previa de la Fase 4.
 */

let dailyStatusFilter = "all";
let dailyAddTab = "catalog";
let pendingDailyExportFormat = "excel";

// ==========================================
// 1. CONSTRUCCIÓN DE LISTA Y ESTADO DIARIO
// ==========================================

/**
 * Construye la lista efectiva de artículos del Pedido Diario combinando:
 * - Artículos del catálogo con inventarioDiario === true.
 * - Flags personalizados (activaciones/desactivaciones desde localStorage).
 * - Ediciones de nombre (overrides sin tocar catalog.json).
 * - Artículos añadidos manualmente.
 * @returns {Array<{code: string, nombre: string, originalName: string, ubicacion: string, isCustom: boolean, isEdited: boolean, inCatalog: boolean, cajas: number, unidades: number}>}
 */
function getOwnDictValue(obj, key) {
  if (
    !obj ||
    typeof obj !== "object" ||
    typeof key !== "string" ||
    !key ||
    key === "__proto__" ||
    key === "constructor" ||
    key === "prototype"
  ) {
    return undefined;
  }
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function getDailyItems() {
  const catalog = typeof getCatalog === "function" ? getCatalog() : {};
  const baseDaily =
    typeof getDailyInventoryItems === "function"
      ? getDailyInventoryItems()
      : [];
  const custom = loadDailyCustomizations();
  const counts = loadDailyCounts();

  const itemsMap = new Map();

  // 1) Base desde catalog.json (inventarioDiario === true), respetando desactivaciones locales.
  baseDaily.forEach((entry) => {
    if (getOwnDictValue(custom.flags, entry.code) === false) return;
    const baseName = (entry.nombre || "").trim();
    const overrideName = getOwnDictValue(custom.overrides, entry.code)?.nombre;
    const hasOverride =
      typeof overrideName === "string" &&
      overrideName.trim() !== "" &&
      overrideName.trim() !== baseName;
    const displayName = hasOverride
      ? overrideName.trim()
      : baseName || `Artículo ${entry.code}`;
    const c = getOwnDictValue(counts, entry.code) || {};

    itemsMap.set(entry.code, {
      code: entry.code,
      nombre: displayName,
      originalName: baseName,
      ubicacion: entry.ubicacion || "",
      isCustom: false,
      isEdited: hasOverride,
      inCatalog: true,
      cajas: parseDailyNumber(c.cajas),
      unidades: parseDailyNumber(c.unidades),
    });
  });

  // 2) Artículos del catálogo activados manualmente por el usuario (flag === true).
  Object.entries(custom.flags).forEach(([code, enabled]) => {
    if (enabled !== true || itemsMap.has(code)) return;
    const entry = getOwnDictValue(catalog, code);
    if (!entry) return;
    const baseName = (entry.nombre || "").trim();
    const overrideName = getOwnDictValue(custom.overrides, code)?.nombre;
    const hasOverride =
      typeof overrideName === "string" &&
      overrideName.trim() !== "" &&
      overrideName.trim() !== baseName;
    const displayName = hasOverride
      ? overrideName.trim()
      : baseName || `Artículo ${code}`;
    const c = getOwnDictValue(counts, code) || {};

    itemsMap.set(code, {
      code,
      nombre: displayName,
      originalName: baseName,
      ubicacion: entry.ubicacion || "",
      isCustom: false,
      isEdited: hasOverride,
      inCatalog: true,
      cajas: parseDailyNumber(c.cajas),
      unidades: parseDailyNumber(c.unidades),
    });
  });

  // 3) Altas manuales creadas desde Pedido Diario (no existentes en catalog.json).
  custom.customItems.forEach((entry) => {
    if (!entry || !entry.code || itemsMap.has(entry.code)) return;
    if (getOwnDictValue(custom.flags, entry.code) === false) return;
    const c = getOwnDictValue(counts, entry.code) || {};

    itemsMap.set(entry.code, {
      code: entry.code,
      nombre: (entry.nombre || entry.code).trim(),
      originalName: "",
      ubicacion: entry.ubicacion || "",
      isCustom: true,
      isEdited: false,
      inCatalog: false,
      cajas: parseDailyNumber(c.cajas),
      unidades: parseDailyNumber(c.unidades),
    });
  });

  return Array.from(itemsMap.values()).sort((a, b) =>
    a.nombre.localeCompare(b.nombre, "es", { sensitivity: "base" }),
  );
}

/**
 * Obtiene un artículo concreto del Pedido Diario actual por su código.
 * @param {string} code Código del artículo.
 * @returns {Object|undefined} Artículo encontrado o undefined.
 */
function findDailyItem(code) {
  return getDailyItems().find((item) => item.code === code);
}

const DAILY_NUMBER_RE = /^\d{1,9}$/;

/**
 * Normaliza un valor de conteo diario a entero no negativo (1-9 dígitos) o null si está vacío o no es válido.
 * @param {*} raw Valor crudo del input o del almacenamiento.
 * @returns {number|null} Entero >= 0 (incluido 0) o null si está vacío/no numérico.
 */
function parseDailyNumber(raw) {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 0 && raw <= 999999999 ? raw : null;
  }
  const trimmed = String(raw).trim();
  if (!DAILY_NUMBER_RE.test(trimmed)) return null;
  return Number(trimmed);
}

/**
 * Escapa un código para insertarlo de forma segura dentro de atributos HTML/IDs.
 * @param {string} code Código de artículo.
 * @returns {string} Identificador DOM seguro.
 */
function toDailyDomId(code) {
  return String(code).replace(/[^a-zA-Z0-9_-]/g, "_");
}

/**
 * Determina el estado de conteo de un artículo diario para las pestañas y el borde de tarjeta.
 * Igual que en Inventario Mensual, solo es "done" cuando ambos campos (Cajas y Unidades)
 * tienen un valor numérico introducido (incluido 0). Si falta alguno o ambos, sigue pendiente.
 * @param {{cajas: number|null, unidades: number|null}} item Artículo diario.
 * @returns {"done"|"partial"|"pending"} Estado de conteo del artículo.
 */
function getDailyItemStatus(item) {
  const hasCajas = item.cajas !== null && item.cajas !== undefined;
  const hasUnidades = item.unidades !== null && item.unidades !== undefined;
  if (hasCajas && hasUnidades) return "done";
  if (hasCajas || hasUnidades) return "partial";
  return "pending";
}

/**
 * Cambia la pestaña de filtro activa en Pedido Diario y refresca el listado.
 * @param {"all"|"pending"|"done"} filter Filtro seleccionado.
 */
function setDailyStatusFilter(filter) {
  dailyStatusFilter = filter;
  document.querySelectorAll(".tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.filter === filter);
  });
  renderDailyProducts();
}

/**
 * Devuelve la pestaña de filtro actual del Pedido Diario.
 * @returns {"all"|"pending"|"done"} Filtro activo.
 */
function getDailyStatusFilter() {
  return dailyStatusFilter;
}

/**
 * Actualiza los contadores de las pestañas Todos / Pendientes / Contados en modo Diario.
 * Los artículos parciales (solo Cajas o solo Unidades rellenos) cuentan como Pendientes.
 */
function updateDailyCounters() {
  const items = getDailyItems();
  let pending = 0;
  let done = 0;
  items.forEach((item) => {
    if (getDailyItemStatus(item) === "done") done++;
    else pending++;
  });
  document.getElementById("countAll").textContent = items.length;
  document.getElementById("countPending").textContent = pending;
  document.getElementById("countDone").textContent = done;
}

// ==========================================
// 2. RENDERIZADO DE TARJETAS Y CONTEO RÁPIDO
// ==========================================

/**
 * Genera el texto y clases CSS de la etiqueta resumen de un artículo diario.
 * @param {{cajas: number|null, unidades: number|null}} item Artículo diario.
 * @returns {{text: string, cls: string}}
 */
function getDailyBadgeInfo(item) {
  const status = getDailyItemStatus(item);
  const cText = item.cajas !== null && item.cajas !== undefined ? item.cajas : "-";
  const uText =
    item.unidades !== null && item.unidades !== undefined ? item.unidades : "-";

  if (status === "done") {
    return {
      text: `${cText} cj · ${uText} ud`,
      cls: "badge ok",
    };
  }
  if (status === "partial") {
    return {
      text: `${cText} cj · ${uText} ud`,
      cls: "badge partial",
    };
  }
  return {
    text: "- cj · - ud",
    cls: "badge",
  };
}

/**
 * Renderiza el listado completo de artículos del Pedido Diario aplicando el buscador
 * y la pestaña de estado activa.
 */
function renderDailyProducts() {
  const container = document.getElementById("appContent");
  const searchEl = document.getElementById("searchInput");
  const query = searchEl ? searchEl.value.toLowerCase().trim() : "";

  const allItems = getDailyItems();
  const filtered = allItems.filter((item) => {
    const st = getDailyItemStatus(item);
    if (dailyStatusFilter === "pending" && st === "done") return false;
    if (dailyStatusFilter === "done" && st !== "done") return false;
    if (query) {
      const matchName = item.nombre.toLowerCase().includes(query);
      const matchCode = item.code.toLowerCase().includes(query);
      const matchLoc = item.ubicacion.toLowerCase().includes(query);
      if (!matchName && !matchCode && !matchLoc) return false;
    }
    return true;
  });

  const toolbarHtml = `
    <div class="daily-toolbar">
      <span class="daily-summary">${allItems.length} ${allItems.length === 1 ? "artículo" : "artículos"} en Conteo Diario</span>
      <div class="daily-toolbar-actions">
        <button type="button" class="btn btn-outline btn-sm" onclick="clearDailyCounts()">🧹 Limpiar conteo</button>
      </div>
    </div>
  `;

  if (filtered.length === 0) {
    const emptyMsg =
      allItems.length === 0
        ? "No hay artículos en el Conteo Diario. Pulsa ➕ Añadir para incluir productos del catálogo o crear uno nuevo."
        : "No hay artículos que coincidan con el filtro actual.";
    container.innerHTML = `${toolbarHtml}<div class="empty-state"><p>${emptyMsg}</p></div>`;
    updateQuickBarVisibility();
    return;
  }

  const cardsHtml = filtered
    .map((item) => {
      const domId = toDailyDomId(item.code);
      const safeCodeAttr = escapeHtml(item.code);
      const status = getDailyItemStatus(item);
      const cardStatusClass =
        status === "done"
          ? "completed"
          : status === "partial"
            ? "partial"
            : "pending";
      const cajasVal =
        item.cajas !== null && item.cajas !== undefined ? item.cajas : "";
      const unidadesVal =
        item.unidades !== null && item.unidades !== undefined
          ? item.unidades
          : "";
      const badge = getDailyBadgeInfo(item);
      const originPill = item.isCustom
        ? `<span class="loc-pill unassigned">Manual</span>`
        : item.isEdited
          ? `<span class="loc-pill unassigned">Editado</span>`
          : "";
      const locPill = item.ubicacion
        ? `<span class="loc-pill">📍 ${escapeHtml(item.ubicacion)}</span>`
        : "";
      const removeLabel = item.isCustom ? "🗑️ Eliminar" : "🚫 Quitar";
      const removeTitle = item.isCustom
        ? "Eliminar este artículo manual del Conteo Diario"
        : "Desactivar este artículo en Conteo Diario (no se borra del catálogo)";

      return `
      <div class="product-card daily-card ${cardStatusClass}" id="daily_card_${domId}">
        <div class="daily-card-header">
          <div class="prod-title-block">
            <div class="prod-name">${escapeHtml(item.nombre)}</div>
            <div class="prod-meta">
              <span>Cód.: <strong>${escapeHtml(item.code)}</strong></span>
              ${locPill}
              ${originPill}
            </div>
          </div>
          <span class="${badge.cls}" id="daily_badge_${domId}">${badge.text}</span>
        </div>

        <div class="daily-counts-row">
          <div class="unit-field">
            <label for="daily_cajas_${domId}">Cajas</label>
            <div class="daily-stepper">
              <button type="button" class="daily-step-btn neg" data-daily-code="${safeCodeAttr}" onclick="stepDailyCount(this.dataset.dailyCode, 'cajas', -1)" aria-label="Restar 1 caja de ${escapeHtml(item.nombre)}">−</button>
              <input
                type="number"
                id="daily_cajas_${domId}"
                inputmode="numeric"
                min="0"
                step="1"
                placeholder="-"
                value="${cajasVal}"
                data-daily-code="${safeCodeAttr}"
                data-daily-field="cajas"
                oninput="updateDailyCount(this.dataset.dailyCode, 'cajas', this.value, true)"
                onchange="updateDailyCount(this.dataset.dailyCode, 'cajas', this.value, false)"
              />
              <button type="button" class="daily-step-btn pos" data-daily-code="${safeCodeAttr}" onclick="stepDailyCount(this.dataset.dailyCode, 'cajas', 1)" aria-label="Sumar 1 caja de ${escapeHtml(item.nombre)}">+</button>
            </div>
          </div>

          <div class="unit-field">
            <label for="daily_unidades_${domId}">Unidades</label>
            <div class="daily-stepper">
              <button type="button" class="daily-step-btn neg" data-daily-code="${safeCodeAttr}" onclick="stepDailyCount(this.dataset.dailyCode, 'unidades', -1)" aria-label="Restar 1 unidad de ${escapeHtml(item.nombre)}">−</button>
              <input
                type="number"
                id="daily_unidades_${domId}"
                inputmode="numeric"
                min="0"
                step="1"
                placeholder="-"
                value="${unidadesVal}"
                data-daily-code="${safeCodeAttr}"
                data-daily-field="unidades"
                oninput="updateDailyCount(this.dataset.dailyCode, 'unidades', this.value, true)"
                onchange="updateDailyCount(this.dataset.dailyCode, 'unidades', this.value, false)"
              />
              <button type="button" class="daily-step-btn pos" data-daily-code="${safeCodeAttr}" onclick="stepDailyCount(this.dataset.dailyCode, 'unidades', 1)" aria-label="Sumar 1 unidad de ${escapeHtml(item.nombre)}">+</button>
            </div>
          </div>
        </div>

        <div class="card-actions">
          <button type="button" class="btn btn-outline btn-sm" data-daily-code="${safeCodeAttr}" onclick="openDailyEditModal(this.dataset.dailyCode)">✏️ Editar</button>
          <button type="button" class="btn btn-outline btn-sm" data-daily-code="${safeCodeAttr}" onclick="removeDailyItem(this.dataset.dailyCode)" title="${removeTitle}">${removeLabel}</button>
        </div>
      </div>
      `;
    })
    .join("");

  container.innerHTML = toolbarHtml + cardsHtml;
  updateQuickBarVisibility();
}

/**
 * Suma o resta una unidad/caja al campo indicado de un artículo diario y actualiza la tarjeta en sitio.
 * Si el campo estaba vacío (null), parte desde 0 sin rellenar el otro campo.
 * @param {string} code Código del artículo.
 * @param {"cajas"|"unidades"} field Campo a modificar.
 * @param {number} delta Incremento (ej. -1 o +1).
 */
function stepDailyCount(code, field, delta) {
  const counts = loadDailyCounts();
  const current = getOwnDictValue(counts, code) || { cajas: null, unidades: null };
  const parsedCurrent = parseDailyNumber(current[field]);
  const baseVal = parsedCurrent !== null ? parsedCurrent : 0;
  const nextVal = Math.max(0, baseVal + delta);
  const domId = toDailyDomId(code);
  const input = document.getElementById(`daily_${field}_${domId}`);
  if (input) {
    input.value = String(nextVal);
  }
  updateDailyCount(code, field, nextVal, true);
}

/**
 * Actualiza Cajas o Unidades de un artículo diario en storage.js.
 * Admite valores vacíos (null) y 0 explícito. Cuando silent es true (durante oninput),
 * evita re-renderizar todo el listado para mantener el foco y el teclado móvil abiertos.
 * @param {string} code Código del artículo.
 * @param {"cajas"|"unidades"} field Campo modificado.
 * @param {string|number|null} rawVal Valor introducido.
 * @param {boolean} [silent=false] Si es true, solo actualiza la tarjeta actual en el DOM.
 */
function updateDailyCount(code, field, rawVal, silent = false) {
  const counts = loadDailyCounts();
  const current = getOwnDictValue(counts, code) || { cajas: null, unidades: null };
  const parsed = parseDailyNumber(rawVal);

  const nextCajas = field === "cajas" ? parsed : parseDailyNumber(current.cajas);
  const nextUnidades =
    field === "unidades" ? parsed : parseDailyNumber(current.unidades);

  setDailyItemCount(code, nextCajas, nextUnidades);
  updateDailyCounters();

  if (!silent) {
    const domId = toDailyDomId(code);
    const input = document.getElementById(`daily_${field}_${domId}`);
    if (input) input.value = parsed !== null ? String(parsed) : "";
    if (dailyStatusFilter !== "all") {
      renderDailyProducts();
      return;
    }
  }

  const domId = toDailyDomId(code);
  const card = document.getElementById(`daily_card_${domId}`);
  const badgeEl = document.getElementById(`daily_badge_${domId}`);
  const updated = { cajas: nextCajas, unidades: nextUnidades };
  const status = getDailyItemStatus(updated);
  const badge = getDailyBadgeInfo(updated);

  if (card) {
    card.classList.toggle("completed", status === "done");
    card.classList.toggle("partial", status === "partial");
    card.classList.toggle("pending", status === "pending");
  }
  if (badgeEl) {
    badgeEl.textContent = badge.text;
    badgeEl.className = badge.cls;
  }
}

/**
 * Vacía las Cajas y Unidades (null / "") de todos los artículos del Pedido Diario tras confirmación,
 * mostrándolos nuevamente como pendientes con placeholder "-" sin borrar la lista de productos.
 */
function clearDailyCounts() {
  const items = getDailyItems();
  if (!items.length) {
    showToast("No hay artículos en el Conteo Diario para limpiar.", 3000);
    return;
  }
  if (
    !confirm(
      "¿Seguro que quieres vaciar los conteos (Cajas y Unidades) de todos los artículos del Conteo Diario? La lista de productos no se borrará.",
    )
  ) {
    return;
  }
  resetAllDailyCounts(items.map((i) => i.code));
  updateDailyCounters();
  renderDailyProducts();
  showToast("Conteo diario limpiado.", 3000);
}

// ==========================================
// 3. GESTIÓN DE LA LISTA (AÑADIR / EDITAR / QUITAR)
// ==========================================

/**
 * Abre el modal para añadir un artículo al Pedido Diario (desde catálogo o nuevo manual).
 */
function openDailyAddModal() {
  dailyAddTab = "catalog";
  const searchInput = document.getElementById("dailyCatalogSearch");
  if (searchInput) searchInput.value = "";
  const codeInput = document.getElementById("dailyNewCode");
  const nameInput = document.getElementById("dailyNewName");
  if (codeInput) codeInput.value = "";
  if (nameInput) nameInput.value = "";

  switchDailyAddTab("catalog");
  document.getElementById("dailyAddModal").classList.add("show");
}

/**
 * Cierra el modal de añadir artículos al Pedido Diario.
 */
function closeDailyAddModal() {
  document.getElementById("dailyAddModal").classList.remove("show");
}

/**
 * Alterna entre la pestaña de selección desde catálogo y la de alta manual.
 * @param {"catalog"|"custom"} tab Pestaña a mostrar.
 */
function switchDailyAddTab(tab) {
  dailyAddTab = tab;
  document
    .querySelectorAll("[data-daily-add-tab]")
    .forEach((el) =>
      el.classList.toggle("active", el.dataset.dailyAddTab === tab),
    );
  const catalogPane = document.getElementById("dailyAddCatalogPane");
  const customPane = document.getElementById("dailyAddCustomPane");
  if (catalogPane) {
    catalogPane.style.display = tab === "catalog" ? "block" : "none";
  }
  if (customPane) {
    customPane.style.display = tab === "custom" ? "block" : "none";
  }
  if (tab === "catalog") {
    renderDailyCatalogPicker();
  }
}

/**
 * Renderiza la lista filtrable de artículos del catálogo que aún no están en Pedido Diario.
 */
function renderDailyCatalogPicker() {
  const listEl = document.getElementById("dailyCatalogList");
  if (!listEl) return;

  const queryEl = document.getElementById("dailyCatalogSearch");
  const query = queryEl ? queryEl.value.toLowerCase().trim() : "";

  const catalog = typeof getCatalog === "function" ? getCatalog() : {};
  const activeCodes = new Set(getDailyItems().map((i) => i.code));

  const candidates = Object.entries(catalog)
    .filter(([code]) => !activeCodes.has(code))
    .map(([code, entry]) => ({
      code,
      nombre: (entry?.nombre || "").trim() || `Artículo ${code}`,
      ubicacion: entry?.ubicacion || "",
      baseDaily: entry?.inventarioDiario === true,
    }))
    .filter((item) => {
      if (!query) return true;
      return (
        item.nombre.toLowerCase().includes(query) ||
        item.code.toLowerCase().includes(query) ||
        item.ubicacion.toLowerCase().includes(query)
      );
    })
    .sort((a, b) =>
      a.nombre.localeCompare(b.nombre, "es", { sensitivity: "base" }),
    );

  if (!candidates.length) {
    listEl.innerHTML =
      '<div class="daily-picker-empty">No se encontraron artículos disponibles en el catálogo.</div>';
    return;
  }

  const maxVisible = 60;
  const visible = candidates.slice(0, maxVisible);
  const rowsHtml = visible
    .map((item) => {
      const safeCode = escapeHtml(item.code);
      const baseBadge = item.baseDaily
        ? '<span class="loc-pill">Base diaria</span>'
        : "";
      const locText = item.ubicacion
        ? ` · ${escapeHtml(item.ubicacion)}`
        : "";
      return `
      <div class="daily-picker-item">
        <div class="daily-picker-info">
          <strong>${escapeHtml(item.nombre)}</strong>
          <span>Cód.: ${safeCode}${locText} ${baseBadge}</span>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-daily-code="${safeCode}" onclick="activateCatalogItemInDaily(this.dataset.dailyCode)">➕ Añadir</button>
      </div>
      `;
    })
    .join("");

  const hintHtml =
    candidates.length > maxVisible
      ? `<div class="daily-picker-empty">Mostrando ${maxVisible} de ${candidates.length}. Afina tu búsqueda para ver más.</div>`
      : "";

  listEl.innerHTML = rowsHtml + hintHtml;
}

/**
 * Activa un artículo existente del catálogo para mostrarlo en el Pedido Diario.
 * Persiste el flag en localStorage sin modificar catalog.json.
 * @param {string} code Código del artículo del catálogo.
 */
function activateCatalogItemInDaily(code) {
  const catalog = typeof getCatalog === "function" ? getCatalog() : {};
  const entry = getOwnDictValue(catalog, code);
  if (!entry) return;

  const custom = loadDailyCustomizations();
  if (entry.inventarioDiario === true) {
    if (Object.prototype.hasOwnProperty.call(custom.flags, code)) {
      delete custom.flags[code];
    }
  } else {
    custom.flags[code] = true;
  }
  saveDailyCustomizations(custom);

  updateDailyCounters();
  renderDailyProducts();
  renderDailyCatalogPicker();

  const label = (entry.nombre || code).trim();
  showToast(`✅ "${label}" añadido al Conteo Diario.`, 3000);
}

/**
 * Procesa el formulario de alta manual de un nuevo artículo para el Pedido Diario.
 * Si el código coincide con un artículo del catálogo, ofrece activarlo en lugar de duplicarlo.
 * @param {SubmitEvent} e Evento de envío del formulario.
 */
function saveDailyNewItem(e) {
  e.preventDefault();
  const codeRaw = document.getElementById("dailyNewCode").value.trim();
  const nameRaw = document.getElementById("dailyNewName").value.trim();

  if (!nameRaw) {
    alert("Introduce el nombre del artículo.");
    return;
  }

  if (
    codeRaw &&
    (typeof hasInvalidFirestoreKeyChars === "function"
      ? hasInvalidFirestoreKeyChars(codeRaw)
      : /[./*[\]~]/.test(codeRaw))
  ) {
    showToast(
      "⚠️ Código no válido: no puede contener los caracteres . / * [ ] ~",
      4500,
    );
    return;
  }

  const catalog = typeof getCatalog === "function" ? getCatalog() : {};
  if (codeRaw && getOwnDictValue(catalog, codeRaw)) {
    const existingName = (getOwnDictValue(catalog, codeRaw)?.nombre || codeRaw).trim();
    if (
      confirm(
        `El código "${codeRaw}" ya existe en el catálogo (${existingName}). ¿Quieres añadir ese artículo existente al Conteo Diario?`,
      )
    ) {
      activateCatalogItemInDaily(codeRaw);
      closeDailyAddModal();
    }
    return;
  }

  const finalCode =
    codeRaw ||
    (typeof generateUniqueId === "function"
      ? generateUniqueId("MAN")
      : `MAN_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
  if (
    typeof isValidFirestoreDailyKey === "function"
      ? !isValidFirestoreDailyKey(finalCode)
      : finalCode === "__proto__" ||
        finalCode === "constructor" ||
        finalCode === "prototype" ||
        /[./*[\]~]/.test(finalCode) ||
        /^__.*__$/.test(finalCode)
  ) {
    showToast(
      "⚠️ Código no permitido: evita palabras reservadas o los caracteres . / * [ ] ~",
      4500,
    );
    return;
  }
  const custom = loadDailyCustomizations();

  if (findDailyItem(finalCode)) {
    alert(`Ya existe un artículo con el código "${finalCode}" en el Conteo Diario.`);
    return;
  }

  custom.customItems.push({
    code: finalCode,
    nombre: nameRaw,
    ubicacion: "",
    isCustom: true,
  });
  delete custom.flags[finalCode];
  saveDailyCustomizations(custom);

  updateDailyCounters();
  renderDailyProducts();
  closeDailyAddModal();
  showToast(`✅ "${nameRaw}" añadido al Conteo Diario.`, 3000);
}

/**
 * Abre el modal de edición para un artículo del Pedido Diario.
 * Permite editar el nombre (y el código en altas manuales).
 * @param {string} code Código del artículo a editar.
 */
function openDailyEditModal(code) {
  const item = findDailyItem(code);
  if (!item) return;

  document.getElementById("dailyEditOriginalCode").value = item.code;
  document.getElementById("dailyEditIsCustom").value = item.isCustom
    ? "1"
    : "0";
  const codeInput = document.getElementById("dailyEditCode");
  codeInput.value = item.code;
  codeInput.disabled = !item.isCustom;
  document.getElementById("dailyEditName").value = item.nombre;

  const hint = document.getElementById("dailyEditHint");
  if (hint) {
    hint.textContent = item.isCustom
      ? "Artículo manual: puedes modificar tanto el código como el nombre."
      : "Artículo del catálogo: el código se conserva y el cambio de nombre se guarda localmente.";
  }

  document.getElementById("dailyEditModal").classList.add("show");
}

/**
 * Cierra el modal de edición de artículos del Pedido Diario.
 */
function closeDailyEditModal() {
  document.getElementById("dailyEditModal").classList.remove("show");
}

/**
 * Guarda los cambios de nombre (o código en artículos manuales) desde el modal de edición.
 * @param {SubmitEvent} e Evento de envío del formulario.
 */
function saveDailyEdit(e) {
  e.preventDefault();
  const originalCode = document.getElementById("dailyEditOriginalCode").value;
  const isCustom = document.getElementById("dailyEditIsCustom").value === "1";
  const newCode = document.getElementById("dailyEditCode").value.trim();
  const newName = document.getElementById("dailyEditName").value.trim();

  if (!newName) {
    alert("El nombre del artículo no puede estar vacío.");
    return;
  }

  const custom = loadDailyCustomizations();

  if (isCustom) {
    const idx = custom.customItems.findIndex((i) => i.code === originalCode);
    if (idx === -1) return;

    const finalCode = newCode || originalCode;
    if (
      typeof isValidFirestoreDailyKey === "function"
        ? !isValidFirestoreDailyKey(finalCode)
        : finalCode === "__proto__" ||
          finalCode === "constructor" ||
          finalCode === "prototype" ||
          /[./*[\]~]/.test(finalCode) ||
          /^__.*__$/.test(finalCode)
    ) {
      showToast(
        "⚠️ Código no válido: no puede contener . / * [ ] ~ ni ser una palabra reservada.",
        4500,
      );
      return;
    }
    if (finalCode !== originalCode) {
      const catalog = typeof getCatalog === "function" ? getCatalog() : {};
      if (
        Object.prototype.hasOwnProperty.call(catalog, finalCode) ||
        custom.customItems.some((i) => i.code === finalCode)
      ) {
        alert(`El código "${finalCode}" ya está en uso.`);
        return;
      }
      const counts = loadDailyCounts();
      if (Object.prototype.hasOwnProperty.call(counts, originalCode)) {
        counts[finalCode] = counts[originalCode];
        delete counts[originalCode];
        saveDailyCounts(counts);
      }
    }

    custom.customItems[idx] = {
      ...custom.customItems[idx],
      code: finalCode,
      nombre: newName,
    };
  } else {
    const catalog = typeof getCatalog === "function" ? getCatalog() : {};
    const baseName = (getOwnDictValue(catalog, originalCode)?.nombre || "").trim();
    if (newName === baseName) {
      delete custom.overrides[originalCode];
    } else {
      custom.overrides[originalCode] = { nombre: newName };
    }
  }

  saveDailyCustomizations(custom);
  closeDailyEditModal();
  updateDailyCounters();
  renderDailyProducts();
  showToast(`✅ Cambios guardados en "${newName}".`, 3000);
}

/**
 * Quita o elimina un artículo de la lista de Pedido Diario previa confirmación:
 * - Si proviene del catálogo, desactiva su flag local (inventarioDiario = false en localStorage)
 *   sin borrarlo del catálogo base.
 * - Si es un alta manual, lo elimina de customItems y borra su conteo.
 * @param {string} code Código del artículo.
 */
function removeDailyItem(code) {
  const item = findDailyItem(code);
  if (!item) return;

  const msg = item.isCustom
    ? `¿Seguro que quieres eliminar el artículo manual "${item.nombre}" del Conteo Diario?`
    : `¿Quitar "${item.nombre}" del Conteo Diario? Seguirá existiendo en el catálogo y podrás volver a añadirlo cuando quieras.`;

  if (!confirm(msg)) return;

  const custom = loadDailyCustomizations();
  if (item.isCustom) {
    custom.customItems = custom.customItems.filter((i) => i.code !== code);
    delete custom.flags[code];
    saveDailyCustomizations(custom);
    deleteDailyItemCount(code);
  } else {
    const catalog = typeof getCatalog === "function" ? getCatalog() : {};
    const baseIsDaily = getOwnDictValue(catalog, code)?.inventarioDiario === true;
    if (baseIsDaily) {
      custom.flags[code] = false;
    } else {
      delete custom.flags[code];
    }
    saveDailyCustomizations(custom);
  }

  updateDailyCounters();
  renderDailyProducts();
  showToast(`"${item.nombre}" quitado del Conteo Diario.`, 3000);
}

// ==========================================
// 4. VERIFICACIÓN, EXPORTACIÓN Y HOOKS PARA FASE 4
// ==========================================

/**
 * Comprueba si quedan campos de Cajas o Unidades vacíos antes de exportar Pedido Diario.
 * Si no falta ninguno pasa directamente a la revisión de cambios respecto al catálogo y exporta;
 * si hay pendientes abre #dailyExportModal recordando el formato elegido (Excel o PDF).
 * @param {"excel"|"pdf"} [format="excel"] Formato de salida solicitado.
 */
function checkBeforeDailyExport(format = "excel") {
  const items = getDailyItems();
  if (!items.length) {
    alert("No hay artículos en el Conteo Diario para exportar.");
    return;
  }

  pendingDailyExportFormat = format === "pdf" ? "pdf" : "excel";
  const formatLabel = pendingDailyExportFormat === "pdf" ? "PDF" : "Excel";

  let untouched = 0;
  let partial = 0;
  let emptyCells = 0;

  items.forEach((item) => {
    const st = getDailyItemStatus(item);
    if (st === "pending") untouched++;
    if (st === "partial") partial++;
    if (item.cajas === null || item.cajas === undefined) emptyCells++;
    if (item.unidades === null || item.unidades === undefined) emptyCells++;
  });

  if (emptyCells === 0) {
    confirmDailyExport(false);
    return;
  }

  const descEl = document.getElementById("dailyExportModalDesc");
  if (descEl) {
    descEl.textContent = `Se han detectado campos de Cajas o Unidades sin rellenar antes de exportar el Conteo Diario a ${formatLabel}:`;
  }

  const statsEl = document.getElementById("dailyExportModalStats");
  if (statsEl) {
    statsEl.innerHTML = `
      <div>• <strong>${untouched}</strong> artículos totalmente sin contar.</div>
      <div>• <strong>${partial}</strong> artículos con solo Cajas o solo Unidades rellenas.</div>
      <div style="margin-top:6px; color:var(--muted);">Total de campos vacíos: ${emptyCells}</div>
    `;
  }

  const zeroBtn = document.getElementById("dailyExportZeroBtn");
  const blankBtn = document.getElementById("dailyExportBlankBtn");
  if (zeroBtn) {
    zeroBtn.textContent = `0️⃣ Rellenar vacíos a 0 y exportar ${formatLabel}`;
  }
  if (blankBtn) {
    blankBtn.textContent = `📄 Exportar ${formatLabel} dejando vacíos en blanco`;
  }

  const modal = document.getElementById("dailyExportModal");
  if (modal) modal.classList.add("show");
}

/**
 * Ejecuta la exportación de Pedido Diario en el formato pendiente tras comprobar novedades
 * o cambios respecto a catalog.json mediante el modal compartido.
 * @param {boolean} [fillZeros=false] Si es true, rellena campos vacíos con 0.
 */
function confirmDailyExport(fillZeros = false) {
  closeDailyExportModal();
  const format = pendingDailyExportFormat === "pdf" ? "pdf" : "excel";
  const executeExport = () =>
    format === "pdf"
      ? exportDailyPdf(fillZeros)
      : exportDailyExcel(fillZeros);

  if (typeof runExportWithChangesCheck === "function") {
    runExportWithChangesCheck("daily", format, executeExport);
  } else {
    executeExport();
  }
}

/**
 * Cierra el modal de revisión previo a la exportación de Pedido Diario.
 */
function closeDailyExportModal() {
  const modal = document.getElementById("dailyExportModal");
  if (modal) modal.classList.remove("show");
}

/**
 * Cierra el modal de exportación, limpia el buscador y lleva al usuario a la pestaña Pendientes.
 */
function goToDailyPending() {
  closeDailyExportModal();
  const searchEl = document.getElementById("searchInput");
  if (searchEl) searchEl.value = "";
  setDailyStatusFilter("pending");
}

/**
 * Devuelve los artículos del Pedido Diario que han sido añadidos manualmente
 * o editados respecto a catalog.json (preparado para el modal de revisión de Fase 4).
 * @returns {Array<Object>} Lista de artículos con modificaciones locales.
 */
function getDailyModifiedItems() {
  return getDailyItems().filter((item) => item.isCustom || item.isEdited);
}

/**
 * Genera el resumen textual completo de personalizaciones del Pedido Diario para GitHub Issues:
 * altas manuales, ediciones de nombre, artículos activados del catálogo y artículos quitados.
 * @returns {string} Resumen formateado o cadena vacía si no hay cambios locales.
 */
function buildDailyNovedadesSummary() {
  const catalog = typeof getCatalog === "function" ? getCatalog() : {};
  const custom = loadDailyCustomizations();
  const lines = [];

  const manualItems = Array.isArray(custom.customItems)
    ? custom.customItems.filter(
        (entry) => entry && entry.code && getOwnDictValue(custom.flags, entry.code) !== false,
      )
    : [];
  if (manualItems.length) {
    lines.push("Productos manuales añadidos en Conteo Diario:");
    manualItems.forEach((item) => {
      const code = String(item.code || "S/C").trim() || "S/C";
      const name = String(item.nombre || "Sin nombre").trim() || "Sin nombre";
      lines.push(`- ${code} | ${name} (Nuevo manual)`);
    });
  }

  const editedEntries = Object.entries(custom.overrides || {}).filter(
    ([code, ov]) =>
      ov && typeof ov.nombre === "string" && ov.nombre.trim() !== "" && code,
  );
  if (editedEntries.length) {
    if (lines.length) lines.push("");
    lines.push("Nombres editados en Conteo Diario:");
    editedEntries.forEach(([code, ov]) => {
      const baseName = String(getOwnDictValue(catalog, code)?.nombre || "").trim();
      const newName = ov.nombre.trim();
      const beforeText = baseName ? `Antes: ${baseName}` : "Antes: sin nombre";
      lines.push(`- ${code} | ${newName} (${beforeText})`);
    });
  }

  const activatedCodes = Object.entries(custom.flags || {})
    .filter(([code, enabled]) => enabled === true && getOwnDictValue(catalog, code))
    .map(([code]) => code);
  if (activatedCodes.length) {
    if (lines.length) lines.push("");
    lines.push("Artículos del catálogo añadidos a Conteo Diario:");
    activatedCodes.forEach((code) => {
      const name =
        String(
          getOwnDictValue(custom.overrides, code)?.nombre ||
            getOwnDictValue(catalog, code)?.nombre ||
            "",
        ).trim() || "Sin nombre";
      lines.push(`- ${code} | ${name} (inventarioDiario: true)`);
    });
  }

  const removedCodes = Object.entries(custom.flags || {})
    .filter(([, enabled]) => enabled === false)
    .map(([code]) => code);
  if (removedCodes.length) {
    if (lines.length) lines.push("");
    lines.push("Artículos quitados del Conteo Diario:");
    removedCodes.forEach((code) => {
      const name =
        String(
          getOwnDictValue(custom.overrides, code)?.nombre ||
            getOwnDictValue(catalog, code)?.nombre ||
            "",
        ).trim() || "Sin nombre";
      lines.push(`- ${code} | ${name} (inventarioDiario: false)`);
    });
  }

  return lines.join("\n");
}

/**
 * Prepara los datos tabulares del Pedido Diario actual para reutilizarlos tanto
 * en la exportación a Excel (.xlsx) como en la futura exportación a PDF (Fase 4).
 * @param {boolean} [fillZeros=false] Si es true, sustituye campos vacíos por 0 en la salida.
 * @returns {{title: string, fileNameBase: string, headers: string[], rows: Array<Array<string|number>>, items: Array<Object>}}
 */
function buildDailyExportData(fillZeros = false) {
  const items = getDailyItems();
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, "0");
  const dd = String(today.getDate()).padStart(2, "0");

  const headers = ["Código", "Artículo", "Cajas", "Unidades"];
  const rows = items.map((item) => {
    const cajasOut =
      item.cajas !== null && item.cajas !== undefined
        ? item.cajas
        : fillZeros
          ? 0
          : "";
    const unidadesOut =
      item.unidades !== null && item.unidades !== undefined
        ? item.unidades
        : fillZeros
          ? 0
          : "";
    return [item.code, item.nombre, cajasOut, unidadesOut];
  });

  return {
    title: `Conteo Diario (${dd}/${mm}/${yyyy})`,
    fileNameBase: sanitizeFileName(
      `CONTEO_DIARIO_${yyyy}-${mm}-${dd}`,
      "CONTEO_DIARIO",
    ),
    headers,
    rows,
    items,
  };
}

/**
 * Genera y comparte/descarga el archivo Excel (.xlsx) del Pedido Diario actual
 * usando la utilidad compartida shareOrDownloadWorkbook() de app.js.
 * @param {boolean} [fillZeros=false] Si es true, rellena con 0 los campos vacíos en el Excel exportado.
 * @returns {Promise<void>}
 */
async function exportDailyExcel(fillZeros = false) {
  closeDailyExportModal();

  const data = buildDailyExportData(fillZeros);
  if (!data.items.length) {
    alert("No hay artículos en el Conteo Diario para exportar.");
    return;
  }

  const safeRows = data.rows.map((row) => [
    sanitizeExcelText(row[0]),
    sanitizeExcelText(row[1]),
    row[2],
    row[3],
  ]);
  const aoa = [data.headers, ...safeRows];
  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet(aoa);
  worksheet["!cols"] = [
    { wch: 30 },
    { wch: 38 },
    { wch: 12 },
    { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(workbook, worksheet, "Conteo Diario");

  const outFileName = sanitizeFileName(
    `${data.fileNameBase}.xlsx`,
    "CONTEO_DIARIO.xlsx",
  );
  await shareOrDownloadWorkbook(workbook, outFileName);
  showToast(`✅ Exportado ${outFileName}`, 3500);
}
