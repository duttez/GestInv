/**
 * Controlador principal de GestInv 2.0.
 * Coordina el estado global en localStorage, la pantalla de inicio, la gestión del tema,
 * el modo Inventario Mensual (lectura, filtros, alta/edición, barra rápida y exportación)
 * y los modales de ayuda y contacto/reporte de novedades.
 */

const STORAGE_KEY = "gestinv_state_v2";
const LEGACY_STORAGE_KEY = "gestinv_inventario_v1";
const THEME_KEY = "gestinv_theme_v1";

let state = createEmptyState();
let pendingUploadMode = "inventory";
let lastFocusedInput = null;
let lastQuickTouchTime = 0;

/**
 * Crea una estructura de estado inicial vacía para alternar limpiamente entre modos.
 * @returns {Object} Estado inicial por defecto.
 */
function createEmptyState() {
  return {
    mode: null, // 'inventory' | 'conway'
    fileName: "",
    workbookBase64: "",
    sheetName: "Sheet1",
    locationColIndex: 4,
    products: [],
    conwayItems: [],
    statusFilter: "all",
    openProductId: null,
    locationChanges: [],
  };
}

window.addEventListener("DOMContentLoaded", async () => {
  initTheme();
  await loadCatalog();
  setupEventListeners();
  loadFromStorage();

  // El fallo de registro del Service Worker se ignora para no bloquear entornos locales sin HTTPS.
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
});

/**
 * Registra los listeners globales de filtros, modales, foco numérico y barra rápida.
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
  const saved = localStorage.getItem(THEME_KEY);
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
  localStorage.setItem(THEME_KEY, next);
  updateThemeButton();
}

// ==========================================
// 2. PANTALLA DE INICIO Y SELECTOR DE MODO
// ==========================================

/**
 * Comprueba si existe una sesión cargada con datos en Inventario o en Conway.
 * @returns {boolean} true si hay productos o artículos Conway en memoria.
 */
function hasActiveSession() {
  return (
    (state.mode === "inventory" && state.products.length > 0) ||
    (state.mode === "conway" && state.conwayItems.length > 0)
  );
}

/**
 * Renderiza la pantalla de inicio con el selector de modo y acceso directo a la sesión activa.
 */
