/**
 * Orquestador principal de GestInv.
 * Coordina el arranque (carga del catálogo, listeners y restauración de sesión),
 * el tema claro/oscuro, la navegación entre la pantalla de inicio y los modos
 * (Inventario Mensual, Pedido Conway y Pedido Diario), la barra rápida compartida,
 * los modales globales, las notificaciones toast y utilidades comunes.
 */

let pendingUploadMode = "inventory";
let activeView = "home"; // "home" | "inventory" | "conway" | "daily"
let lastFocusedInput = null;
let lastQuickTouchTime = 0;
let toastTimer = null;
let pendingExportCallback = null;
let pendingChangesReviewText = "";

window.addEventListener("DOMContentLoaded", async () => {
  initTheme();
  await loadCatalog();
  setupEventListeners();
  loadFromStorage();

  if (hasActiveSession()) {
    activeView = state.mode;
    initUI();
  } else {
    showHomeScreen();
  }

  // El fallo de registro del Service Worker se ignora para no bloquear entornos locales sin HTTPS.
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
});

/**
 * Registra los listeners globales de carga de archivos, filtros, modales, foco numérico y barra rápida.
 */
function setupEventListeners() {
  document
    .getElementById("fileInput")
    .addEventListener("change", handleFileUpload);
  document
    .getElementById("searchInput")
    .addEventListener("input", handleFilterChange);
  document
    .getElementById("familyFilter")
    .addEventListener("change", handleFilterChange);
  document
    .getElementById("locationFilter")
    .addEventListener("change", handleFilterChange);

  // Guarda el último campo numérico enfocado para que la barra rápida sepa sobre qué input actuar.
  document.addEventListener("focusin", (e) => {
    if (e.target && e.target.matches("#appContent input[type='number']")) {
      lastFocusedInput = e.target;
      updateQuickBarVisibility();
    }
  });

  // Botones rápidos (-10, -5, -1, +1, +5, +10): usan preventDefault() para no robar el foco
  // al input numérico ni cerrar el teclado móvil, y evitan el doble disparo touch + mouse.
  document.querySelectorAll(".quick-btn").forEach((btn) => {
    const delta = Number(btn.dataset.delta);

    btn.addEventListener(
      "touchstart",
      (e) => {
        e.preventDefault();
        lastQuickTouchTime = Date.now();
        applyQuickDelta(delta);
      },
      { passive: false },
    );

    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      if (Date.now() - lastQuickTouchTime < 500) return;
      applyQuickDelta(delta);
    });

    btn.addEventListener("click", (e) => {
      // Fallback solo para activación por teclado (Enter/Space)
      if (e.detail === 0) {
        applyQuickDelta(delta);
      }
    });
  });

  // Cerrar modales al hacer clic fuera del cuadro
  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        backdrop.classList.remove("show");
        if (backdrop.id === "changesReviewModal") {
          pendingExportCallback = null;
        }
      }
    });
  });
}

// ==========================================
// 1. GESTIÓN DE TEMA (CLARO / OSCURO)
// ==========================================

/**
 * Inicializa el tema visual aplicando la preferencia guardada o delegando en el sistema.
 */
