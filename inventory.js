/**
 * Módulo de Inventario Mensual (.xlsx).
 * Gestiona la lectura del Excel de inventario, los filtros por familia/lugar/estado,
 * el renderizado de tarjetas interactivas, el alta y edición de productos,
 * la validación y exportación del Excel _COMPLETADO.xlsx y el resumen de novedades.
 */

// Registra bajo qué filtro de ubicación el usuario eligió manualmente un chip en cada producto,
// para respetar su selección sin sobrescribirla en re-renderizados mientras mantenga ese filtro.
const manualLocationOverrides = new Map();
let lastSyncedLocationFilter = "";

/**
 * Normaliza el valor actual del filtro de ubicación y limpia los overrides manuales
 * cuando el usuario cambia de filtro.
 * @returns {string} Filtro actual en minúsculas ("" si está en "Todos los lugares").
 */
function getCurrentLocationFilterKey() {
  const filterEl = document.getElementById("locationFilter");
  const filterKey = filterEl ? filterEl.value.trim().toLowerCase() : "";
  if (filterKey !== lastSyncedLocationFilter) {
    manualLocationOverrides.clear();
    lastSyncedLocationFilter = filterKey;
  }
  return filterKey;
}

/**
 * Devuelve la ubicación activa de un producto multi-ubicación.
 * Si hay un filtro de ubicación específico activo y coincide con alguna de sus zonas,
 * lo preselecciona salvo que el usuario haya cambiado de chip manualmente para ese filtro.
 * @param {Object} product Producto de Inventario Mensual.
 * @param {string[]} [locs] Lista de ubicaciones válidas del producto.
 * @returns {string|null} Ubicación activa seleccionada.
 */
function getActiveProductLocation(product, locs = getProductLocations(product)) {
  if (!product || !Array.isArray(locs) || locs.length === 0) return null;

  const filterKey = getCurrentLocationFilterKey();
  if (filterKey) {
    const matchedLoc = locs.find((loc) => loc.toLowerCase() === filterKey);
    if (matchedLoc && manualLocationOverrides.get(product.id) !== filterKey) {
      return matchedLoc;
    }
  }

  return product.activeLocation && locs.includes(product.activeLocation)
    ? product.activeLocation
    : locs[0];
}