function showHomeScreen() {
  lastFocusedInput = null;
  updateQuickBarVisibility();

  document.getElementById("fileNameDisplay").textContent = "GestInv";
  document.getElementById("modeBadge").style.display = "none";
  document.getElementById("filterArea").style.display = "none";
  document.getElementById("footerBar").style.display = "none";
  document.getElementById("homeBtn").style.display = "none";
  document.getElementById("addProductBtn").style.display = "none";
  document.getElementById("resetBtn").style.display = hasActiveSession()
    ? "inline-flex"
    : "none";

  const resumeHtml = hasActiveSession()
    ? `
    <div class="resume-card">
      <div class="resume-info">
        <strong>${state.mode === "conway" ? "🚚 Pedido Conway en curso" : "📦 Inventario en curso"}</strong>
        <span>${escapeHtml(state.fileName)}</span>
      </div>
      <button class="btn btn-primary btn-sm" onclick="initUI()">▶️ Continuar</button>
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
          Control de inventario mensual y cálculo de pedido Conway desde el móvil.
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
        </div>
      </section>

      <section class="home-steps">
        <h3>Pasos rápidos de uso</h3>
        <ol>
          <li>Elige el modo de trabajo y selecciona tu archivo <strong>.xlsx</strong> (usa el catálogo integrado de 198 ubicaciones y 133 coeficientes, y guarda tu progreso automáticamente en el dispositivo).</li>
          <li><strong>Inventario Mensual:</strong> filtra por familia o lugar, rellena todos los formatos de cada producto para pasarlo a verde y usa <strong>➕ Añadir</strong> o <strong>✏️ Editar</strong> si necesitas corregir datos.</li>
          <li><strong>Pedido Conway:</strong> calcula la necesidad desde la columna F ignorando la columna H. Introduce el <strong>Stock en almacén</strong> para ver el <strong>Resultado total</strong> (a 2 decimales) y el botón dinámico de estado (<em>Se recomienda pedir: X</em> o <em>No se recomienda hacer pedido</em>); usa <strong>🧹 Limpiar</strong>, <strong>✏️ Editar</strong> o pulsa <strong>⚠️ Sin coeficiente</strong> si falta alguno.</li>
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

// ==========================================
// 3. LECTURA Y UI DE INVENTARIO
// ==========================================

/**
 * Localiza dinámicamente la columna de ubicación en la cabecera del Excel
 * tolerando variaciones de nombre ("Localización", "Ubicación", "Lugar") y tildes.
 * @param {Array} headerRow Primera fila de la hoja de inventario.
 * @returns {number} Índice de columna detectado (4 por defecto si no coincide ninguno).
 */
function detectLocationColIndex(headerRow) {
  if (!Array.isArray(headerRow)) return 4;
  for (let c = 0; c < Math.min(6, headerRow.length); c++) {
    if (headerRow[c] === null || headerRow[c] === undefined) continue;
    const normalized = String(headerRow[c])
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    if (/localiz|ubicac|lugar/.test(normalized)) {
      return c;
    }
  }
  return 4;
}

/**
 * Parsea un libro Excel de Inventario Mensual, asigna ubicaciones desde el Excel o catalog.js
 * y guarda una copia Base64 del libro original para respetar columnas y hojas intactas al exportar.
 * @param {ArrayBuffer} arrayBuffer Contenido binario del archivo .xlsx.
 * @param {string} fileName Nombre del archivo cargado.
 */
function parseInventoryWorkbook(arrayBuffer, fileName) {
  const base64 = arrayBufferToBase64(arrayBuffer);
  const workbook = XLSX.read(arrayBuffer, { type: "array" });
  const firstSheetName = workbook.SheetNames[0];
  const worksheet = workbook.Sheets[firstSheetName];

  const rows = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: null,
  });

  if (rows.length < 2) {
    alert("El archivo Excel parece estar vacío.");
    return;
  }

  const locationColIndex = detectLocationColIndex(rows[0]);
  const parsedProducts = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;

    const code = row[0] !== null ? String(row[0]).trim() : "";
    const name = row[1] !== null ? String(row[1]).trim() : "";
    if (!code && !name) continue;

    const family =
      row[2] !== null && String(row[2]).trim() !== ""
        ? String(row[2]).trim()
        : "Sin familia";
    const subFamily = row[3] !== null ? String(row[3]).trim() : "";

    const excelLoc =
      row[locationColIndex] !== null &&
      row[locationColIndex] !== undefined
        ? String(row[locationColIndex]).trim()
        : "";

    let location = "";
    let isNewLocation = false;
    if (excelLoc !== "") {
      location = normalizeLocationString(excelLoc);
    } else {
      const defLoc = lookupDefaultLocation(code);
      if (defLoc) {
        location = defLoc;
      } else {
        location = "Sin asignar";
        isNewLocation = true;
      }
    }

    // Detecta dinámicamente parejas Cantidad (col 6, 8, 10...) + Unidad (col 7, 9, 11...).
    const formats = [];
    let maxOriginalFormatCol = 6;
    for (let c = 6; c < row.length; c += 2) {
      const unitLabel = row[c + 1];
      if (unitLabel !== null && String(unitLabel).trim() !== "") {
        const existingQty = row[c];
        const parsedQty =
          existingQty !== null && existingQty !== ""
            ? Number(String(existingQty).replace(",", "."))
            : null;
        formats.push({
          colIndex: c,
          unit: String(unitLabel).trim(),
          value: parsedQty !== null && !isNaN(parsedQty) ? parsedQty : null,
        });
        maxOriginalFormatCol = Math.max(maxOriginalFormatCol, c + 1);
      }
    }

    parsedProducts.push({
      id: `${code || "row"}_${r}`,
      rowIndex: r,
      code,
      name,
      family,
      subFamily,
      location,
      isNewLocation,
      locationModified: false,
      isEdited: false,
      isAdded: false,
      maxOriginalFormatCol,
      formats,
    });
  }

  state = {
    mode: "inventory",
    fileName,
    workbookBase64: base64,
    sheetName: firstSheetName,
    locationColIndex,
    products: parsedProducts,
    conwayItems: [],
    statusFilter: "all",
    openProductId: parsedProducts.length > 0 ? parsedProducts[0].id : null,
    locationChanges: [],
  };

  saveToStorage();
  initUI();
}

/**
 * Configura la cabecera, los filtros y el listado según el modo activo en state.
 */
function initUI() {
  if (!hasActiveSession()) {
    showHomeScreen();
    return;
  }

  lastFocusedInput = null;
  updateQuickBarVisibility();

  document.getElementById("fileNameDisplay").textContent = state.fileName;
  document.getElementById("filterArea").style.display = "block";
  document.getElementById("footerBar").style.display = "flex";
  document.getElementById("homeBtn").style.display = "inline-flex";
  document.getElementById("resetBtn").style.display = "inline-flex";

  const modeBadge = document.getElementById("modeBadge");
  modeBadge.style.display = "inline-block";

  const controlsGrid = document.getElementById("controlsGrid");
  const familySelect = document.getElementById("familyFilter");
  const locationSelect = document.getElementById("locationFilter");
  const searchInput = document.getElementById("searchInput");

  document.querySelectorAll(".tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.filter === state.statusFilter);
  });

  if (state.mode === "conway") {
    modeBadge.textContent = "Conway";
    document.getElementById("addProductBtn").style.display = "none";
    familySelect.style.display = "none";
    locationSelect.style.display = "none";
    controlsGrid.classList.add("conway-only");
    searchInput.placeholder = "🔍 Buscar ingrediente...";
    document.getElementById("tabDoneLabel").textContent = "Calculados";
    document.getElementById("footerExportBtn").textContent =
      "💾 Exportar Excel Conway";

    updateConwayCounters();
    renderConwayProducts();
  } else {
    modeBadge.textContent = "Inventario";
    document.getElementById("addProductBtn").style.display = "inline-flex";
    familySelect.style.display = "block";
    locationSelect.style.display = "block";
    controlsGrid.classList.remove("conway-only");
    searchInput.placeholder = "🔍 Buscar producto o cód...";
    document.getElementById("tabDoneLabel").textContent = "Contados";
    document.getElementById("footerExportBtn").textContent =
      "💾 Comprobar y Exportar Excel";

    populateInventoryFilters();
    updateCounters();
    renderProducts();
  }
}

/**
 * Rellena dinámicamente los desplegables de Familia y Lugar a partir de los productos cargados.
 * Separa ubicaciones compuestas (" / ") para permitir filtrar por cada zona de forma individual.
 */
function populateInventoryFilters() {
  const familySelect = document.getElementById("familyFilter");
  const prevFamily = familySelect.value;
  const families = [
    ...new Set(state.products.map((p) => p.family || "Sin familia")),
  ].sort((a, b) => a.localeCompare(b, "es"));

  familySelect.innerHTML = '<option value="">Todas las familias</option>';
  families.forEach((fam) => {
    const opt = document.createElement("option");
    opt.value = fam;
    opt.textContent = fam;
    familySelect.appendChild(opt);
  });
  if (families.includes(prevFamily)) familySelect.value = prevFamily;

  const familyDatalist = document.getElementById("familyDatalist");
  if (familyDatalist) {
    familyDatalist.innerHTML = families
      .map((f) => `<option value="${escapeHtml(f)}"></option>`)
      .join("");
  }

  const locationSelect = document.getElementById("locationFilter");
  const prevLoc = locationSelect.value;
  const locMap = new Map();
  let hasUnassigned = false;

  state.products.forEach((p) => {
    const tokens = parseLocationTokens(p.location || "Sin asignar");
    tokens.forEach((token) => {
      if (token.toLowerCase() === "sin asignar") {
        hasUnassigned = true;
      } else if (!locMap.has(token.toLowerCase())) {
        locMap.set(token.toLowerCase(), token);
      }
    });
  });

  const sortedLocations = [...locMap.values()].sort((a, b) =>
    a.localeCompare(b, "es"),
  );
  if (hasUnassigned) sortedLocations.push("Sin asignar");

  locationSelect.innerHTML = '<option value="">Todos los lugares</option>';
  sortedLocations.forEach((loc) => {
    const opt = document.createElement("option");
    opt.value = loc;
    opt.textContent = loc;
    locationSelect.appendChild(opt);
  });
  if (sortedLocations.includes(prevLoc)) locationSelect.value = prevLoc;
}

/**
 * Re-renderiza el listado activo cuando cambia la búsqueda o algún selector de filtro.
 */
function handleFilterChange() {
  if (state.mode === "conway") {
    renderConwayProducts();
  } else {
    renderProducts();
  }
}

/**
 * Calcula el estado real de conteo de un producto de inventario.
 * Un producto solo pasa a "completed" si todas sus casillas de formato tienen número válido;
 * si tiene alguna rellena y otra vacía queda en "partial" para seguir visible en Pendientes.
 * @param {Object} product Producto de state.products.
 * @returns {"pending"|"partial"|"completed"} Estado del producto.
 */
function getProductStatus(product) {
  if (!product.formats || !product.formats.length) return "completed";
  const filledCount = product.formats.filter(
    (f) => f.value !== null && !isNaN(f.value),
  ).length;
  if (filledCount === 0) return "pending";
  if (filledCount < product.formats.length) return "partial";
  return "completed";
}

/**
 * Actualiza los contadores de las pestañas Todos / Pendientes / Contados en Inventario.
 */
function updateCounters() {
  let pending = 0;
  let done = 0;
  state.products.forEach((p) => {
    const st = getProductStatus(p);
    if (st === "completed") done++;
    else pending++; // pending y partial cuentan en Pendientes
  });
  document.getElementById("countAll").textContent = state.products.length;
  document.getElementById("countPending").textContent = pending;
  document.getElementById("countDone").textContent = done;
}

/**
 * Cambia la pestaña de estado activa ("all", "pending" o "done") y actualiza la vista.
 * @param {"all"|"pending"|"done"} filter Filtro de pestaña seleccionado.
 */
function setStatusFilter(filter) {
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
 * Devuelve el texto y la clase CSS del badge de progreso para una tarjeta de inventario.
 * @param {"pending"|"partial"|"completed"} status Estado del producto.
 * @param {number} filledFormats Formatos ya rellenados.
 * @param {number} totalFormats Total de formatos del producto.
 * @returns {{text: string, cls: string}} Etiqueta y clases CSS.
 */
function getBadgeInfo(status, filledFormats, totalFormats) {
  if (status === "completed") {
    return {
      text: `✓ ${filledFormats}/${totalFormats}`,
      cls: "badge ok",
    };
  }
  if (status === "partial") {
    return {
      text: `⏳ ${filledFormats}/${totalFormats}`,
      cls: "badge partial",
    };
  }
  return {
    text: `0/${totalFormats}`,
    cls: "badge",
  };
}

/**
 * Renderiza el listado filtrado de tarjetas de Inventario Mensual.
 */
function renderProducts() {
  const container = document.getElementById("appContent");
  const query = document
    .getElementById("searchInput")
    .value.toLowerCase()
    .trim();
  const family = document.getElementById("familyFilter").value;
  const locationFilter = document.getElementById("locationFilter").value;

  const filtered = state.products.filter((p) => {
    const status = getProductStatus(p);
    if (state.statusFilter === "pending" && status === "completed")
      return false;
    if (state.statusFilter === "done" && status !== "completed") return false;
    if (family && p.family !== family) return false;
    if (locationFilter) {
      const tokens = parseLocationTokens(p.location || "Sin asignar");
      if (
        !tokens.some((t) => t.toLowerCase() === locationFilter.toLowerCase())
      ) {
        return false;
      }
    }
    if (query) {
      const matchName = p.name.toLowerCase().includes(query);
      const matchCode = p.code.toLowerCase().includes(query);
      if (!matchName && !matchCode) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div class="empty-state"><p>No hay productos que coincidan con el filtro actual.</p></div>`;
    updateQuickBarVisibility();
    return;
  }

  container.innerHTML = filtered
    .map((p) => {
      const status = getProductStatus(p);
      const isOpen = state.openProductId === p.id;
      const filledFormats = p.formats.filter(
        (f) => f.value !== null && !isNaN(f.value),
      ).length;
      const badge = getBadgeInfo(status, filledFormats, p.formats.length);

      const locLabel = p.location || "Sin asignar";
      const isUnassigned =
        locLabel.toLowerCase() === "sin asignar" || p.isNewLocation;
      const locPillHtml = `<span class="loc-pill ${isUnassigned ? "unassigned" : ""}">📍 ${escapeHtml(locLabel)}${locLabel.toLowerCase() === "sin asignar" ? " · Nuevo" : ""}</span>`;

      const inputsHtml = p.formats
        .map(
          (f, idx) => `
      <div class="unit-field">
        <label>${escapeHtml(f.unit)}</label>
        <input
          type="number"
          inputmode="decimal"
          step="any"
          min="0"
          placeholder="—"
          value="${f.value !== null ? f.value : ""}"
          onchange="updateValue('${p.id}', ${idx}, this.value)"
          oninput="updateValue('${p.id}', ${idx}, this.value, true)"
        />
      </div>
    `,
        )
        .join("");

      return `
      <div class="product-card ${status} ${isOpen ? "open" : ""}" id="card_${p.id}">
        <div class="card-header" onclick="toggleCard('${p.id}')">
          <div class="prod-title-block">
            <div class="prod-name">${escapeHtml(p.name)}</div>
            <div class="prod-meta">
              <span>Cód: ${escapeHtml(p.code || "—")} · ${escapeHtml(p.family)}</span>
              ${locPillHtml}
            </div>
          </div>
          <span class="${badge.cls}">${badge.text}</span>
        </div>
        <div class="card-body">
          <div class="unit-grid">${inputsHtml}</div>
          <div class="card-actions">
            <button class="btn btn-outline btn-sm" onclick="openEditProductModal('${p.id}')">✏️ Editar</button>
            <button class="btn btn-outline btn-sm" onclick="clearProduct('${p.id}')">Limpiar</button>
            <button class="btn btn-primary btn-sm" onclick="setAllZero('${p.id}')">0️⃣ Marcar todo a 0</button>
          </div>
        </div>
      </div>
    `;
    })
    .join("");

  updateQuickBarVisibility();
}