function initTheme() {
  const saved = loadThemePreference();
  if (saved === "light" || saved === "dark") {
    document.documentElement.setAttribute("data-theme", saved);
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  updateThemeButton();
}

/**
 * Indica si el modo oscuro está activo por preferencia manual o del sistema operativo.
 * @returns {boolean} true si se está mostrando el tema oscuro.
 */
function isDarkThemeActive() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return (
    window.matchMedia &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

/**
 * Sincroniza el icono del botón de tema y la etiqueta meta theme-color de la PWA.
 */
function updateThemeButton() {
  const isDark = isDarkThemeActive();
  const btn = document.getElementById("themeToggleBtn");
  if (btn) {
    btn.textContent = isDark ? "☀️" : "🌙";
    btn.title = isDark ? "Cambiar a modo claro" : "Cambiar a modo oscuro";
  }
  const metaTheme = document.getElementById("metaThemeColor");
  if (metaTheme) {
    metaTheme.setAttribute("content", isDark ? "#0f172a" : "#ffffff");
  }
}

/**
 * Alterna manualmente entre tema claro y oscuro y persiste la elección.
 */
function toggleTheme() {
  const next = isDarkThemeActive() ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  saveThemePreference(next);
  updateThemeButton();
}

// ==========================================
// 2. PANTALLA DE INICIO Y NAVEGACIÓN ENTRE MODOS
// ==========================================

/**
 * Renderiza la pantalla de inicio con el selector de modo y acceso directo a la sesión activa.
 */
function showHomeScreen() {
  activeView = "home";
  lastFocusedInput = null;
  updateQuickBarVisibility();

  document.getElementById("fileNameDisplay").textContent = "GestInv";
  document.getElementById("modeBadge").style.display = "none";
  document.getElementById("filterArea").style.display = "none";
  document.getElementById("footerBar").style.display = "none";
  document.getElementById("homeBtn").style.display = "none";
  document.getElementById("addProductBtn").style.display = "none";
  const resetBtn = document.getElementById("resetBtn");
  resetBtn.title = "Borrar sesión actual";
  resetBtn.style.display = hasActiveSession() ? "inline-flex" : "none";

  const resumeHtml = hasActiveSession()
    ? `
    <div class="resume-card">
      <div class="resume-info">
        <strong>${state.mode === "conway" ? "🚚 Pedido Conway en curso" : "📦 Inventario en curso"}</strong>
        <span>${escapeHtml(state.fileName)}</span>
      </div>
      <button class="btn btn-primary btn-sm" onclick="resumeActiveSession()">▶️ Continuar</button>
    </div>
  `
    : "";

  document.getElementById("appContent").innerHTML = `
    <div class="home-screen">
      ${resumeHtml}

      <section class="home-hero">
        <span class="home-badge">🔒 100 % Local y Offline</span>
        <h1>GestInv</h1>
        <p>
          Control de inventario mensual, pedido Conway y pedido diario desde el móvil.
          Tus datos se procesan y guardan exclusivamente en tu dispositivo.
        </p>

        <div class="mode-selector">
          <button type="button" class="mode-btn inventory-btn" onclick="triggerFileSelect('inventory')">
            <span class="mode-icon">📦</span>
            <span class="mode-title">Cargar Inventario Mensual (.xlsx)</span>
            <span class="mode-sub">Conteo por formatos, familias, lugares y exportación al Excel oficial.</span>
          </button>

          <button type="button" class="mode-btn conway-btn" onclick="triggerFileSelect('conway')">
            <span class="mode-icon">🚚</span>
            <span class="mode-title">Cargar Pedido Conway (.xlsx)</span>
            <span class="mode-sub">Cálculo de necesidad / coeficiente frente a stock de almacén.</span>
          </button>

          <button type="button" class="mode-btn daily-btn" onclick="openDailyMode()">
            <span class="mode-icon">📋</span>
            <span class="mode-title">Pedido Diario</span>
            <span class="mode-sub">Conteo rápido de Cajas y Unidades con lista editable y exportación Excel.</span>
          </button>
        </div>
      </section>

      <section class="home-steps">
        <h3>Pasos rápidos de uso</h3>
        <ol>
          <li>Elige el modo de trabajo y selecciona tu archivo <strong>.xlsx</strong> (usa el catálogo integrado de 198 ubicaciones y 133 coeficientes, y guarda tu progreso automáticamente en el dispositivo).</li>
          <li><strong>Inventario Mensual:</strong> filtra por familia o lugar, rellena todos los formatos de cada producto para pasarlo a verde y usa <strong>➕ Añadir</strong> o <strong>✏️ Editar</strong> si necesitas corregir datos.</li>
          <li><strong>Pedido Conway:</strong> calcula la necesidad desde la columna F ignorando la columna H. Introduce el <strong>Stock en almacén</strong> para ver el <strong>Resultado total</strong> (a 2 decimales) y el botón dinámico de estado (<em>Se recomienda pedir: X</em> o <em>No se recomienda hacer pedido</em>); usa <strong>🧹 Limpiar</strong>, <strong>✏️ Editar</strong> o pulsa <strong>⚠️ Sin coeficiente</strong> si falta alguno.</li>
          <li><strong>Pedido Diario:</strong> cuenta Cajas y Unidades de los productos diarios habituales, añade artículos del catálogo o nuevos manuales, edita o quita elementos sin borrar el catálogo base y exporta el Excel del día.</li>
          <li>Usa el buscador, la barra rápida <strong>-10 / +10</strong> y el botón verde inferior para exportar (Conway añade la columna <strong>Pedido recomendado</strong>). Tienes la guía completa en <strong>❓</strong> y reporte de fallos o mejoras en <strong>✉️</strong> (abre el enlace de GitHub, escribe un título, detalla tu petición y pulsa el botón verde de confirmar).</li>
        </ol>
      </section>
    </div>
  `;
}

/**
 * Vuelve a la pantalla de inicio sin borrar la sesión guardada.
 */
function goToHomeScreen() {
  showHomeScreen();
}

/**
 * Retoma la sesión activa de Inventario Mensual o Pedido Conway guardada en state.
 */
function resumeActiveSession() {
  if (!hasActiveSession()) {
    showHomeScreen();
    return;
  }
  activeView = state.mode;
  initUI();
}

/**
 * Abre la tercera aplicación integrada: Pedido Diario, sin alterar sesiones de Inventario o Conway.
 */
function openDailyMode() {
  activeView = "daily";
  initUI();
}

/**
 * Abre el selector de archivos del sistema recordando el modo elegido ("inventory" o "conway").
 * @param {"inventory"|"conway"} mode Modo de trabajo que procesará el archivo.
 */
function triggerFileSelect(mode) {
  pendingUploadMode = mode;
  document.getElementById("fileInput").click();
}

/**
 * Lee el archivo .xlsx seleccionado en memoria y lo delega al parser del modo activo.
 * @param {Event} e Evento change del input file.
 */
function handleFileUpload(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function (evt) {
    const arrayBuffer = evt.target.result;
    if (pendingUploadMode === "conway") {
      parseConwayWorkbook(arrayBuffer, file.name);
    } else {
      parseInventoryWorkbook(arrayBuffer, file.name);
    }
  };
  reader.readAsArrayBuffer(file);
  // Se limpia el valor para permitir recargar exactamente el mismo archivo si el usuario lo desea.
  e.target.value = "";
}

/**
 * Configura la cabecera, los filtros y el listado según la vista activa (Inventario, Conway o Diario).
 */
function initUI() {
  lastFocusedInput = null;

  const modeBadge = document.getElementById("modeBadge");
  const controlsGrid = document.getElementById("controlsGrid");
  const familySelect = document.getElementById("familyFilter");
  const locationSelect = document.getElementById("locationFilter");
  const searchInput = document.getElementById("searchInput");
  const resetBtn = document.getElementById("resetBtn");
  const addBtn = document.getElementById("addProductBtn");

  if (activeView === "daily") {
    document.getElementById("fileNameDisplay").textContent = "Pedido Diario";
    document.getElementById("filterArea").style.display = "block";
    document.getElementById("footerBar").style.display = "flex";
    document.getElementById("homeBtn").style.display = "inline-flex";
    resetBtn.style.display = "inline-flex";
    resetBtn.title = "Limpiar conteo diario (dejar vacío)";
    addBtn.style.display = "inline-flex";
    addBtn.title = "Añadir artículo al Pedido Diario";

    modeBadge.style.display = "inline-block";
    modeBadge.textContent = "Diario";

    familySelect.style.display = "none";
    locationSelect.style.display = "none";
    controlsGrid.classList.add("conway-only");
    searchInput.value = "";
    searchInput.placeholder = "🔍 Buscar artículo o cód...";
    document.getElementById("tabDoneLabel").textContent = "Contados";
    document.getElementById("footerExportBtn").textContent =
      "💾 Excel Diario";
    const dailyPdfBtn = document.getElementById("footerExportPdfBtn");
    if (dailyPdfBtn) dailyPdfBtn.textContent = "📄 PDF Diario";

    const currentDailyFilter =
      typeof getDailyStatusFilter === "function"
        ? getDailyStatusFilter()
        : "all";
    document.querySelectorAll(".tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.filter === currentDailyFilter);
    });

    updateDailyCounters();
    renderDailyProducts();
    updateQuickBarVisibility();
    return;
  }

  if (!hasActiveSession()) {
    showHomeScreen();
    return;
  }

  activeView = state.mode;
  updateQuickBarVisibility();

  document.getElementById("fileNameDisplay").textContent = state.fileName;
  document.getElementById("filterArea").style.display = "block";
  document.getElementById("footerBar").style.display = "flex";
  document.getElementById("homeBtn").style.display = "inline-flex";
  resetBtn.style.display = "inline-flex";
  resetBtn.title = "Borrar sesión actual";
  addBtn.title = "Añadir producto no listado";

  modeBadge.style.display = "inline-block";

  document.querySelectorAll(".tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.filter === state.statusFilter);
  });

  if (state.mode === "conway") {
    modeBadge.textContent = "Conway";
    addBtn.style.display = "none";
    familySelect.style.display = "none";
    locationSelect.style.display = "none";
    controlsGrid.classList.add("conway-only");
    searchInput.placeholder = "🔍 Buscar ingrediente...";
    document.getElementById("tabDoneLabel").textContent = "Calculados";
    document.getElementById("footerExportBtn").textContent =
      "💾 Excel Conway";
    const conwayPdfBtn = document.getElementById("footerExportPdfBtn");
    if (conwayPdfBtn) conwayPdfBtn.textContent = "📄 PDF Conway";

    updateConwayCounters();
    renderConwayProducts();
  } else {
    modeBadge.textContent = "Inventario";
    addBtn.style.display = "inline-flex";
    familySelect.style.display = "block";
    locationSelect.style.display = "block";
    controlsGrid.classList.remove("conway-only");
    searchInput.placeholder = "🔍 Buscar producto o cód...";
    document.getElementById("tabDoneLabel").textContent = "Contados";
    document.getElementById("footerExportBtn").textContent =
      "💾 Exportar Excel";
    const invPdfBtn = document.getElementById("footerExportPdfBtn");
    if (invPdfBtn) invPdfBtn.textContent = "📄 Exportar PDF";

    populateInventoryFilters();
    updateCounters();
    renderProducts();
  }
}