// ==========================================
// 1. LECTURA DEL EXCEL DE INVENTARIO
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
  if (
    typeof isFirebaseSyncActive === "function" &&
    isFirebaseSyncActive() &&
    ((typeof isCloudUploadLocked === "function" && isCloudUploadLocked("inventory")) ||
      (state.mode === "inventory" && state.active === true))
  ) {
    if (typeof showToast === "function") {
      showToast(
        "Ya hay una sesión activa en la nube. Debes finalizarla antes de subir un nuevo Excel.",
        5000,
      );
    }
    return false;
  }

  let workbook;
  try {
    workbook = XLSX.read(arrayBuffer, { type: "array", sheetRows: 5001 });
  } catch (err) {
    console.warn("Error leyendo Excel de inventario:", err);
    alert(
      "No se pudo leer el archivo Excel. Comprueba que no esté corrupto o protegido con contraseña y que sea un .xlsx o .xls válido.",
    );
    return false;
  }

  const firstSheetName = workbook.SheetNames && workbook.SheetNames[0];
  const worksheet = firstSheetName ? workbook.Sheets[firstSheetName] : null;
  if (!worksheet) {
    alert("El archivo Excel no contiene ninguna hoja válida.");
    return false;
  }

  const base64 = arrayBufferToBase64(arrayBuffer);

  const rows = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: null,
  });

  if (rows.length < 2) {
    alert(
      "El archivo Excel parece estar vacío o no cumple el formato obligatorio.\n\n" +
        "El Excel de Inventario Mensual es aportado por uno de los supervisores de la empresa:\n" +
        "- Fila 1: encabezados con los nombres de los campos.\n" +
        "- Columnas A a F: Cód. Artículo, Nombre artículo, Familia, SubFamilia, Cód. Barras y Localización.\n" +
        "- A partir de la columna G: pares de Cantidad y Unidad.\n\n" +
        "Cualquier otro formato distinto no será leído ni entendido por la app.",
    );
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
            ? parseSpanishDecimal(existingQty)
            : null;
        formats.push({
          colIndex: c,
          unit: String(unitLabel).trim(),
          value: parsedQty !== null && Number.isFinite(parsedQty) ? parsedQty : null,
        });
        maxOriginalFormatCol = Math.max(maxOriginalFormatCol, c + 1);
      }
    }

    const idSuffix = `_${r}`;
    const safeCodePart = (code || "row")
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, Math.max(1, 64 - idSuffix.length));
    const safeId =
      typeof sanitizeEntityId === "function"
        ? sanitizeEntityId(`${safeCodePart}${idSuffix}`, "prod", r)
        : `${safeCodePart || "row"}${idSuffix}`;

    parsedProducts.push({
      id: safeId,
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

  if (!parsedProducts.length) {
    alert(
      "No se encontraron productos válidos en el archivo.\n\n" +
        "Recuerda usar el Excel de Inventario Mensual aportado por un supervisor:\n" +
        "- Fila 1: encabezados.\n" +
        "- Columnas A a F: Cód. Artículo, Nombre artículo, Familia, SubFamilia, Cód. Barras y Localización.\n" +
        "- Desde la columna G: pares de Cantidad y Unidad.\n\n" +
        "Cualquier otro formato distinto no será leído ni entendido por la app.",
    );
    return false;
  }

  const sessionId =
    typeof generateSyncSessionId === "function"
      ? generateSyncSessionId("inv")
      : typeof generateUniqueId === "function"
        ? generateUniqueId("inv")
        : `inv_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  setState({
    mode: "inventory",
    active: true,
    sessionId,
    fileName,
    workbookBase64: base64,
    sheetName: firstSheetName,
    locationColIndex,
    products: parsedProducts,
    conwayItems: [],
    statusFilter: "all",
    openProductId: parsedProducts.length > 0 ? parsedProducts[0].id : null,
    locationChanges: [],
  });

  manualLocationOverrides.clear();
  initUI();
  return true;
}

// ==========================================
// 2. FILTROS, CONTADORES Y RENDERIZADO DE TARJETAS
// ==========================================

/**
 * Rellena dinámicamente los desplegables de Familia y Lugar a partir de los productos cargados.
 * Separa ubicaciones compuestas (" / ") para permitir filtrar por cada zona de forma individual.
 */
function populateInventoryFilters() {
  const products = getInventoryProducts();
  const familySelect = document.getElementById("familyFilter");
  const prevFamily = familySelect.value;
  const families = [
    ...new Set(products.map((p) => p.family || "Sin familia")),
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

  products.forEach((p) => {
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
 * Devuelve cuántos slots de conteo tiene rellenados y totales un producto.
 * En productos con 2+ ubicaciones cuenta cada pareja (ubicación, formato).
 * @param {Object} product Producto de state.products.
 * @returns {{filled: number, total: number}} Conteo de progreso.
 */
function getProductProgressCounts(product) {
  const formats = Array.isArray(product?.formats) ? product.formats : [];
  if (!formats.length) return { filled: 0, total: 0 };

  if (typeof isMultiLocationProduct === "function" && isMultiLocationProduct(product)) {
    const locs = getProductLocations(product);
    let filled = 0;
    const total = locs.length * formats.length;
    locs.forEach((loc) => {
      const arr = product.countsByLocation?.[loc] || [];
      formats.forEach((_, idx) => {
        const val = arr[idx];
        if (val !== null && val !== undefined && !isNaN(val)) {
          filled++;
        }
      });
    });
    return { filled, total };
  }

  const filled = formats.filter(
    (f) => f.value !== null && f.value !== undefined && !isNaN(f.value),
  ).length;
  return { filled, total: formats.length };
}

/**
 * Calcula el estado real de conteo de un producto de inventario.
 * Un producto solo pasa a "completed" si todas sus casillas de formato (y de todas sus
 * ubicaciones si es multi-ubicación) tienen número válido; si tiene alguna rellena y otra
 * vacía queda en "partial" para seguir visible en Pendientes.
 * @param {Object} product Producto de state.products.
 * @returns {"pending"|"partial"|"completed"} Estado del producto.
 */
function getProductStatus(product) {
  const { filled, total } = getProductProgressCounts(product);
  if (total === 0) return "completed";
  if (filled === 0) return "pending";
  if (filled < total) return "partial";
  return "completed";
}

/**
 * Calcula el estado de conteo de una ubicación concreta dentro de un producto multi-ubicación.
 * @param {Object} product Producto multi-ubicación.
 * @param {string} loc Nombre de la ubicación.
 * @returns {"pending"|"partial"|"completed"} Estado individual de esa ubicación.
 */
function getLocationSlotStatus(product, loc) {
  const formats = Array.isArray(product?.formats) ? product.formats : [];
  if (!formats.length) return "completed";
  const arr = product.countsByLocation?.[loc] || [];
  let filled = 0;
  formats.forEach((_, idx) => {
    const val = arr[idx];
    if (val !== null && val !== undefined && !isNaN(val)) filled++;
  });
  if (filled === 0) return "pending";
  if (filled < formats.length) return "partial";
  return "completed";
}

/**
 * Genera el HTML del desglose por ubicación y suma total automática de un producto multi-ubicación.
 * @param {Object} product Producto multi-ubicación.
 * @returns {string} HTML listo para insertar en la tarjeta.
 */
function buildMultiLocationBreakdownHtml(product) {
  const locs = getProductLocations(product);
  const formats = Array.isArray(product.formats) ? product.formats : [];
  if (locs.length < 2 || !formats.length) return "";
  const safeId = escapeHtml(
    typeof sanitizeEntityId === "function"
      ? sanitizeEntityId(product.id, "prod", 0)
      : product.id,
  );

  if (formats.length === 1) {
    const totalVal = formats[0].value;
    const parts = locs.map((loc) => {
      const val = product.countsByLocation?.[loc]?.[0];
      const display =
        val !== null && val !== undefined && !isNaN(val)
          ? formatSpanishDecimal(val)
          : "—";
      return `<span class="breakdown-part"><strong>${escapeHtml(loc)}:</strong> ${escapeHtml(String(display))}</span>`;
    });
    const totalDisplay =
      totalVal !== null && totalVal !== undefined && !isNaN(totalVal)
        ? formatSpanishDecimal(totalVal)
        : "—";
    return `
      <div class="multi-loc-breakdown" id="breakdown_${safeId}">
        <div class="breakdown-row">
          ${parts.join('<span class="breakdown-sep">|</span>')}
          <span class="breakdown-total">→ Total: <strong>${escapeHtml(String(totalDisplay))}</strong></span>
        </div>
      </div>
    `;
  }

  const rows = formats.map((f, fIdx) => {
    const parts = locs.map((loc) => {
      const val = product.countsByLocation?.[loc]?.[fIdx];
      const display =
        val !== null && val !== undefined && !isNaN(val)
          ? formatSpanishDecimal(val)
          : "—";
      return `<span class="breakdown-part"><strong>${escapeHtml(loc)}:</strong> ${escapeHtml(String(display))}</span>`;
    });
    const totalVal = f.value;
    const totalDisplay =
      totalVal !== null && totalVal !== undefined && !isNaN(totalVal)
        ? formatSpanishDecimal(totalVal)
        : "—";
    return `
      <div class="breakdown-row">
        <span class="breakdown-unit">${escapeHtml(f.unit)}:</span>
        ${parts.join('<span class="breakdown-sep">|</span>')}
        <span class="breakdown-total">→ Total: <strong>${escapeHtml(String(totalDisplay))}</strong></span>
      </div>
    `;
  });

  return `<div class="multi-loc-breakdown" id="breakdown_${safeId}">${rows.join("")}</div>`;
}

/**
 * Actualiza los contadores de las pestañas Todos / Pendientes / Contados en Inventario.
 */
function updateCounters() {
  const products = getInventoryProducts();
  let pending = 0;
  let done = 0;
  products.forEach((p) => {
    const st = getProductStatus(p);
    if (st === "completed") done++;
    else pending++; // pending y partial cuentan en Pendientes
  });
  document.getElementById("countAll").textContent = products.length;
  document.getElementById("countPending").textContent = pending;
  document.getElementById("countDone").textContent = done;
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
 * Determina si un producto de Inventario Mensual fue añadido manualmente a posteriori
 * (no proviene del archivo Excel importado).
 * @param {Object} product Producto de Inventario Mensual.
 * @returns {boolean} true si fue añadido manualmente.
 */
function isManuallyAddedProduct(product) {
  if (!product) return false;
  if (product.isAdded === true) return true;
  if (product.isAdded === false) return false;
  return (
    (product.rowIndex === null || product.rowIndex === undefined) &&
    String(product.id || "").startsWith("added_")
  );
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
  getCurrentLocationFilterKey();

  const filtered = getInventoryProducts().filter((p) => {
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
      if (typeof normalizeProductLocationCounts === "function") {
        normalizeProductLocationCounts(p);
      }
      const status = getProductStatus(p);
      const isOpen = state.openProductId === p.id;
      const progress = getProductProgressCounts(p);
      const badge = getBadgeInfo(status, progress.filled, progress.total);

      const locLabel = p.location || "Sin asignar";
      const isUnassigned =
        locLabel.toLowerCase() === "sin asignar" || p.isNewLocation;
      const isMultiLoc =
        typeof isMultiLocationProduct === "function" && isMultiLocationProduct(p);
      const locs = isMultiLoc ? getProductLocations(p) : [];
      const activeLoc = isMultiLoc ? getActiveProductLocation(p, locs) : null;

      const safeProdId = escapeHtml(
        typeof sanitizeEntityId === "function"
          ? sanitizeEntityId(p.id, "prod", 0)
          : p.id,
      );
      const locPillHtml = `<span class="loc-pill ${isUnassigned ? "unassigned" : ""}">📍 ${escapeHtml(locLabel)}${locLabel.toLowerCase() === "sin asignar" ? " · Nuevo" : ""}</span>`;

      const locSelectorHtml = isMultiLoc
        ? `
          <div class="multi-loc-selector" role="tablist" aria-label="Seleccionar ubicación de conteo">
            ${locs
              .map((loc, locIdx) => {
                const slotStatus = getLocationSlotStatus(p, loc);
                const isActive = loc === activeLoc;
                const dot =
                  slotStatus === "completed"
                    ? "✓"
                    : slotStatus === "partial"
                      ? "•"
                      : "";
                return `<button
                  type="button"
                  role="tab"
                  aria-selected="${isActive ? "true" : "false"}"
                  class="multi-loc-chip status-${slotStatus} ${isActive ? "active" : ""}"
                  data-inv-action="select-loc"
                  data-prod-id="${safeProdId}"
                  data-loc-idx="${locIdx}"
                >${escapeHtml(loc)}${dot ? ` <span class="chip-mark">${dot}</span>` : ""}</button>`;
              })
              .join("")}
          </div>
        `
        : "";

      const inputsHtml = p.formats
        .map((f, idx) => {
          const inputVal = isMultiLoc
            ? p.countsByLocation?.[activeLoc]?.[idx] ?? null
            : f.value;
          const labelText = isMultiLoc
            ? `${f.unit} · ${activeLoc}`
            : f.unit;
          return `
      <div class="unit-field">
        <label>${escapeHtml(labelText)}</label>
        <input
          type="text"
          inputmode="decimal"
          placeholder="—"
          value="${inputVal !== null && inputVal !== undefined ? formatSpanishDecimal(inputVal) : ""}"
          data-inv-field="qty"
          data-prod-id="${safeProdId}"
          data-format-idx="${idx}"
        />
      </div>
    `;
        })
        .join("");

      const breakdownHtml = isMultiLoc
        ? buildMultiLocationBreakdownHtml(p)
        : "";

      const clearBtnLabel = isMultiLoc ? "Limpiar zona" : "Limpiar";
      const zeroBtnLabel = isMultiLoc
        ? "0️⃣ Zona a 0"
        : "0️⃣ Marcar vacíos a 0";
      const isManual = isManuallyAddedProduct(p);
      const deleteBtnHtml = isManual
        ? `<button type="button" class="btn btn-outline btn-sm" data-inv-action="delete" data-prod-id="${safeProdId}" title="Eliminar este producto manual del Inventario Mensual">🗑️ Eliminar</button>`
        : "";

      return `
      <div class="product-card ${status} ${isOpen ? "open" : ""}" id="card_${safeProdId}">
        <div class="card-header" data-inv-action="toggle" data-prod-id="${safeProdId}">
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
          ${locSelectorHtml}
          <div class="unit-grid">${inputsHtml}</div>
          ${breakdownHtml}
          <div class="card-actions">
            <button type="button" class="btn btn-outline btn-sm" data-inv-action="edit" data-prod-id="${safeProdId}">✏️ Editar</button>
            ${deleteBtnHtml}
            <button type="button" class="btn btn-outline btn-sm" data-inv-action="clear" data-prod-id="${safeProdId}">${clearBtnLabel}</button>
            <button type="button" class="btn btn-primary btn-sm" data-inv-action="zero" data-prod-id="${safeProdId}">${zeroBtnLabel}</button>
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
 * Cambia la ubicación activa seleccionada en una tarjeta multi-ubicación
 * para editar únicamente el conteo de esa zona sin afectar a las demás.
 * @param {string} prodId Identificador del producto.
 * @param {number} locIdx Índice dentro de getProductLocations(prod).
 */
function selectProductLocation(prodId, locIdx) {
  const prod = findInventoryProduct(prodId);
  if (!prod) return;
  const locs = getProductLocations(prod);
  if (!locs[locIdx]) return;
  prod.activeLocation = locs[locIdx];
  const filterKey = getCurrentLocationFilterKey();
  if (filterKey) {
    manualLocationOverrides.set(prod.id, filterKey);
  } else {
    manualLocationOverrides.delete(prod.id);
  }
  renderProducts();
}

/**
 * Actualiza el valor de un formato del producto (o de su ubicación activa si es multi-ubicación)
 * y persiste el progreso de forma local y granular en Firestore.
 * Con silent = true (durante oninput) actualiza solo la clase, badge, chips y desglose de la tarjeta
 * para evitar reconstruir el DOM y perder el foco mientras el usuario teclea.
 * @param {string} prodId Identificador del producto.
 * @param {number} formatIdx Índice del formato dentro de prod.formats.
 * @param {string|number|null} rawVal Valor introducido.
 * @param {boolean} [silent=false] Si es true, evita el re-renderizado completo.
 */
function updateValue(prodId, formatIdx, rawVal, silent = false) {
  const prod = findInventoryProduct(prodId);
  if (!prod || !prod.formats[formatIdx]) return;

  let parsedVal = null;
  if (rawVal !== "" && rawVal !== null) {
    const num = parseSpanishDecimal(rawVal);
    parsedVal = num === null ? null : Math.max(0, num);
  }

  const isMultiLoc =
    typeof isMultiLocationProduct === "function" && isMultiLocationProduct(prod);
  let activeLoc = null;

  if (isMultiLoc) {
    normalizeProductLocationCounts(prod);
    const locs = getProductLocations(prod);
    activeLoc = getActiveProductLocation(prod, locs);
    prod.activeLocation = activeLoc;
    if (!prod.countsByLocation[activeLoc]) {
      prod.countsByLocation[activeLoc] = prod.formats.map(() => null);
    }
    prod.countsByLocation[activeLoc][formatIdx] = parsedVal;
    recomputeMultiLocationTotals(prod);
  } else {
    prod.formats[formatIdx].value = parsedVal;
  }

  const dupCodes =
    typeof findDuplicateProductCodes === "function"
      ? findDuplicateProductCodes(getInventoryProducts())
      : new Set();
  const countKey =
    typeof buildInventoryCountKey === "function"
      ? buildInventoryCountKey(
          prod,
          formatIdx,
          isMultiLoc ? activeLoc : null,
          dupCodes.has(String(prod.code || "").trim()),
        )
      : undefined;

  saveToStorage({ countKey, countValue: parsedVal });
  updateCounters();

  if (!silent) {
    renderProducts();
  } else {
    const card = document.getElementById(`card_${prodId}`);
    if (card) {
      const status = getProductStatus(prod);
      card.className = `product-card ${status} open`;
      const badgeEl = card.querySelector(".badge");
      const progress = getProductProgressCounts(prod);
      const badge = getBadgeInfo(status, progress.filled, progress.total);
      if (badgeEl) {
        badgeEl.textContent = badge.text;
        badgeEl.className = badge.cls;
      }
      if (isMultiLoc) {
        const breakdownEl = document.getElementById(`breakdown_${prodId}`);
        if (breakdownEl) {
          breakdownEl.outerHTML = buildMultiLocationBreakdownHtml(prod);
        }
        const locs = getProductLocations(prod);
        const chips = card.querySelectorAll(".multi-loc-chip");
        chips.forEach((chip, idx) => {
          const loc = locs[idx];
          if (!loc) return;
          const slotStatus = getLocationSlotStatus(prod, loc);
          const isActive = loc === activeLoc;
          chip.className = `multi-loc-chip status-${slotStatus} ${isActive ? "active" : ""}`;
          const dot =
            slotStatus === "completed"
              ? "✓"
              : slotStatus === "partial"
                ? "•"
                : "";
          chip.innerHTML = `${escapeHtml(loc)}${dot ? ` <span class="chip-mark">${dot}</span>` : ""}`;
        });
      }
    }
  }
}

/**
 * Rellena con 0 únicamente las casillas vacías de un producto (o de la ubicación activa
 * en productos multi-ubicación para no alterar el conteo de otros compañeros).
 * @param {string} prodId Identificador del producto.
 */
function setAllZero(prodId) {
  const prod = findInventoryProduct(prodId);
  if (!prod) return;
  const dupCodes =
    typeof findDuplicateProductCodes === "function"
      ? findDuplicateProductCodes(getInventoryProducts())
      : new Set();
  const hasDup = dupCodes.has(String(prod.code || "").trim());
  const countsPatch = {};

  if (typeof isMultiLocationProduct === "function" && isMultiLocationProduct(prod)) {
    normalizeProductLocationCounts(prod);
    const locs = getProductLocations(prod);
    const activeLoc = getActiveProductLocation(prod, locs);
    prod.activeLocation = activeLoc;
    prod.countsByLocation[activeLoc] = prod.countsByLocation[activeLoc].map((v, idx) => {
      if (v === null || v === undefined) {
        if (typeof buildInventoryCountKey === "function") {
          countsPatch[buildInventoryCountKey(prod, idx, activeLoc, hasDup)] = 0;
        }
        return 0;
      }
      return v;
    });
    recomputeMultiLocationTotals(prod);
  } else {
    prod.formats.forEach((f, idx) => {
      if (f.value === null) {
        f.value = 0;
        if (typeof buildInventoryCountKey === "function") {
          countsPatch[buildInventoryCountKey(prod, idx, null, hasDup)] = 0;
        }
      }
    });
  }
  saveToStorage({ countsPatch });
  updateCounters();
  renderProducts();
}

/**
 * Vacía todas las cantidades introducidas de un producto (o solo las de la ubicación
 * activa cuando el producto es multi-ubicación).
 * @param {string} prodId Identificador del producto.
 */
function clearProduct(prodId) {
  const prod = findInventoryProduct(prodId);
  if (!prod) return;
  const dupCodes =
    typeof findDuplicateProductCodes === "function"
      ? findDuplicateProductCodes(getInventoryProducts())
      : new Set();
  const hasDup = dupCodes.has(String(prod.code || "").trim());
  const countsPatch = {};

  if (typeof isMultiLocationProduct === "function" && isMultiLocationProduct(prod)) {
    normalizeProductLocationCounts(prod);
    const locs = getProductLocations(prod);
    const activeLoc = getActiveProductLocation(prod, locs);
    prod.activeLocation = activeLoc;
    prod.countsByLocation[activeLoc] = prod.formats.map((_, idx) => {
      if (typeof buildInventoryCountKey === "function") {
        countsPatch[buildInventoryCountKey(prod, idx, activeLoc, hasDup)] = null;
      }
      return null;
    });
    recomputeMultiLocationTotals(prod);
  } else {
    prod.formats.forEach((f, idx) => {
      f.value = null;
      if (typeof buildInventoryCountKey === "function") {
        countsPatch[buildInventoryCountKey(prod, idx, null, hasDup)] = null;
      }
    });
  }
  saveToStorage({ countsPatch });
  updateCounters();
  renderProducts();
}

/**
 * Elimina un producto añadido manualmente en Inventario Mensual previa confirmación.
 * Impide borrar productos originales del Excel importado, limpia sus conteos/flags
 * asociados en almacenamiento local y sincroniza el borrado con Firestore.
 * @param {string} prodId Identificador del producto manual.
 */
function deleteManualProduct(prodId) {
  const prod = findInventoryProduct(prodId);
  if (!prod || !isManuallyAddedProduct(prod)) return;

  if (
    !confirm(
      `¿Seguro que quieres eliminar el producto manual "${prod.name}" del Inventario Mensual?`,
    )
  ) {
    return;
  }

  const removed =
    typeof removeManualInventoryProduct === "function"
      ? removeManualInventoryProduct(prodId)
      : null;
  if (!removed) return;

  manualLocationOverrides.delete(prodId);
  if (typeof lastFocusedInput !== "undefined" && state.openProductId === null) {
    lastFocusedInput = null;
  }

  populateInventoryFilters();
  updateCounters();
  renderProducts();
  if (typeof showToast === "function") {
    showToast("Producto eliminado");
  }
}

// ==========================================
// 3. AÑADIR Y EDITAR PRODUCTOS DE INVENTARIO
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
    <input type="text" inputmode="decimal" class="fmt-val" placeholder="Cant. (opcional)" value="${value !== null && value !== undefined && value !== "" ? formatSpanishDecimal(value) : ""}" />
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
  const codeInput = document.getElementById("prodFormCode");
  codeInput.value = "";
  codeInput.required = false;
  codeInput.placeholder = "Ej: 0103 (vacío = código automático)";
  const codeLabel = document.querySelector('label[for="prodFormCode"]');
  if (codeLabel) codeLabel.textContent = "Cód. Artículo (opcional)";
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
  const prod = findInventoryProduct(prodId);
  if (!prod) return;

  document.getElementById("productModalTitle").textContent =
    "✏️ Editar producto";
  document.getElementById("prodFormMode").value = "edit";
  document.getElementById("prodFormId").value = prod.id;
  const codeInput = document.getElementById("prodFormCode");
  codeInput.value = prod.code;
  codeInput.required = false;
  codeInput.placeholder = "Ej: 0103 (vacío = conservar actual)";
  const codeLabel = document.querySelector('label[for="prodFormCode"]');
  if (codeLabel) codeLabel.textContent = "Cód. Artículo";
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
 * Valida y guarda un producto nuevo o editado desde el formulario modal de Inventario.
 * @param {SubmitEvent} e Evento submit del formulario.
 */
function saveProductForm(e) {
  e.preventDefault();
  const mode = document.getElementById("prodFormMode").value;
  const prodId = document.getElementById("prodFormId").value;

  const codeRaw = document.getElementById("prodFormCode").value.trim();
  const name = document.getElementById("prodFormName").value.trim();
  const familyRaw = document.getElementById("prodFormFamily").value.trim();
  const family = familyRaw || "Sin familia";
  const subFamily = document.getElementById("prodFormSubFamily").value.trim();
  const locRaw = document.getElementById("prodFormLocation").value.trim();
  const location = locRaw ? normalizeLocationString(locRaw) : "Sin asignar";

  if (!name) {
    alert("El nombre del producto es obligatorio.");
    return;
  }

  let finalCode = codeRaw;
  let shouldValidateCode = Boolean(codeRaw);
  if (mode === "edit") {
    const existingProd = findInventoryProduct(prodId);
    if (!existingProd) return;
    const originalCode = String(existingProd.code || "").trim();
    finalCode = codeRaw || originalCode;
    shouldValidateCode = Boolean(codeRaw && codeRaw !== originalCode);
  }

  if (
    shouldValidateCode &&
    (typeof hasInvalidFirestoreKeyChars === "function"
      ? hasInvalidFirestoreKeyChars(codeRaw)
      : /[./*[\]~]/.test(codeRaw))
  ) {
    if (typeof showToast === "function") {
      showToast(
        "⚠️ Código no válido: no puede contener los caracteres . / * [ ] ~",
        4500,
      );
    }
    return;
  }

  if (mode !== "edit" && !finalCode) {
    finalCode =
      typeof generateUniqueId === "function"
        ? generateUniqueId("MAN")
        : `MAN_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    shouldValidateCode = true;
  }

  if (
    shouldValidateCode &&
    (typeof isValidFirestoreDailyKey === "function"
      ? !isValidFirestoreDailyKey(finalCode)
      : finalCode === "__proto__" ||
        finalCode === "constructor" ||
        finalCode === "prototype" ||
        /[./*[\]~]/.test(finalCode) ||
        /^__.*__$/.test(finalCode))
  ) {
    if (typeof showToast === "function") {
      showToast(
        "⚠️ Código no permitido: evita palabras reservadas o los caracteres . / * [ ] ~",
        4500,
      );
    }
    return;
  }

  const formatRows = [...document.querySelectorAll("#formatsList .format-row")];
  const formats = [];
  for (let i = 0; i < formatRows.length; i++) {
    const unit = formatRows[i].querySelector(".fmt-unit").value.trim();
    const valRaw = formatRows[i].querySelector(".fmt-val").value.trim();
    if (!unit) {
      alert("Todos los formatos deben tener un nombre (ej: Unidad, Caja...).");
      return;
    }
    const valNum = valRaw === "" ? null : parseSpanishDecimal(valRaw);
    if (valRaw !== "" && valNum === null) {
      alert(
        "Introduce una cantidad numérica válida (puedes usar coma o punto para decimales).",
      );
      return;
    }
    formats.push({
      colIndex: 6 + i * 2,
      unit,
      value: valNum !== null ? Math.max(0, valNum) : null,
    });
  }

  if (mode === "edit") {
    const prod = findInventoryProduct(prodId);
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
      recordLocationChange(finalCode, name, oldLocation, location, prod.isAdded);
    }

    const wasMultiLoc =
      typeof isMultiLocationProduct === "function" && isMultiLocationProduct(prod);
    const prevCountsByLocation = wasMultiLoc ? prod.countsByLocation : null;

    prod.code = finalCode;
    prod.name = name;
    prod.family = family;
    prod.subFamily = subFamily;
    prod.location = location;
    prod.isNewLocation = location === "Sin asignar";
    prod.formats = formats;
    if (prevCountsByLocation) {
      prod.countsByLocation = prevCountsByLocation;
    }
    if (typeof normalizeProductLocationCounts === "function") {
      const nowMulti = isMultiLocationProduct(prod);
      if (wasMultiLoc && nowMulti) {
        normalizeProductLocationCounts(prod, false);
      } else {
        normalizeProductLocationCounts(prod, true);
      }
    }
    prod.isEdited = true;
  } else {
    const newId =
      typeof generateUniqueId === "function"
        ? generateUniqueId("added")
        : `added_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const newProd = {
      id: newId,
      rowIndex: null,
      code: finalCode,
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
    if (typeof normalizeProductLocationCounts === "function") {
      normalizeProductLocationCounts(newProd, true);
    }
    state.products.push(newProd);
    state.openProductId = newId;
    recordLocationChange(finalCode, name, "Nuevo producto", location, true);
  }

  saveToStorage({ metadataChanged: true });
  populateInventoryFilters();
  updateCounters();
  closeProductModal();
  renderProducts();
}

// ==========================================
// 4. VALIDACIÓN Y EXPORTACIÓN EXCEL/PDF DE INVENTARIO
// ==========================================

let pendingInventoryExportFormat = "excel";

/**
 * Comprueba si quedan celdas vacías en el inventario antes de exportar;
 * si no falta ninguna pasa a la revisión de cambios del catálogo y exporta,
 * y si hay huecos muestra el modal de confirmación recordando el formato (Excel o PDF).
 * @param {"excel"|"pdf"} [format="excel"] Formato de exportación solicitado.
 */
function checkBeforeExport(format = "excel") {
  pendingInventoryExportFormat = format === "pdf" ? "pdf" : "excel";
  const formatLabel = pendingInventoryExportFormat === "pdf" ? "PDF" : "Excel";

  let untouchedProducts = 0;
  let partialProducts = 0;
  let emptyCellsTotal = 0;

  getInventoryProducts().forEach((p) => {
    const st = getProductStatus(p);
    if (st === "pending") untouchedProducts++;
    if (st === "partial") partialProducts++;
    const progress = getProductProgressCounts(p);
    emptyCellsTotal += Math.max(0, progress.total - progress.filled);
  });

  if (emptyCellsTotal === 0) {
    confirmInventoryExport(false);
    return;
  }

  const descEl = document.getElementById("modalDesc");
  if (descEl) {
    descEl.textContent = `Se han detectado celdas de cantidad sin rellenar en el inventario antes de exportar a ${formatLabel}:`;
  }
  const zeroBtn = document.getElementById("inventoryExportZeroBtn");
  const blankBtn = document.getElementById("inventoryExportBlankBtn");
  if (zeroBtn) {
    zeroBtn.textContent = `0️⃣ Rellenar vacíos con 0 y Exportar ${formatLabel}`;
  }
  if (blankBtn) {
    blankBtn.textContent = `📄 Exportar ${formatLabel} dejando vacíos en blanco`;
  }

  document.getElementById("modalStats").innerHTML = `
    <div>• <strong>${untouchedProducts}</strong> productos totalmente sin tocar.</div>
    <div>• <strong>${partialProducts}</strong> productos con algún formato secundario vacío.</div>
    <div style="margin-top:6px; color:var(--muted);">Total de celdas vacías: ${emptyCellsTotal}</div>
  `;
  document.getElementById("exportModal").classList.add("show");
}

/**
 * Ejecuta la exportación de Inventario en el formato elegido previa revisión de novedades
 * o cambios respecto a catalog.json mediante el modal compartido.
 * @param {boolean} fillZeros Si es true, rellena con 0 las casillas vacías.
 */
function confirmInventoryExport(fillZeros) {
  closeModal();
  const format = pendingInventoryExportFormat === "pdf" ? "pdf" : "excel";
  const executeExport = () =>
    format === "pdf"
      ? exportInventoryPdf(fillZeros)
      : exportExcel(fillZeros);

  if (typeof runExportWithChangesCheck === "function") {
    runExportWithChangesCheck("inventory", format, executeExport);
  } else {
    executeExport();
  }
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

  if (!state.workbookBase64) {
    showToast(
      "⚠️ Este dispositivo no dispone del archivo Excel original (demasiado grande para sincronizarse). Puedes exportar el inventario en PDF.",
      6500,
    );
    return;
  }

  const products = getInventoryProducts();
  let workbook;
  try {
    const arrayBuffer = base64ToArrayBuffer(state.workbookBase64);
    workbook = XLSX.read(arrayBuffer, { type: "array" });
  } catch (err) {
    console.warn("Error leyendo el libro Excel almacenado:", err);
    showToast(
      "⚠️ No se pudo leer el archivo Excel original en este dispositivo. Puedes exportar el inventario en PDF.",
      6500,
    );
    return;
  }
  const worksheet = workbook.Sheets[state.sheetName];
  if (!worksheet) {
    showToast(
      "⚠️ No se encontró la hoja original del archivo Excel en este dispositivo. Puedes exportar el inventario en PDF.",
      6500,
    );
    return;
  }

  const ref = worksheet["!ref"] || "A1";
  const range = XLSX.utils.decode_range(ref);
  let maxExistingRow = range.e.r;
  products.forEach((p) => {
    if (!p.isAdded && p.rowIndex !== null && p.rowIndex > maxExistingRow) {
      maxExistingRow = p.rowIndex;
    }
  });
  let nextAppendRow = maxExistingRow + 1;
  const locCol =
    typeof state.locationColIndex === "number" ? state.locationColIndex : 4;

  products.forEach((p) => {
    if (
      typeof isMultiLocationProduct === "function" &&
      isMultiLocationProduct(p)
    ) {
      normalizeProductLocationCounts(p);
    }
    const targetRow = p.isAdded ? nextAppendRow++ : p.rowIndex;
    if (targetRow > range.e.r) range.e.r = targetRow;

    if (p.isAdded || p.isEdited) {
      worksheet[XLSX.utils.encode_cell({ r: targetRow, c: 0 })] = {
        t: "s",
        v: sanitizeExcelText(p.code),
      };
      worksheet[XLSX.utils.encode_cell({ r: targetRow, c: 1 })] = {
        t: "s",
        v: sanitizeExcelText(p.name),
      };
      worksheet[XLSX.utils.encode_cell({ r: targetRow, c: 2 })] = {
        t: "s",
        v: sanitizeExcelText(p.family),
      };
      if (p.subFamily) {
        worksheet[XLSX.utils.encode_cell({ r: targetRow, c: 3 })] = {
          t: "s",
          v: sanitizeExcelText(p.subFamily),
        };
      } else {
        delete worksheet[XLSX.utils.encode_cell({ r: targetRow, c: 3 })];
      }
    }

    if (p.isAdded || p.isEdited || p.locationModified) {
      const locAddr = XLSX.utils.encode_cell({ r: targetRow, c: locCol });
      if (p.location && p.location !== "Sin asignar") {
        worksheet[locAddr] = { t: "s", v: sanitizeExcelText(p.location) };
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
          v: sanitizeExcelText(f.unit),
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

  const baseName = state.fileName
    ? state.fileName.replace(/\.xlsx?$/i, "")
    : "inventario";
  const outFileName = sanitizeFileName(
    `${baseName}_COMPLETADO.xlsx`,
    "inventario_COMPLETADO.xlsx",
  );
  await shareOrDownloadWorkbook(workbook, outFileName);
}

// ==========================================
// 5. RESUMEN DE NOVEDADES SIN UBICACIÓN
// ==========================================

/**
 * Genera el resumen textual con artículos sin lugar asignado y cambios de ubicación
 * registrados en la sesión de Inventario para reportarlos en GitHub Issues.
 * @returns {string} Texto formateado o cadena vacía si no hay novedades.
 */
function buildInventoryNovedadesSummary() {
  const lines = [];
  const products = getInventoryProducts();
  if (!products.length) return "";

  const unassigned = products.filter(
    (p) => (p.location || "Sin asignar").toLowerCase() === "sin asignar",
  );
  if (unassigned.length) {
    lines.push("Productos sin lugar asignado:");
    unassigned.forEach((p) => {
      lines.push(`- ${p.code || "S/C"} | ${p.name}`);
    });
  }

  const locationChanges = getLocationChanges();
  if (locationChanges.length) {
    if (lines.length) lines.push("");
    lines.push("Nuevos lugares asignados / añadidos en sesión:");
    locationChanges.forEach((ch) => {
      lines.push(
        `- ${ch.code || "S/C"} | ${ch.name} -> ${ch.newLoc} (antes: ${ch.oldLoc})`,
      );
    });
  }

  return lines.join("\n");
}