/**
 * Abre o cierra el acordeón de una tarjeta de producto de inventario.
 * @param {string} id Identificador del producto.
 */
function toggleCard(id) {
  state.openProductId = state.openProductId === id ? null : id;
  if (state.openProductId === null) {
    lastFocusedInput = null;
  }
  renderProducts();
}

/**
 * Actualiza el valor de un formato del producto y persiste el progreso.
 * Con silent = true (durante oninput) actualiza solo la clase y badge de la tarjeta
 * para evitar reconstruir el DOM y perder el foco mientras el usuario teclea.
 * @param {string} prodId Identificador del producto.
 * @param {number} formatIdx Índice del formato dentro de prod.formats.
 * @param {string|number|null} rawVal Valor introducido.
 * @param {boolean} [silent=false] Si es true, evita el re-renderizado completo.
 */
function updateValue(prodId, formatIdx, rawVal, silent = false) {
  const prod = state.products.find((p) => p.id === prodId);
  if (!prod || !prod.formats[formatIdx]) return;

  if (rawVal === "" || rawVal === null) {
    prod.formats[formatIdx].value = null;
  } else {
    const num = parseFloat(String(rawVal).replace(",", "."));
    prod.formats[formatIdx].value = isNaN(num) ? null : Math.max(0, num);
  }

  saveToStorage();
  updateCounters();

  if (!silent) {
    renderProducts();
  } else {
    const card = document.getElementById(`card_${prodId}`);
    if (card) {
      const status = getProductStatus(prod);
      card.className = `product-card ${status} open`;
      const badgeEl = card.querySelector(".badge");
      const filled = prod.formats.filter(
        (f) => f.value !== null && !isNaN(f.value),
      ).length;
      const badge = getBadgeInfo(status, filled, prod.formats.length);
      badgeEl.textContent = badge.text;
      badgeEl.className = badge.cls;
    }
  }
}