/**
 * Re-renderiza el listado activo cuando cambia la búsqueda o algún selector de filtro.
 */
function handleFilterChange() {
  if (activeView === "daily") {
    renderDailyProducts();
  } else if (state.mode === "conway") {
    renderConwayProducts();
  } else {
    renderProducts();
  }
}

/**
 * Cambia la pestaña de estado activa ("all", "pending" o "done") y actualiza la vista.
 * @param {"all"|"pending"|"done"} filter Filtro de pestaña seleccionado.
 */
function setStatusFilter(filter) {
  if (activeView === "daily") {
    setDailyStatusFilter(filter);
    return;
  }
  state.statusFilter = filter;
  document.querySelectorAll(".tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.filter === filter);
  });
  if (state.mode === "conway") {
    renderConwayProducts();
  } else {
    renderProducts();
  }
}

/**
 * Enruta la acción del botón "➕ Añadir" de la cabecera según la vista activa.
 */
function handleHeaderAdd() {
  if (activeView === "daily") {
    openDailyAddModal();
  } else {
    openAddProductModal();
  }
}

/**
 * Enruta la acción de los botones de exportación del pie según el modo activo y formato.
 * @param {"excel"|"pdf"} [format="excel"] Formato de archivo deseado.
 */
function handleFooterExport(format = "excel") {
  const safeFormat = format === "pdf" ? "pdf" : "excel";
  if (activeView === "daily") {
    checkBeforeDailyExport(safeFormat);
  } else if (state.mode === "conway") {
    checkBeforeConwayExport(safeFormat);
  } else {
    checkBeforeExport(safeFormat);
  }
}

/**
 * Borra la sesión activa de localStorage previa confirmación y vuelve a la pantalla de inicio.
 * En modo Pedido Diario limpia el conteo (Cajas y Unidades vacíos) conservando la lista de artículos.
 */
function resetInventory() {
  if (activeView === "daily") {
    clearDailyCounts();
    return;
  }
  const msg =
    state.mode === "conway"
      ? "¿Seguro que quieres borrar el pedido Conway actual de la memoria del dispositivo?"
      : "¿Seguro que quieres borrar el inventario actual de la memoria del dispositivo?";
  if (!confirm(msg)) return;
  clearStorageSession();
  showHomeScreen();
}

// ==========================================
// 3. BARRA FLOTANTE RÁPIDA (-10..-1 / +1..+10)
// ==========================================

/**
 * Muestra u oculta la barra rápida según exista una vista de trabajo activa y un input numérico válido en el DOM.
 */
function updateQuickBarVisibility() {
  const quickBar = document.getElementById("quickBar");
  if (!quickBar) return;
  const workingView = activeView === "daily" || (activeView !== "home" && hasActiveSession());
  const shouldShow =
    workingView &&
    lastFocusedInput &&
    document.body.contains(lastFocusedInput);
  quickBar.classList.toggle("show", Boolean(shouldShow));
}

/**
 * Suma o resta un incremento sobre el último input numérico enfocado, limitando el mínimo a 0.
 * Redondea a 4 decimales para evitar errores de coma flotante al ajustar cantidades decimales.
 * @param {number} delta Variación a aplicar (ej. -10, +5).
 */
function applyQuickDelta(delta) {
  if (!lastFocusedInput || !document.body.contains(lastFocusedInput)) {
    updateQuickBarVisibility();
    return;
  }

  if (document.activeElement !== lastFocusedInput) {
    lastFocusedInput.focus();
  }

  const raw = lastFocusedInput.value;
  const current =
    raw === "" || raw === null ? 0 : parseFloat(String(raw).replace(",", "."));
  const safeCurrent = isNaN(current) ? 0 : current;

  let next = Math.round((safeCurrent + delta) * 10000) / 10000;
  if (next < 0) next = 0; // Mínimo 0 tanto en Inventario como en Stock Conway

  lastFocusedInput.value = String(next);
  lastFocusedInput.dispatchEvent(new Event("input", { bubbles: true }));
}

// ==========================================
// 4. MODALES GLOBALES, PORTAPAPELES Y TOAST
// ==========================================

/**
 * Abre el modal de ayuda rápida.
 */
function openHelpModal() {
  document.getElementById("helpModal").classList.add("show");
}

/**
 * Cierra el modal de ayuda rápida.
 */
function closeHelpModal() {
  document.getElementById("helpModal").classList.remove("show");
}