/**
 * Rellena con 0 únicamente las casillas vacías de un producto sin sobrescribir las ya contadas.
 * @param {string} prodId Identificador del producto.
 */
function setAllZero(prodId) {
  const prod = state.products.find((p) => p.id === prodId);
  if (!prod) return;
  prod.formats.forEach((f) => {
    if (f.value === null) f.value = 0;
  });
  saveToStorage();
  updateCounters();
  renderProducts();
}

/**
 * Vacía todas las cantidades introducidas de un producto de inventario.
 * @param {string} prodId Identificador del producto.
 */
function clearProduct(prodId) {
  const prod = state.products.find((p) => p.id === prodId);
  if (!prod) return;
  prod.formats.forEach((f) => (f.value = null));
  saveToStorage();
  updateCounters();
  renderProducts();
}

// ==========================================
// 4. BARRA FLOTANTE RÁPIDA (-10..-1 / +1..+10)
// ==========================================

/**
 * Muestra u oculta la barra rápida según exista una sesión activa y un input numérico válido en el DOM.
 */
function updateQuickBarVisibility() {
  const quickBar = document.getElementById("quickBar");
  if (!quickBar) return;
  const shouldShow =
    hasActiveSession() &&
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
// 5. AÑADIR Y EDITAR PRODUCTOS DE INVENTARIO
// ==========================================

/**
 * Dibuja los chips de zonas estándar marcando las que coinciden con la ubicación actual.
 * @param {string} currentLocationStr Cadena de ubicaciones actual del formulario.
 */
function renderLocationChips(currentLocationStr) {
  const container = document.getElementById("locationChips");
  const activeTokens = parseLocationTokens(currentLocationStr).map((t) =>
    t.toLowerCase(),
  );

  container.innerHTML = STANDARD_LOCATIONS.map((loc) => {
    const selected = activeTokens.includes(loc.toLowerCase());
    return `<button type="button" class="loc-chip ${selected ? "selected" : ""}" onclick="toggleLocationChip('${loc}')">${escapeHtml(loc)}</button>`;
  }).join("");
}

/**
 * Activa o desactiva una zona estándar en el campo de ubicación manteniendo el separador " / ".
 * @param {string} locName Nombre de la zona pulsada.
 */
function toggleLocationChip(locName) {
  const input = document.getElementById("prodFormLocation");
  let tokens = parseLocationTokens(input.value).filter(
    (t) => t.toLowerCase() !== "sin asignar",
  );
  const idx = tokens.findIndex(
    (t) => t.toLowerCase() === locName.toLowerCase(),
  );
  if (idx >= 0) {
    tokens.splice(idx, 1);
  } else {
    tokens.push(locName);
  }
  input.value = tokens.join(" / ");
  renderLocationChips(input.value);
}

/**
 * Añade una fila editable de formato (unidad + cantidad opcional) en el modal de producto.
 * @param {string} [unit=""] Nombre de la unidad (ej. "Unidad", "Caja").
 * @param {string|number} [value=""] Cantidad inicial si existe.
 */
function addFormatRow(unit = "", value = "") {
  const list = document.getElementById("formatsList");
  const row = document.createElement("div");
  row.className = "format-row";
  row.innerHTML = `
    <input type="text" class="fmt-unit" placeholder="Formato (ej: Unidad)" value="${escapeHtml(unit)}" required />
    <input type="number" class="fmt-val" step="any" min="0" placeholder="Cant. (opcional)" value="${value !== null && value !== undefined ? value : ""}" />
    <button type="button" class="btn btn-outline btn-sm" onclick="removeFormatRow(this)" title="Quitar formato">✕</button>
  `;
  list.appendChild(row);
}

/**
 * Elimina una fila de formato asegurando que siempre quede al menos una en el producto.
 * @param {HTMLButtonElement} btn Botón de borrado dentro de la fila.
 */
function removeFormatRow(btn) {
  const list = document.getElementById("formatsList");
  if (list.children.length <= 1) {
    alert("El producto debe tener al menos un formato de conteo.");
    return;
  }
  btn.closest(".format-row").remove();
}

/**
 * Prepara y abre el modal para dar de alta un producto no listado en el Excel original.
 */
function openAddProductModal() {
  document.getElementById("productModalTitle").textContent =
    "➕ Añadir producto no listado";
  document.getElementById("prodFormMode").value = "add";
  document.getElementById("prodFormId").value = "";
  document.getElementById("prodFormCode").value = "";
  document.getElementById("prodFormName").value = "";
  document.getElementById("prodFormFamily").value = "";
  document.getElementById("prodFormSubFamily").value = "";
  document.getElementById("prodFormLocation").value = "";
  document.getElementById("prodFormSubmitBtn").textContent = "Añadir producto";

  renderLocationChips("");
  document.getElementById("formatsList").innerHTML = "";
  addFormatRow("Unidad", "");

  document.getElementById("prodFormLocation").oninput = function () {
    renderLocationChips(this.value);
  };

  document.getElementById("productModal").classList.add("show");
}

/**
 * Prepara y abre el modal con los datos actuales de un producto para editarlo.
 * @param {string} prodId Identificador del producto.
 */
function openEditProductModal(prodId) {
  const prod = state.products.find((p) => p.id === prodId);
  if (!prod) return;

  document.getElementById("productModalTitle").textContent =
    "✏️ Editar producto";
  document.getElementById("prodFormMode").value = "edit";
  document.getElementById("prodFormId").value = prod.id;
  document.getElementById("prodFormCode").value = prod.code;
  document.getElementById("prodFormName").value = prod.name;
  document.getElementById("prodFormFamily").value =
    prod.family === "Sin familia" ? "" : prod.family;
  document.getElementById("prodFormSubFamily").value = prod.subFamily || "";
  const locValue = prod.location === "Sin asignar" ? "" : prod.location || "";
  document.getElementById("prodFormLocation").value = locValue;
  document.getElementById("prodFormSubmitBtn").textContent =
    "Guardar cambios";

  renderLocationChips(locValue);
  document.getElementById("prodFormLocation").oninput = function () {
    renderLocationChips(this.value);
  };

  const list = document.getElementById("formatsList");
  list.innerHTML = "";
  if (prod.formats.length) {
    prod.formats.forEach((f) =>
      addFormatRow(f.unit, f.value !== null ? f.value : ""),
    );
  } else {
    addFormatRow("Unidad", "");
  }

  document.getElementById("productModal").classList.add("show");
}

/**
 * Cierra el modal de alta/edición de productos de inventario.
 */
function closeProductModal() {
  document.getElementById("productModal").classList.remove("show");
}

/**
 * Registra altas o cambios de ubicación realizados en la sesión para poder copiarlos
 * y reportarlos fácilmente al catálogo central mediante GitHub Issues.
 * @param {string} code Código del artículo.
 * @param {string} name Nombre del producto.
 * @param {string} oldLoc Ubicación anterior (o "Nuevo producto").
 * @param {string} newLoc Ubicación nueva asignada.
 * @param {boolean} isAdded Indica si el producto fue añadido manualmente.
 */
function recordLocationChange(code, name, oldLoc, newLoc, isAdded) {
  if (!state.locationChanges) state.locationChanges = [];
  const idx = state.locationChanges.findIndex(
    (entry) => entry.code === code && entry.name === name,
  );
  const entry = { code, name, oldLoc, newLoc, isAdded };
  if (idx >= 0) {
    state.locationChanges[idx] = entry;
  } else {
    state.locationChanges.push(entry);
  }
}

/**
 * Valida y guarda un producto nuevo o editado desde el formulario modal de Inventario.
 * @param {SubmitEvent} e Evento submit del formulario.
 */
function saveProductForm(e) {
  e.preventDefault();
  const mode = document.getElementById("prodFormMode").value;
  const prodId = document.getElementById("prodFormId").value;

  const code = document.getElementById("prodFormCode").value.trim();
  const name = document.getElementById("prodFormName").value.trim();
  const familyRaw = document.getElementById("prodFormFamily").value.trim();
  const family = familyRaw || "Sin familia";
  const subFamily = document.getElementById("prodFormSubFamily").value.trim();
  const locRaw = document.getElementById("prodFormLocation").value.trim();
  const location = locRaw ? normalizeLocationString(locRaw) : "Sin asignar";

  if (!code || !name) {
    alert("El código y el nombre del producto son obligatorios.");
    return;
  }

  const formatRows = [...document.querySelectorAll("#formatsList .format-row")];
  const formats = [];
  for (let i = 0; i < formatRows.length; i++) {
    const unit = formatRows[i].querySelector(".fmt-unit").value.trim();
    const valRaw = formatRows[i].querySelector(".fmt-val").value;
    if (!unit) {
      alert("Todos los formatos deben tener un nombre (ej: Unidad, Caja...).");
      return;
    }
    const valNum =
      valRaw === "" ? null : parseFloat(String(valRaw).replace(",", "."));
    formats.push({
      colIndex: 6 + i * 2,
      unit,
      value: valNum !== null && !isNaN(valNum) ? Math.max(0, valNum) : null,
    });
  }

  if (mode === "edit") {
    const prod = state.products.find((p) => p.id === prodId);
    if (!prod) return;

    if (
      !prod.isAdded &&
      !confirm(
        `¿Confirmas guardar los cambios realizados en "${prod.name}" (Cód: ${prod.code})?`,
      )
    ) {
      return;
    }

    const oldLocation = prod.location;
    if (oldLocation !== location) {
      prod.locationModified = true;
      recordLocationChange(code, name, oldLocation, location, prod.isAdded);
    }

    prod.code = code;
    prod.name = name;
    prod.family = family;
    prod.subFamily = subFamily;
    prod.location = location;
    prod.isNewLocation = location === "Sin asignar";
    prod.formats = formats;
    prod.isEdited = true;
  } else {
    const newId = `added_${Date.now()}`;
    const newProd = {
      id: newId,
      rowIndex: null,
      code,
      name,
      family,
      subFamily,
      location,
      isNewLocation: location === "Sin asignar",
      locationModified: location !== "Sin asignar",
      isEdited: true,
      isAdded: true,
      maxOriginalFormatCol: 6,
      formats,
    };
    state.products.push(newProd);
    state.openProductId = newId;
    recordLocationChange(code, name, "Nuevo producto", location, true);
  }

  saveToStorage();
  populateInventoryFilters();
  updateCounters();
  closeProductModal();
  renderProducts();
}

// ==========================================
// 6. VALIDACIÓN Y EXPORTACIÓN EXCEL
// ==========================================

/**
 * Enruta la acción del botón verde inferior según el modo activo.
 */
function handleFooterExport() {
  if (state.mode === "conway") {
    exportConwayExcel();
  } else {
    checkBeforeExport();
  }
}

/**
 * Comprueba si quedan celdas vacías en el inventario antes de exportar;
 * si no falta ninguna exporta directamente, y si hay huecos muestra el modal de confirmación.
 */
function checkBeforeExport() {
  let untouchedProducts = 0;
  let partialProducts = 0;
  let emptyCellsTotal = 0;

  state.products.forEach((p) => {
    const st = getProductStatus(p);
    if (st === "pending") untouchedProducts++;
    if (st === "partial") partialProducts++;
    p.formats.forEach((f) => {
      if (f.value === null) emptyCellsTotal++;
    });
  });

  if (emptyCellsTotal === 0) {
    exportExcel(false);
    return;
  }

  document.getElementById("modalStats").innerHTML = `
    <div>• <strong>${untouchedProducts}</strong> productos totalmente sin tocar.</div>
    <div>• <strong>${partialProducts}</strong> productos con algún formato secundario vacío.</div>
    <div style="margin-top:6px; color:var(--muted);">Total de celdas vacías: ${emptyCellsTotal}</div>
  `;
  document.getElementById("exportModal").classList.add("show");
}

/**
 * Cierra el modal de revisión previo a la exportación de inventario.
 */
function closeModal() {
  document.getElementById("exportModal").classList.remove("show");
}

/**
 * Limpia filtros y lleva al usuario directamente a la pestaña de productos pendientes.
 */
function goToPending() {
  closeModal();
  document.getElementById("searchInput").value = "";
  document.getElementById("familyFilter").value = "";
  document.getElementById("locationFilter").value = "";
  setStatusFilter("pending");
}

/**
 * Reconstruye el libro Excel original desde Base64 y escribe las cantidades contadas,
 * ubicaciones modificadas y productos nuevos para generar el archivo _COMPLETADO.xlsx.
 * Se parte del libro original para conservar hojas secundarias, cabeceras y columnas ajenas al conteo.
 * @param {boolean} fillZeros Si es true, rellena con 0 las celdas de cantidad vacías.
 * @returns {Promise<void>}
 */
async function exportExcel(fillZeros) {
  closeModal();

  const arrayBuffer = base64ToArrayBuffer(state.workbookBase64);
  const workbook = XLSX.read(arrayBuffer, { type: "array" });
  const worksheet = workbook.Sheets[state.sheetName];

  const ref = worksheet["!ref"] || "A1";
  const range = XLSX.utils.decode_range(ref);
  let maxExistingRow = range.e.r;
  state.products.forEach((p) => {
    if (!p.isAdded && p.rowIndex !== null && p.rowIndex > maxExistingRow) {
      maxExistingRow = p.rowIndex;
    }
  });
  let nextAppendRow = maxExistingRow + 1;
  const locCol =
    typeof state.locationColIndex === "number" ? state.locationColIndex : 4;

  state.products.forEach((p) => {
    const targetRow = p.isAdded ? nextAppendRow++ : p.rowIndex;
    if (targetRow > range.e.r) range.e.r = targetRow;

    if (p.isAdded || p.isEdited) {
      worksheet[XLSX.utils.encode_cell({ r: targetRow, c: 0 })] = {
        t: "s",
        v: p.code,
      };
      worksheet[XLSX.utils.encode_cell({ r: targetRow, c: 1 })] = {
        t: "s",
        v: p.name,
      };
      worksheet[XLSX.utils.encode_cell({ r: targetRow, c: 2 })] = {
        t: "s",
        v: p.family,
      };
      if (p.subFamily) {
        worksheet[XLSX.utils.encode_cell({ r: targetRow, c: 3 })] = {
          t: "s",
          v: p.subFamily,
        };
      } else {
        delete worksheet[XLSX.utils.encode_cell({ r: targetRow, c: 3 })];
      }
    }

    if (p.isAdded || p.isEdited || p.locationModified) {
      const locAddr = XLSX.utils.encode_cell({ r: targetRow, c: locCol });
      if (p.location && p.location !== "Sin asignar") {
        worksheet[locAddr] = { t: "s", v: p.location };
      } else if (p.isEdited) {
        delete worksheet[locAddr];
      }
      if (locCol > range.e.c) range.e.c = locCol;
    }

    // Si se editaron los formatos de un producto existente, limpia las columnas previas
    // para evitar que queden restos de formatos antiguos si se redujo su número.
    if (p.isEdited && !p.isAdded) {
      const maxClearCol = Math.max(
        p.maxOriginalFormatCol || 6,
        6 + p.formats.length * 2 + 1,
      );
      for (let c = 6; c <= maxClearCol; c++) {
        delete worksheet[XLSX.utils.encode_cell({ r: targetRow, c })];
      }
    }

    p.formats.forEach((f, idx) => {
      const qtyCol = p.isAdded || p.isEdited ? 6 + idx * 2 : f.colIndex;
      const unitCol = qtyCol + 1;

      if (p.isAdded || p.isEdited) {
        worksheet[XLSX.utils.encode_cell({ r: targetRow, c: unitCol })] = {
          t: "s",
          v: f.unit,
        };
      }

      let finalVal = f.value;
      if (finalVal === null && fillZeros) finalVal = 0;
      if (finalVal !== null) {
        worksheet[XLSX.utils.encode_cell({ r: targetRow, c: qtyCol })] = {
          t: "n",
          v: finalVal,
        };
      }

      if (unitCol > range.e.c) range.e.c = unitCol;
    });
  });

  worksheet["!ref"] = XLSX.utils.encode_range(range);

  const outFileName =
    state.fileName.replace(/\.xlsx?$/i, "") + "_COMPLETADO.xlsx";
  await shareOrDownloadWorkbook(workbook, outFileName);
}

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

// ==========================================
// 7. MODALES DE AYUDA Y CONTACTO / NOVEDADES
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
 * Genera un resumen textual con artículos sin lugar asignado y cambios de ubicación de la sesión
 * para pegarlo cómodamente en una solicitud de GitHub Issues.
 * @returns {string} Texto formateado o cadena vacía si no hay novedades.
 */
function buildNovedadesSummary() {
  const lines = [];
  if (state.mode === "inventory" && state.products.length) {
    const unassigned = state.products.filter(
      (p) => (p.location || "Sin asignar").toLowerCase() === "sin asignar",
    );
    if (unassigned.length) {
      lines.push("Productos sin lugar asignado:");
      unassigned.forEach((p) => {
        lines.push(`- ${p.code || "S/C"} | ${p.name}`);
      });
    }

    if (state.locationChanges && state.locationChanges.length) {
      if (lines.length) lines.push("");
      lines.push("Nuevos lugares asignados / añadidos en sesión:");
      state.locationChanges.forEach((ch) => {
        lines.push(
          `- ${ch.code || "S/C"} | ${ch.name} -> ${ch.newLoc} (antes: ${ch.oldLoc})`,
        );
      });
    }
  } else if (
    state.mode === "conway" &&
    typeof buildConwayMissingSummary === "function"
  ) {
    return buildConwayMissingSummary();
  }
  return lines.join("\n");
}

/**
 * Abre el modal de contacto/mejoras precargando las novedades de ubicación o artículos Conway sin coeficiente.
 */
async function openContactModal() {
  const summary = buildNovedadesSummary();
  const section = document.getElementById("novedadesSection");
  const titleEl = document.getElementById("novedadesTitle");
  const textarea = document.getElementById("novedadesText");
  const feedback = document.getElementById("copyFeedback");
  feedback.textContent = "";

  if (titleEl) {
    titleEl.textContent =
      state.mode === "conway"
        ? "⚠️ Productos sin coeficiente asignado"
        : "📍 Productos sin asignar / cambios de lugar en esta sesión";
  }

  if (summary) {
    section.style.display = "block";
    textarea.value = summary;
  } else {
    section.style.display = "none";
    textarea.value = "";
  }

  document.getElementById("contactModal").classList.add("show");

  if (state.mode === "conway" && summary) {
    await copyNovedades();
  }
}

/**
 * Cierra el modal de contacto/mejoras.
 */
function closeContactModal() {
  document.getElementById("contactModal").classList.remove("show");
}

/**
 * Copia al portapapeles el resumen de novedades con respaldo para navegadores sin Clipboard API.
 * @returns {Promise<void>}
 */
async function copyNovedades() {
  const textarea = document.getElementById("novedadesText");
  const feedback = document.getElementById("copyFeedback");
  const text = textarea.value;
  if (!text) return;

  const successMsg =
    state.mode === "conway"
      ? "✅ Productos sin coeficiente copiados al portapapeles para pegarlos en la solicitud de cambios en GitHub."
      : "✅ Novedades copiadas al portapapeles.";

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      textarea.select();
      document.execCommand("copy");
    }
    feedback.textContent = successMsg;
  } catch (err) {
    textarea.select();
    document.execCommand("copy");
    feedback.textContent =
      state.mode === "conway" ? successMsg : "✅ Texto seleccionado/copiado.";
  }
}