/**
 * Obtiene el resumen textual de novedades según la vista activa para pegarlo en GitHub Issues.
 * En pantalla de inicio incluye también los cambios locales de Pedido Diario si existen.
 * @returns {string} Texto formateado o cadena vacía si no hay novedades.
 */
function buildNovedadesSummary() {
  try {
    if (
      activeView === "daily" &&
      typeof buildDailyNovedadesSummary === "function"
    ) {
      return buildDailyNovedadesSummary();
    }

    const parts = [];
    if (
      state.mode === "inventory" &&
      typeof buildInventoryNovedadesSummary === "function"
    ) {
      const invSummary = buildInventoryNovedadesSummary();
      if (invSummary) parts.push(invSummary);
    } else if (
      state.mode === "conway" &&
      typeof buildConwayMissingSummary === "function"
    ) {
      const conwaySummary = buildConwayMissingSummary();
      if (conwaySummary) parts.push(conwaySummary);
    }

    if (
      activeView === "home" &&
      typeof buildDailyNovedadesSummary === "function"
    ) {
      const dailySummary = buildDailyNovedadesSummary();
      if (dailySummary) parts.push(dailySummary);
    }

    return parts.join("\n\n");
  } catch (err) {
    console.warn("Error generando resumen de novedades:", err);
    return "";
  }
}

/**
 * Abre el modal de contacto/mejoras precargando las novedades del modo activo.
 */
async function openContactModal() {
  const modal = document.getElementById("contactModal");
  const section = document.getElementById("novedadesSection");
  const titleEl = document.getElementById("novedadesTitle");
  const textarea = document.getElementById("novedadesText");
  const feedback = document.getElementById("copyFeedback");
  if (!modal) return;

  const summary = buildNovedadesSummary();
  const hasDailyOnlyOnHome =
    activeView === "home" &&
    typeof buildDailyNovedadesSummary === "function" &&
    Boolean(buildDailyNovedadesSummary()) &&
    !hasActiveSession();

  if (feedback) feedback.textContent = "";

  if (titleEl) {
    if (activeView === "daily" || hasDailyOnlyOnHome) {
      titleEl.textContent =
        "📋 Cambios y altas manuales en Pedido Diario";
    } else if (state.mode === "conway") {
      titleEl.textContent = "⚠️ Productos sin coeficiente asignado";
    } else {
      titleEl.textContent =
        "📍 Productos sin asignar / cambios de lugar en esta sesión";
    }
  }

  if (section && textarea) {
    if (summary) {
      section.style.display = "block";
      textarea.value = summary;
    } else {
      section.style.display = "none";
      textarea.value = "";
    }
  }

  modal.classList.add("show");

  if (activeView !== "daily" && state.mode === "conway" && summary) {
    await copyNovedades();
  }
}

/**
 * Cierra el modal de contacto/mejoras.
 */
function closeContactModal() {
  const modal = document.getElementById("contactModal");
  if (modal) modal.classList.remove("show");
}

// ==========================================
// 4B. DETECCIÓN DE NOVEDADES Y MODAL PREVIO A EXPORTAR
// ==========================================

/**
 * Detecta productos nuevos o modificados localmente respecto a catalog.json
 * para el modo indicado (Inventario Mensual, Pedido Conway o Pedido Diario).
 * @param {"inventory"|"conway"|"daily"} mode Modo de exportación activo.
 * @returns {{items: Array<{category: "new"|"modified", label: string, detail: string}>, newCount: number, modifiedCount: number}}
 */
function detectCatalogChangesForMode(mode) {
  const items = [];
  const lookup =
    typeof findCatalogEntry === "function" ? findCatalogEntry : () => null;
  const catalog = typeof getCatalog === "function" ? getCatalog() : {};

  if (mode === "inventory") {
    getInventoryProducts().forEach((p) => {
      const code = String(p.code || "").trim();
      const name = String(p.name || "Sin nombre").trim() || "Sin nombre";
      const prodLoc =
        p.location && p.location.toLowerCase() !== "sin asignar"
          ? normalizeLocationString(p.location)
          : "";
      const locDisplay = prodLoc || "Sin asignar";
      const match = code ? lookup(code) : null;

      if (p.isAdded) {
        items.push({
          category: "new",
          label: "Nuevo producto manual",
          detail: `${code || "S/C"} · ${name} (${locDisplay})`,
        });
        return;
      }

      if (!code) {
        items.push({
          category: "new",
          label: "Sin código en catálogo",
          detail: `${name} (${locDisplay})`,
        });
        return;
      }

      if (!match) {
        items.push({
          category: "new",
          label: "No está en catalog.json",
          detail: `${code} · ${name} (${locDisplay})`,
        });
        return;
      }

      const catEntry = match.entry || {};
      const catLoc = catEntry.ubicacion
        ? normalizeLocationString(catEntry.ubicacion)
        : "";
      const catName = String(catEntry.nombre || "").trim();

      if (!prodLoc) {
        items.push({
          category: "new",
          label: "Sin ubicación asignada",
          detail: `${code} · ${name}`,
        });
      } else if (
        p.locationModified &&
        prodLoc.toLowerCase() !== catLoc.toLowerCase()
      ) {
        items.push({
          category: "modified",
          label: "Ubicación modificada",
          detail: `${code} · ${name}: "${catLoc || "Sin asignar"}" → "${prodLoc}"`,
        });
      } else if (!catLoc && prodLoc) {
        items.push({
          category: "modified",
          label: "Ubicación añadida",
          detail: `${code} · ${name}: "${prodLoc}"`,
        });
      }

      if (p.isEdited && name !== catName) {
        items.push({
          category: "modified",
          label: "Nombre modificado",
          detail: `${code}: "${catName || "sin nombre"}" → "${name}"`,
        });
      }
    });
  } else if (mode === "conway") {
    getConwayItems().forEach((item) => {
      const code = String(item.code || "").trim();
      const ing = String(item.ingredient || "Sin nombre").trim() || "Sin nombre";
      const match = code ? lookup(code) : null;
      const calc = computeConwayItem(item);

      if (!code) {
        items.push({
          category: "new",
          label: "Sin código en catálogo",
          detail: ing,
        });
        return;
      }

      if (!match) {
        items.push({
          category: "new",
          label: "No está en catalog.json",
          detail: `${code} · ${ing}`,
        });
        return;
      }

      const catEntry = match.entry || {};
      const rawCatCoef = catEntry.coeficiente;
      const catCoef =
        rawCatCoef !== null && rawCatCoef !== undefined && !isNaN(Number(rawCatCoef))
          ? Number(rawCatCoef)
          : null;
      const itemCoef = Number(item.coeficiente);

      if (item.missingCoefficient || !calc.hasValidCoef) {
        items.push({
          category: "new",
          label: "Sin coeficiente válido",
          detail: `${code} · ${ing}`,
        });
      } else if (catCoef === null || catCoef === 0) {
        items.push({
          category: "modified",
          label: "Coeficiente asignado",
          detail: `${code} · ${ing}: sin coef. → ${itemCoef}`,
        });
      } else if (itemCoef !== catCoef) {
        items.push({
          category: "modified",
          label: "Coeficiente modificado",
          detail: `${code} · ${ing}: ${catCoef} → ${itemCoef}`,
        });
      }

      if (item.isEdited) {
        const origIng = String(item.rawIngredient || "")
          .replace(/^ingrediente\s*-\s*/i, "")
          .trim();
        if (origIng && ing !== origIng) {
          items.push({
            category: "modified",
            label: "Nombre modificado",
            detail: `${code}: "${origIng}" → "${ing}"`,
          });
        }
      }
    });
  } else if (mode === "daily") {
    const custom = loadDailyCustomizations();

    // Altas manuales (incluyendo MAN_... o sin código/ubicación)
    (custom.customItems || []).forEach((entry) => {
      if (!entry) return;
      const code = String(entry.code || "").trim();
      if (code && custom.flags && custom.flags[code] === false) return;
      const name = String(entry.nombre || "Sin nombre").trim() || "Sin nombre";
      items.push({
        category: "new",
        label: "Alta manual en Pedido Diario",
        detail: `${code || "S/C"} · ${name}`,
      });
    });

    // Nombres modificados respecto a catalog.json
    Object.entries(custom.overrides || {}).forEach(([code, ov]) => {
      if (!ov || typeof ov.nombre !== "string") return;
      const newName = ov.nombre.trim();
      if (!newName) return;
      const catName = String(catalog[code]?.nombre || "").trim();
      if (newName !== catName) {
        items.push({
          category: "modified",
          label: "Nombre modificado",
          detail: `${code}: "${catName || "sin nombre"}" → "${newName}"`,
        });
      }
    });

    // Flag inventarioDiario activado o desactivado respecto a catalog.json
    Object.entries(custom.flags || {}).forEach(([code, enabled]) => {
      const catEntry = catalog[code];
      if (!catEntry) return;
      const baseIsDaily = catEntry.inventarioDiario === true;
      const displayName =
        String(custom.overrides?.[code]?.nombre || catEntry.nombre || "").trim() ||
        "Sin nombre";

      if (enabled === true && !baseIsDaily) {
        items.push({
          category: "modified",
          label: "Flag inventarioDiario activado",
          detail: `${code} · ${displayName} (inventarioDiario: true)`,
        });
      } else if (enabled === false && baseIsDaily) {
        items.push({
          category: "modified",
          label: "Flag inventarioDiario desactivado",
          detail: `${code} · ${displayName} (inventarioDiario: false)`,
        });
      }
    });
  }

  let newCount = 0;
  let modifiedCount = 0;
  items.forEach((entry) => {
    if (entry.category === "new") newCount++;
    else modifiedCount++;
  });

  return { items, newCount, modifiedCount };
}