// ==========================================
// 8. PERSISTENCIA Y UTILIDADES
// ==========================================

/**
 * Persiste el estado actual en localStorage para sobrevivir cierres accidentales o falta de red.
 */
function saveToStorage() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn("Error guardando en localStorage:", err);
  }
}

/**
 * Recupera la sesión guardada al iniciar la app.
 * Si detecta datos de la versión anterior (gestinv_inventario_v1), los migra al formato v2
 * enriqueciendo ubicaciones desde catalog.js para no perder conteos en curso.
 */
function loadFromStorage() {
  let raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      try {
        const legacy = JSON.parse(legacyRaw);
        if (legacy && Array.isArray(legacy.products) && legacy.products.length) {
          state = {
            ...createEmptyState(),
            mode: "inventory",
            fileName: legacy.fileName || "",
            workbookBase64: legacy.workbookBase64 || "",
            sheetName: legacy.sheetName || "Sheet1",
            statusFilter: legacy.statusFilter || "all",
            openProductId: legacy.openProductId || null,
            products: legacy.products.map((p) => {
              const defLoc = lookupDefaultLocation(p.code);
              return {
                ...p,
                location: p.location || defLoc || "Sin asignar",
                isNewLocation: !p.location && !defLoc,
                locationModified: false,
                isEdited: false,
                isAdded: false,
              };
            }),
          };
          saveToStorage();
          localStorage.removeItem(LEGACY_STORAGE_KEY);
          initUI();
          return;
        }
      } catch (e) {
        localStorage.removeItem(LEGACY_STORAGE_KEY);
      }
    }
    showHomeScreen();
    return;
  }

  try {
    const parsed = JSON.parse(raw);
    state = { ...createEmptyState(), ...parsed };
    if (hasActiveSession()) {
      initUI();
    } else {
      showHomeScreen();
    }
  } catch (e) {
    localStorage.removeItem(STORAGE_KEY);
    showHomeScreen();
  }
}

/**
 * Borra la sesión activa de localStorage previa confirmación y vuelve a la pantalla de inicio.
 */
function resetInventory() {
  const msg =
    state.mode === "conway"
      ? "¿Seguro que quieres borrar el pedido Conway actual de la memoria del dispositivo?"
      : "¿Seguro que quieres borrar el inventario actual de la memoria del dispositivo?";
  if (!confirm(msg)) return;
  localStorage.removeItem(STORAGE_KEY);
  state = createEmptyState();
  showHomeScreen();
}

/**
 * Codifica un ArrayBuffer a Base64 para poder almacenarlo como cadena en localStorage.
 * @param {ArrayBuffer} buffer Datos binarios del libro Excel.
 * @returns {string} Cadena Base64.
 */
function arrayBufferToBase64(buffer) {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

/**
 * Decodifica una cadena Base64 a ArrayBuffer para reconstruir el libro Excel al exportar.
 * @param {string} base64 Cadena Base64 almacenada.
 * @returns {ArrayBuffer} Buffer binario.
 */
function base64ToArrayBuffer(base64) {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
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