/**
 * Construye el texto completo para copiar y enviar al desarrollador en GitHub Issues,
 * reutilizando buildNovedadesSummary() y añadiendo cualquier cambio adicional detectado.
 * @param {"inventory"|"conway"|"daily"} mode Modo activo.
 * @param {Array<{category: string, label: string, detail: string}>} detectedItems Cambios detectados.
 * @returns {string} Resumen listo para pegar en GitHub Issues.
 */
function buildChangesReviewSummary(mode, detectedItems) {
  const modeNames = {
    inventory: "Inventario Mensual",
    conway: "Pedido Conway",
    daily: "Pedido Diario",
  };
  const baseSummary = buildNovedadesSummary();
  const extraLines = detectedItems
    .filter((entry) => {
      if (!baseSummary) return true;
      const codeKey = entry.detail.split(/[·:]/)[0].trim();
      if (
        entry.label === "Coeficiente modificado" ||
        entry.label === "Coeficiente asignado" ||
        entry.label === "No está en catalog.json" ||
        entry.label === "Sin código en catálogo"
      ) {
        return true;
      }
      if (entry.label === "Nombre modificado") {
        return (
          mode !== "daily" ||
          !baseSummary.includes("Nombres editados en Pedido Diario:")
        );
      }
      return !codeKey || !baseSummary.includes(codeKey);
    })
    .map((entry) => `- [${entry.label}] ${entry.detail}`);

  const sections = [];
  if (baseSummary) sections.push(baseSummary);
  if (extraLines.length) {
    sections.push(
      `Cambios detectados respecto a catalog.json (${modeNames[mode] || mode}):\n${extraLines.join("\n")}`,
    );
  }
  return sections.join("\n\n");
}

/**
 * Comprueba si existen novedades o cambios respecto a catalog.json antes de exportar.
 * Si no los hay, ejecuta exportCallback directamente; si los hay, abre #changesReviewModal.
 * @param {"inventory"|"conway"|"daily"} mode Modo que va a exportar.
 * @param {"excel"|"pdf"} format Formato de exportación elegido.
 * @param {Function} exportCallback Función que genera y descarga/comparte el archivo.
 */
function runExportWithChangesCheck(mode, format, exportCallback) {
  const result = detectCatalogChangesForMode(mode);
  if (!result.items.length) {
    exportCallback();
    return;
  }

  pendingExportCallback = exportCallback;
  pendingChangesReviewText = buildChangesReviewSummary(mode, result.items);

  const formatLabel = format === "pdf" ? "PDF" : "Excel";
  const formatEl = document.getElementById("changesReviewFormat");
  if (formatEl) formatEl.textContent = formatLabel;

  const statsEl = document.getElementById("changesReviewStats");
  if (statsEl) {
    statsEl.innerHTML = `
      <div>• <strong>${result.newCount}</strong> ${result.newCount === 1 ? "producto nuevo o sin datos en catálogo" : "productos nuevos o sin datos en catálogo"}.</div>
      <div>• <strong>${result.modifiedCount}</strong> ${result.modifiedCount === 1 ? "campo modificado respecto al catálogo" : "campos modificados respecto al catálogo"}.</div>
    `;
  }

  const listEl = document.getElementById("changesReviewList");
  if (listEl) {
    listEl.innerHTML = result.items
      .map(
        (entry) => `
        <li class="changes-review-item ${entry.category === "new" ? "is-new" : "is-modified"}">
          <span class="changes-review-tag">${entry.category === "new" ? "🆕 " : "✏️ "}${escapeHtml(entry.label)}</span>
          <span class="changes-review-detail">${escapeHtml(entry.detail)}</span>
        </li>`,
      )
      .join("");
  }

  const continueBtn = document.getElementById("changesReviewContinueBtn");
  if (continueBtn) {
    continueBtn.textContent = `▶️ Continuar y exportar ${formatLabel}`;
  }

  const feedbackEl = document.getElementById("changesReviewFeedback");
  if (feedbackEl) feedbackEl.textContent = "";

  const modal = document.getElementById("changesReviewModal");
  if (modal) {
    modal.classList.add("show");
  } else {
    exportCallback();
  }
}

/**
 * Copia al portapapeles el resumen de novedades reutilizando #novedadesText y copyNovedades()
 * mientras el enlace abre GitHub Issues en una pestaña nueva.
 */
async function handleNotifyDeveloperClick() {
  const textarea = document.getElementById("novedadesText");
  const reviewFeedback = document.getElementById("changesReviewFeedback");
  const text = pendingChangesReviewText || buildNovedadesSummary();
  if (!text) return;

  if (textarea) {
    textarea.value = text;
    await copyNovedades();
  }

  const copyFeedbackEl = document.getElementById("copyFeedback");
  const msg =
    (copyFeedbackEl && copyFeedbackEl.textContent) ||
    "✅ Novedades copiadas al portapapeles para pegarlas en GitHub Issues.";
  if (reviewFeedback) reviewFeedback.textContent = msg;
  showToast(msg, 4500);
}

/**
 * Continúa la exportación pendiente tras revisar el modal de novedades y cambios.
 */
function continueExportFromReview() {
  const cb = pendingExportCallback;
  pendingExportCallback = null;
  const modal = document.getElementById("changesReviewModal");
  if (modal) modal.classList.remove("show");
  if (typeof cb === "function") cb();
}

/**
 * Cierra el modal previo de novedades y cambios cancelando la exportación en curso.
 */
function closeChangesReviewModal() {
  pendingExportCallback = null;
  const modal = document.getElementById("changesReviewModal");
  if (modal) modal.classList.remove("show");
}

/**
 * Copia al portapapeles el resumen de novedades con respaldo para navegadores sin Clipboard API.
 * @returns {Promise<void>}
 */
async function copyNovedades() {
  const textarea = document.getElementById("novedadesText");
  const feedback = document.getElementById("copyFeedback");
  if (!textarea) return;
  const text = textarea.value;
  if (!text) return;

  const isConwayMode = activeView !== "daily" && state.mode === "conway";
  const successMsg = isConwayMode
    ? "✅ Productos sin coeficiente copiados al portapapeles para pegarlos en la solicitud de cambios en GitHub."
    : "✅ Novedades copiadas al portapapeles.";

  const fallbackCopy = () => {
    try {
      // Si #novedadesText está oculto (ej. llamado desde el modal previo de exportación),
      // se usa un textarea temporal fuera de pantalla para que execCommand("copy") funcione.
      if (textarea.offsetParent === null) {
        const temp = document.createElement("textarea");
        temp.value = text;
        temp.setAttribute("readonly", "");
        temp.style.position = "fixed";
        temp.style.top = "-9999px";
        temp.style.left = "-9999px";
        document.body.appendChild(temp);
        temp.focus();
        temp.select();
        if (typeof temp.setSelectionRange === "function") {
          temp.setSelectionRange(0, text.length);
        }
        const ok = document.execCommand("copy");
        document.body.removeChild(temp);
        return ok;
      }
      textarea.focus();
      textarea.select();
      if (typeof textarea.setSelectionRange === "function") {
        textarea.setSelectionRange(0, text.length);
      }
      return document.execCommand("copy");
    } catch (e) {
      return false;
    }
  };

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      fallbackCopy();
    }
    if (feedback) feedback.textContent = successMsg;
  } catch (err) {
    const copied = fallbackCopy();
    if (feedback) {
      feedback.textContent = isConwayMode
        ? successMsg
        : copied
          ? "✅ Novedades copiadas al portapapeles."
          : "⚠️ Selecciona y copia el texto manualmente.";
    }
  }
}

/**
 * Muestra una notificación temporal (toast) en pantalla.
 * @param {string} message Mensaje a mostrar.
 * @param {number} [duration=4500] Duración visible en milisegundos.
 */
function showToast(message, duration = 4500) {
  const toast = document.getElementById("toastNotification");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
  }, duration);
}

// ==========================================
// 5. UTILIDADES COMPARTIDAS
// ==========================================

/**
 * Comparte el libro Excel mediante Web Share API si el dispositivo lo soporta (ej. móvil/WhatsApp)
 * o realiza una descarga directa como respaldo en navegadores de escritorio.
 * @param {Object} workbook Libro SheetJS listo para escribir.
 * @param {string} outFileName Nombre del archivo .xlsx de salida.
 * @returns {Promise<void>}
 */
async function shareOrDownloadWorkbook(workbook, outFileName) {
  const wbout = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  const blob = new Blob([wbout], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const file = new File([blob], outFileName, { type: blob.type });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title: outFileName,
      });
      return;
    } catch (err) {
      // Si el usuario cancela el diálogo nativo de compartir, no se fuerza descarga duplicada.
      if (err.name === "AbortError") return;
    }
  }

  XLSX.writeFile(workbook, outFileName);
}

/**
 * Escapa caracteres especiales HTML para evitar inyección al insertar textos de Excel en plantillas.
 * @param {string} str Cadena sin escapar.
 * @returns {string} Cadena segura para HTML.
 */
function escapeHtml(str) {
  return String(str).replace(
    /[&<>"']/g,
    (m) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[m],
  );
}
