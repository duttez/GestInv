/**
 * Capa de persistencia y acceso a datos de GestInv.
 * Centraliza toda la lectura/escritura en localStorage (sesión activa, ediciones manuales,
 * preferencia de tema y migración desde versiones antiguas) y expone una interfaz clara
 * para que en la Fase 5 sea sencillo sustituir o sincronizar esta capa con Firebase Firestore
 * sin modificar el resto de módulos.
 */

const STORAGE_KEY = "gestinv_state_v2";
const LEGACY_STORAGE_KEY = "gestinv_inventario_v1";
const THEME_KEY = "gestinv_theme_v1";
const DAILY_COUNTS_KEY = "gestinv_daily_counts_v1";
const DAILY_CUSTOM_KEY = "gestinv_daily_custom_v1";
const PENDING_LOCAL_SYNC_KEY = "gestinv_pending_local_sync";

// Estado global en memoria compartido entre los módulos de la aplicación.
let state = createEmptyState();

/**
 * Crea una estructura de estado inicial vacía para alternar limpiamente entre modos.
 * @returns {Object} Estado inicial por defecto.
 */
function createEmptyState() {
  return {
    mode: null, // 'inventory' | 'conway'
    active: false,
    sessionId: null,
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

/**
 * Crea la estructura vacía del flag persistente de cambios locales pendientes.
 * Guarda tanto los booleanos por módulo como las claves concretas modificadas
 * para fusionar sin sobrescribir cambios de otros compañeros en ubicaciones o productos distintos.
 * @returns {Object}
 */
function createEmptyPendingLocalSync() {
  return {
    pending: false,
    inventory: false,
    conway: false,
    daily: false,
    inventoryCounts: {},
    inventoryMetaDirty: false,
    conwayStocks: {},
    conwayMetaDirty: false,
    dailyCounts: {},
    dailyCustomDirty: false,
    updatedAt: null,
  };
}

/**
 * Lee el flag persistente `gestinv_pending_local_sync` desde localStorage.
 * @returns {Object} Estructura normalizada de cambios locales pendientes.
 */
function loadPendingLocalSync() {
  const fallback = createEmptyPendingLocalSync();
  try {
    const raw = localStorage.getItem(PENDING_LOCAL_SYNC_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fallback;
    }
    const inventory = Boolean(parsed.inventory);
    const conway = Boolean(parsed.conway);
    const daily = Boolean(parsed.daily);
    return {
      pending: Boolean(parsed.pending || inventory || conway || daily),
      inventory,
      conway,
      daily,
      inventoryCounts:
        parsed.inventoryCounts &&
        typeof parsed.inventoryCounts === "object" &&
        !Array.isArray(parsed.inventoryCounts)
          ? parsed.inventoryCounts
          : {},
      inventoryMetaDirty: Boolean(parsed.inventoryMetaDirty),
      conwayStocks:
        parsed.conwayStocks &&
        typeof parsed.conwayStocks === "object" &&
        !Array.isArray(parsed.conwayStocks)
          ? parsed.conwayStocks
          : {},
      conwayMetaDirty: Boolean(parsed.conwayMetaDirty),
      dailyCounts:
        parsed.dailyCounts &&
        typeof parsed.dailyCounts === "object" &&
        !Array.isArray(parsed.dailyCounts)
          ? parsed.dailyCounts
          : {},
      dailyCustomDirty: Boolean(parsed.dailyCustomDirty),
      updatedAt: parsed.updatedAt || null,
    };
  } catch (err) {
    console.warn("Error leyendo gestinv_pending_local_sync:", err);
    return fallback;
  }
}

/**
 * Persiste el estado del flag `gestinv_pending_local_sync` en localStorage.
 * @param {Object} flag Estado actualizado.
 */
function savePendingLocalSync(flag) {
  const normalized = {
    ...createEmptyPendingLocalSync(),
    ...(flag || {}),
  };
  normalized.pending = Boolean(
    normalized.inventory || normalized.conway || normalized.daily,
  );
  try {
    localStorage.setItem(PENDING_LOCAL_SYNC_KEY, JSON.stringify(normalized));
  } catch (err) {
    console.warn("Error guardando gestinv_pending_local_sync:", err);
  }
}

/**
 * Indica si existen cambios locales pendientes de fusionar con Firestore.
 * @returns {boolean}
 */
function hasPendingLocalSync() {
  const flag = loadPendingLocalSync();
  return Boolean(flag.pending || flag.inventory || flag.conway || flag.daily);
}

/**
 * Marca un área como pendiente de sincronización local cuando el usuario edita
 * sin sesión activa en Firebase. No se usa en modo avión con sesión ya iniciada
 * porque Firestore gestiona esa cola offline de forma nativa.
 * @param {"inventory"|"conway"|"daily"} area Área modificada.
 * @param {Object} [details={}] Detalles granulares opcionales (claves/valores modificados).
 */
function markPendingLocalSync(area, details = {}) {
  if (typeof isFirebaseApplyingRemote === "function" && isFirebaseApplyingRemote()) {
    return;
  }
  // Si ya hay sesión iniciada en Firebase (aunque esté offline/modo avión),
  // Firestore cola las escrituras automáticamente.
  if (typeof isFirebaseSyncActive === "function" && isFirebaseSyncActive()) {
    return;
  }

  const flag = loadPendingLocalSync();
  if (area === "inventory") {
    flag.inventory = true;
    if (details.countKey) {
      flag.inventoryCounts[details.countKey] =
        details.countValue !== undefined ? details.countValue : null;
    }
    if (details.countsPatch && typeof details.countsPatch === "object") {
      Object.assign(flag.inventoryCounts, details.countsPatch);
    }
    if (details.metadataChanged) {
      flag.inventoryMetaDirty = true;
    }
  } else if (area === "conway") {
    flag.conway = true;
    if (details.stockId) {
      flag.conwayStocks[details.stockId] =
        details.stockValue !== undefined ? details.stockValue : null;
    }
    if (details.stocksPatch && typeof details.stocksPatch === "object") {
      Object.assign(flag.conwayStocks, details.stocksPatch);
    }
    if (details.metadataChanged) {
      flag.conwayMetaDirty = true;
    }
  } else if (area === "daily") {
    flag.daily = true;
    if (details.deletedCode) {
      flag.dailyCounts[details.deletedCode] = "__DELETE__";
    } else if (details.changedCode) {
      flag.dailyCounts[details.changedCode] = details.countEntry || {
        cajas: null,
        unidades: null,
      };
    } else if (details.countsPatch && typeof details.countsPatch === "object") {
      Object.assign(flag.dailyCounts, details.countsPatch);
    }
    if (details.customDirty) {
      flag.dailyCustomDirty = true;
    }
  } else {
    return;
  }

  flag.updatedAt = new Date().toISOString();
  savePendingLocalSync(flag);
}

/**
 * Limpia el flag de cambios locales pendientes para un área concreta o para todas.
 * @param {"inventory"|"conway"|"daily"|null} [area=null] Área a limpiar; null limpia todo.
 */
function clearPendingLocalSync(area = null) {
  if (!area) {
    savePendingLocalSync(createEmptyPendingLocalSync());
    return;
  }
  const flag = loadPendingLocalSync();
  if (area === "inventory") {
    flag.inventory = false;
    flag.inventoryCounts = {};
    flag.inventoryMetaDirty = false;
  } else if (area === "conway") {
    flag.conway = false;
    flag.conwayStocks = {};
    flag.conwayMetaDirty = false;
  } else if (area === "daily") {
    flag.daily = false;
    flag.dailyCounts = {};
    flag.dailyCustomDirty = false;
  }
  flag.pending = Boolean(flag.inventory || flag.conway || flag.daily);
  flag.updatedAt = flag.pending ? new Date().toISOString() : null;
  savePendingLocalSync(flag);
}

/**
 * Devuelve la referencia al estado actual en memoria.
 * @returns {Object} Estado actual de la sesión.
 */
function getState() {
  return state;
}

/**
 * Reemplaza el estado de sesión en memoria combinándolo con la estructura por defecto
 * y persiste el cambio en el almacenamiento.
 * @param {Object} nextState Nuevo estado parcial o completo.
 * @returns {Object} Estado resultante guardado.
 */
function setState(nextState) {
  state = { ...createEmptyState(), ...nextState };
  if (Array.isArray(state.products)) {
    state.products.forEach((p) => normalizeProductLocationCounts(p));
  }
  saveToStorage({ fullOverwrite: true });
  return state;
}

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

// ==========================================
// 1. PERSISTENCIA DE SESIÓN (LOCALSTORAGE)
//    (Punto de sustitución/sync en Fase 5: Firestore)
// ==========================================

/**
 * Persiste el estado actual en localStorage para sobrevivir cierres accidentales o falta de red.
 * - Si Firebase tiene sesión iniciada (incluso en modo avión), replica mediante Firestore.
 * - Si NO hay sesión iniciada y se modificó un conteo/dato, marca `gestinv_pending_local_sync`.
 * @param {{fullOverwrite?: boolean, metadataChanged?: boolean, countKey?: string, countValue?: number|null, countsPatch?: Object, stockId?: string, stockValue?: number|null, stocksPatch?: Object, skipPendingFlag?: boolean}} [syncOptions={}]
 */
function saveToStorage(syncOptions = {}) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn("Error guardando en localStorage:", err);
  }

  const isRemote =
    typeof isFirebaseApplyingRemote === "function" && isFirebaseApplyingRemote();
  if (isRemote) return;

  const isActive =
    typeof isFirebaseSyncActive === "function" && isFirebaseSyncActive();

  if (isActive) {
    if (typeof syncSessionStateToFirebase === "function") {
      syncSessionStateToFirebase(state, syncOptions);
    }
    return;
  }

  if (syncOptions.skipPendingFlag || !state.mode) return;

  if (state.mode === "inventory") {
    const hasCountChange = Boolean(
      syncOptions.countKey ||
        (syncOptions.countsPatch && Object.keys(syncOptions.countsPatch).length > 0),
    );
    if (hasCountChange || syncOptions.metadataChanged || syncOptions.fullOverwrite) {
      markPendingLocalSync("inventory", syncOptions);
    }
  } else if (state.mode === "conway") {
    const hasStockChange = Boolean(
      syncOptions.stockId ||
        (syncOptions.stocksPatch && Object.keys(syncOptions.stocksPatch).length > 0),
    );
    if (hasStockChange || syncOptions.metadataChanged || syncOptions.fullOverwrite) {
      markPendingLocalSync("conway", syncOptions);
    }
  }
}

/**
 * Escribe únicamente el estado actual en localStorage sin disparar escritura hacia Firestore.
 * Utilizado al aplicar snapshots remotos.
 */
function writeStateToLocalOnly() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn("Error guardando en localStorage:", err);
  }
}

/**
 * Recupera la sesión guardada en localStorage y la carga en memoria.
 * Si detecta datos de la versión anterior (gestinv_inventario_v1), los migra al formato v2
 * enriqueciendo ubicaciones desde catalog.js para no perder conteos en curso.
 * @returns {Object} Estado cargado en memoria (vacío si no había sesión válida).
 */
function loadFromStorage() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    const migrated = migrateLegacyStorage();
    if (migrated) {
      state = migrated;
      if (Array.isArray(state.products)) {
        state.products.forEach((p) => normalizeProductLocationCounts(p));
      }
      writeStateToLocalOnly();
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      return state;
    }
    state = createEmptyState();
    return state;
  }

  try {
    const parsed = JSON.parse(raw);
    state = { ...createEmptyState(), ...parsed };
    if (Array.isArray(state.products)) {
      state.products.forEach((p) => normalizeProductLocationCounts(p));
    }
  } catch (e) {
    localStorage.removeItem(STORAGE_KEY);
    state = createEmptyState();
  }
  return state;
}

/**
 * Intenta migrar una sesión almacenada con la clave antigua (v1) al formato v2.
 * @returns {Object|null} Estado migrado si existían datos válidos; null en caso contrario.
 */
function migrateLegacyStorage() {
  const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
  if (!legacyRaw) return null;

  try {
    const legacy = JSON.parse(legacyRaw);
    if (legacy && Array.isArray(legacy.products) && legacy.products.length) {
      return {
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
    }
  } catch (e) {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  }
  return null;
}

/**
 * Elimina la sesión activa de localStorage, reinicia el estado en memoria y notifica a Firestore
 * cuando existe una sesión remota autenticada.
 * @param {{clearRemote?: boolean}} [options={}] Si clearRemote es true (por defecto), cierra también la sesión compartida en Firestore.
 */
function clearStorageSession(options = {}) {
  const prevMode = state.mode;
  const shouldClearRemote = options.clearRemote !== false;
  localStorage.removeItem(STORAGE_KEY);
  state = createEmptyState();

  if (prevMode === "inventory" || prevMode === "conway") {
    clearPendingLocalSync(prevMode);
  }

  if (
    shouldClearRemote &&
    prevMode &&
    typeof syncClearSessionToFirebase === "function" &&
    !(typeof isFirebaseApplyingRemote === "function" && isFirebaseApplyingRemote())
  ) {
    syncClearSessionToFirebase(prevMode);
  }
}

// ==========================================
// 2. PREFERENCIA DE TEMA VISUAL
// ==========================================

/**
 * Obtiene la preferencia manual de tema visual guardada en localStorage.
 * @returns {"light"|"dark"|null} Tema guardado o null si sigue la preferencia del sistema.
 */
function loadThemePreference() {
  const saved = localStorage.getItem(THEME_KEY);
  return saved === "light" || saved === "dark" ? saved : null;
}

/**
 * Guarda la preferencia manual de tema visual en localStorage.
 * @param {"light"|"dark"} theme Tema seleccionado por el usuario.
 */
function saveThemePreference(theme) {
  localStorage.setItem(THEME_KEY, theme);
}

// ==========================================
// 3. HELPERS DE ACCESO A DATOS Y CAMBIOS MANUALES
// ==========================================

/**
 * Devuelve la lista de productos de inventario cargados en la sesión actual.
 * @returns {Array<Object>} Arreglo de productos de inventario.
 */
function getInventoryProducts() {
  return Array.isArray(state.products) ? state.products : [];
}

/**
 * Busca un producto de inventario por su identificador único.
 * @param {string} prodId Identificador del producto.
 * @returns {Object|undefined} Producto encontrado o undefined.
 */
function findInventoryProduct(prodId) {
  return getInventoryProducts().find((p) => p.id === prodId);
}

/**
 * Devuelve la lista de artículos de Pedido Conway cargados en la sesión actual.
 * @returns {Array<Object>} Arreglo de artículos Conway.
 */
function getConwayItems() {
  return Array.isArray(state.conwayItems) ? state.conwayItems : [];
}

/**
 * Busca un artículo de Pedido Conway por su identificador único.
 * @param {string} itemId Identificador del artículo.
 * @returns {Object|undefined} Artículo encontrado o undefined.
 */
function findConwayItem(itemId) {
  return getConwayItems().find((i) => i.id === itemId);
}

/**
 * Devuelve el registro de altas y cambios de ubicación manuales de la sesión actual.
 * @returns {Array<Object>} Lista de cambios registrados.
 */
function getLocationChanges() {
  return Array.isArray(state.locationChanges) ? state.locationChanges : [];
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

// ==========================================
// 3B. HELPERS MULTI-UBICACIÓN (INVENTARIO MENSUAL)
// ==========================================

/**
 * Redondea una cantidad a 4 decimales para evitar artefactos de coma flotante al sumar zonas.
 * @param {number} num Valor numérico.
 * @returns {number} Valor redondeado.
 */
function roundCountValue(num) {
  return Math.round(num * 10000) / 10000;
}

/**
 * Devuelve la lista de ubicaciones individuales de un producto de inventario.
 * Ignora la etiqueta "Sin asignar" para no tratarla como multi-ubicación.
 * @param {Object} product Producto de Inventario Mensual.
 * @returns {string[]} Lista de ubicaciones (vacía o de longitud >= 1).
 */
function getProductLocations(product) {
  if (!product || !product.location) return [];
  const tokens =
    typeof parseLocationTokens === "function"
      ? parseLocationTokens(product.location)
      : String(product.location)
          .split("/")
          .map((t) => t.trim())
          .filter(Boolean);
  return tokens.filter((t) => t.toLowerCase() !== "sin asignar");
}

/**
 * Indica si un producto debe contarse de forma independiente en 2 o más ubicaciones.
 * @param {Object} product Producto de Inventario Mensual.
 * @returns {boolean} true si tiene 2 o más ubicaciones asignadas.
 */
function isMultiLocationProduct(product) {
  return getProductLocations(product).length >= 2;
}

/**
 * Recalcula el total sumado en `product.formats[i].value` a partir de `product.countsByLocation`.
 * Si ninguna ubicación tiene valor para un formato, mantiene `null`; si al menos una tiene número
 * (incluido 0), guarda la suma automática de las ubicaciones introducidas.
 * @param {Object} product Producto multi-ubicación.
 */
function recomputeMultiLocationTotals(product) {
  if (!product || !Array.isArray(product.formats)) return;
  const locs = getProductLocations(product);
  if (locs.length < 2) return;

  product.formats.forEach((f, idx) => {
    let hasAnyValue = false;
    let sum = 0;
    locs.forEach((loc) => {
      const val = product.countsByLocation?.[loc]?.[idx];
      if (val !== null && val !== undefined && !isNaN(val)) {
        hasAnyValue = true;
        sum += Number(val);
      }
    });
    f.value = hasAnyValue ? roundCountValue(Math.max(0, sum)) : null;
  });
}

/**
 * Asegura la coherencia de `countsByLocation` y `activeLocation` en un producto:
 * - Si tiene 1 sola ubicación (o "Sin asignar"), limpia `countsByLocation` para mantener
 *   el comportamiento simple habitual.
 * - Si tiene 2 o más ubicaciones, garantiza un array alineado con `formats` en cada zona
 *   (preservando conteos previos cuando pasa de 1 a 2+ ubicaciones) y actualiza los totales.
 * @param {Object} product Producto de Inventario Mensual.
 * @param {boolean} [migrateSingleCount=false] Si es true, mueve el valor previo al primer lugar.
 */
function normalizeProductLocationCounts(product, migrateSingleCount = false) {
  if (!product) return;
  if (!Array.isArray(product.formats)) product.formats = [];
  const locs = getProductLocations(product);

  if (locs.length < 2) {
    if (product.countsByLocation && typeof product.countsByLocation === "object") {
      // Si pasó de multi-ubicación a una sola, conserva la suma calculada en format.value.
      recomputeMultiLocationTotals(product);
      delete product.countsByLocation;
    }
    delete product.activeLocation;
    return;
  }

  const prevMap =
    product.countsByLocation &&
    typeof product.countsByLocation === "object" &&
    !Array.isArray(product.countsByLocation)
      ? product.countsByLocation
      : null;

  const nextMap = {};
  locs.forEach((loc, locIdx) => {
    const existingArr = prevMap && Array.isArray(prevMap[loc]) ? prevMap[loc] : null;
    nextMap[loc] = product.formats.map((f, fIdx) => {
      if (existingArr) {
        const raw = existingArr[fIdx];
        if (raw === null || raw === undefined || raw === "") return null;
        const num = Number(raw);
        return isNaN(num) ? null : Math.max(0, num);
      }
      if (!prevMap && migrateSingleCount && locIdx === 0) {
        return f.value !== null && f.value !== undefined && !isNaN(f.value)
          ? Math.max(0, Number(f.value))
          : null;
      }
      return null;
    });
  });

  product.countsByLocation = nextMap;
  if (!product.activeLocation || !locs.includes(product.activeLocation)) {
    product.activeLocation = locs[0];
  }
  recomputeMultiLocationTotals(product);
}

// ==========================================
// 4. PERSISTENCIA DE PEDIDO DIARIO (LOCALSTORAGE)
//    (Separada de state para no pisar sesiones activas de Inventario/Conway)
// ==========================================

/**
 * Crea la estructura vacía de personalizaciones del Pedido Diario.
 * @returns {{flags: Object<string, boolean>, overrides: Object<string, {nombre: string}>, customItems: Array<Object>}}
 */
function createEmptyDailyCustomizations() {
  return {
    flags: {},
    overrides: {},
    customItems: [],
  };
}

/**
 * Recupera los conteos actuales del Pedido Diario (Cajas y Unidades por código).
 * @returns {Object<string, {cajas: number, unidades: number}>} Mapa de conteos indexado por código.
 */
function loadDailyCounts() {
  try {
    const raw = localStorage.getItem(DAILY_COUNTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch (err) {
    console.warn("Error leyendo conteos diarios de localStorage:", err);
    return {};
  }
}

/**
 * Guarda en localStorage los conteos actuales del Pedido Diario y replica en Firestore si procede.
 * @param {Object<string, {cajas: number|null, unidades: number|null}>} counts Mapa de conteos por código.
 * @param {{fullOverwrite?: boolean, changedCode?: string, deletedCode?: string}} [syncOptions={}]
 */
function saveDailyCounts(counts, syncOptions = {}) {
  const safeCounts = counts || {};
  try {
    localStorage.setItem(DAILY_COUNTS_KEY, JSON.stringify(safeCounts));
  } catch (err) {
    console.warn("Error guardando conteos diarios en localStorage:", err);
  }

  const isRemote =
    typeof isFirebaseApplyingRemote === "function" && isFirebaseApplyingRemote();
  if (isRemote) return;

  if (typeof isFirebaseSyncActive === "function" && isFirebaseSyncActive()) {
    if (typeof syncDailyCountsToFirebase === "function") {
      syncDailyCountsToFirebase(safeCounts, syncOptions);
    }
    return;
  }

  if (syncOptions.deletedCode) {
    markPendingLocalSync("daily", { deletedCode: syncOptions.deletedCode });
  } else if (syncOptions.changedCode) {
    markPendingLocalSync("daily", {
      changedCode: syncOptions.changedCode,
      countEntry: safeCounts[syncOptions.changedCode] || {
        cajas: null,
        unidades: null,
      },
    });
  } else {
    markPendingLocalSync("daily", { countsPatch: safeCounts });
  }
}

/**
 * Normaliza un valor de conteo diario para almacenamiento:
 * conserva null cuando el campo está vacío y devuelve un entero >= 0 cuando hay número (incluido 0).
 * @param {*} val Valor crudo de caja o unidad.
 * @returns {number|null} Entero >= 0 o null si está vacío.
 */
function normalizeDailyStoredCount(val) {
  if (val === null || val === undefined || String(val).trim() === "") {
    return null;
  }
  const num = parseInt(String(val).trim().replace(",", "."), 10);
  if (isNaN(num)) return null;
  return Math.max(0, num);
}

/**
 * Actualiza y persiste las Cajas y Unidades de un artículo concreto del Pedido Diario.
 * Respeta null para campos vacíos (sin convertirlos automáticamente a 0).
 * @param {string} code Código del artículo.
 * @param {number|null} cajas Número de cajas (>= 0) o null si está vacío.
 * @param {number|null} unidades Número de unidades (>= 0) o null si está vacío.
 * @returns {Object<string, {cajas: number|null, unidades: number|null}>} Conteos actualizados.
 */
function setDailyItemCount(code, cajas, unidades) {
  const counts = loadDailyCounts();
  counts[code] = {
    cajas: normalizeDailyStoredCount(cajas),
    unidades: normalizeDailyStoredCount(unidades),
  };
  saveDailyCounts(counts, { changedCode: code });
  return counts;
}

/**
 * Elimina el registro de conteo de un artículo diario (usado al borrar un alta manual).
 * @param {string} code Código del artículo a eliminar.
 */
function deleteDailyItemCount(code) {
  const counts = loadDailyCounts();
  if (Object.prototype.hasOwnProperty.call(counts, code)) {
    delete counts[code];
    saveDailyCounts(counts, { deletedCode: code });
  }
}

/**
 * Vacía las Cajas y Unidades (las deja en null / "") de todos los códigos indicados
 * sin eliminar la lista de artículos.
 * @param {string[]} [codes=[]] Lista de códigos activos del Pedido Diario.
 * @returns {Object<string, {cajas: null, unidades: null}>} Conteos vaciados.
 */
function resetAllDailyCounts(codes = []) {
  const nextCounts = {};
  const existing = loadDailyCounts();
  const allCodes = new Set([...Object.keys(existing), ...codes]);
  allCodes.forEach((code) => {
    nextCounts[code] = { cajas: null, unidades: null };
  });
  saveDailyCounts(nextCounts, { fullOverwrite: true });
  return nextCounts;
}

/**
 * Recupera las personalizaciones de la lista de Pedido Diario guardadas en localStorage:
 * flags activados/desactivados, ediciones de nombre y altas manuales.
 * @returns {{flags: Object<string, boolean>, overrides: Object<string, {nombre: string}>, customItems: Array<Object>}}
 */
function loadDailyCustomizations() {
  const fallback = createEmptyDailyCustomizations();
  try {
    const raw = localStorage.getItem(DAILY_CUSTOM_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fallback;
    }
    return {
      flags:
        parsed.flags && typeof parsed.flags === "object" && !Array.isArray(parsed.flags)
          ? parsed.flags
          : {},
      overrides:
        parsed.overrides &&
        typeof parsed.overrides === "object" &&
        !Array.isArray(parsed.overrides)
          ? parsed.overrides
          : {},
      customItems: Array.isArray(parsed.customItems) ? parsed.customItems : [],
    };
  } catch (err) {
    console.warn("Error leyendo personalizaciones diarias de localStorage:", err);
    return fallback;
  }
}

/**
 * Guarda en localStorage las personalizaciones de la lista de Pedido Diario y las replica en Firestore.
 * @param {{flags: Object<string, boolean>, overrides: Object<string, {nombre: string}>, customItems: Array<Object>}} customizations
 */
function saveDailyCustomizations(customizations) {
  const payload = {
    ...createEmptyDailyCustomizations(),
    ...(customizations || {}),
  };
  try {
    localStorage.setItem(DAILY_CUSTOM_KEY, JSON.stringify(payload));
  } catch (err) {
    console.warn("Error guardando personalizaciones diarias en localStorage:", err);
  }

  const isRemote =
    typeof isFirebaseApplyingRemote === "function" && isFirebaseApplyingRemote();
  if (isRemote) return;

  if (typeof isFirebaseSyncActive === "function" && isFirebaseSyncActive()) {
    if (typeof syncDailyCustomizationsToFirebase === "function") {
      syncDailyCustomizationsToFirebase(payload);
    }
    return;
  }

  markPendingLocalSync("daily", { customDirty: true });
}

// ==========================================
// 4B. APLICACIÓN DE CAMBIOS REMOTOS (FIRESTORE)
// ==========================================

/**
 * Fusiona un snapshot remoto de `gestinv_shared/inventory` sobre el estado local
 * preservando la pestaña abierta, la ubicación activa seleccionada y `workbookBase64` local
 * si el archivo era demasiado grande para Firestore.
 * @param {Object} remote Payload normalizado desde firebase-sync.js.
 * @param {{forceAdopt?: boolean}} [options={}] Si forceAdopt es true, reemplaza aunque hubiera otra sesión activa local.
 * @returns {boolean} true si el estado local cambió de forma relevante.
 */
function applyRemoteInventoryData(remote, options = {}) {
  if (!remote) return false;

  if (!remote.active) {
    if (state.mode === "inventory") {
      state = createEmptyState();
      writeStateToLocalOnly();
      return true;
    }
    return false;
  }

  const prevUiOpenId = state.mode === "inventory" ? state.openProductId : null;
  const prevUiFilter = state.mode === "inventory" ? state.statusFilter : "all";
  const prevActiveLocById = {};
  if (state.mode === "inventory" && Array.isArray(state.products)) {
    state.products.forEach((p) => {
      if (p.activeLocation) prevActiveLocById[p.id] = p.activeLocation;
    });
  }

  const keepLocalBase64 =
    !remote.workbookBase64 &&
    state.mode === "inventory" &&
    (state.sessionId === remote.sessionId || state.fileName === remote.fileName) &&
    state.workbookBase64
      ? state.workbookBase64
      : remote.workbookBase64 || "";

  const duplicates =
    typeof findDuplicateProductCodes === "function"
      ? findDuplicateProductCodes(remote.products)
      : new Set();
  const remoteCounts = remote.counts || {};

  const reconstructed = remote.products.map((meta) => {
    const prod = {
      ...meta,
      formats: Array.isArray(meta.formats)
        ? meta.formats.map((f) => ({ colIndex: f.colIndex, unit: f.unit, value: null }))
        : [],
    };
    const locs = getProductLocations(prod);
    const hasDup = duplicates.has(String(prod.code || "").trim());

    if (locs.length >= 2) {
      prod.countsByLocation = {};
      locs.forEach((loc) => {
        prod.countsByLocation[loc] = prod.formats.map((_, fIdx) => {
          const key =
            typeof buildInventoryCountKey === "function"
              ? buildInventoryCountKey(prod, fIdx, loc, hasDup)
              : `${prod.code || prod.id}|${loc}|f${fIdx}`;
          const raw = Object.prototype.hasOwnProperty.call(remoteCounts, key)
            ? remoteCounts[key]
            : null;
          return raw !== null && raw !== undefined && !isNaN(raw)
            ? Math.max(0, Number(raw))
            : null;
        });
      });
      if (
        prevActiveLocById[prod.id] &&
        locs.includes(prevActiveLocById[prod.id])
      ) {
        prod.activeLocation = prevActiveLocById[prod.id];
      } else {
        prod.activeLocation = locs[0];
      }
      recomputeMultiLocationTotals(prod);
    } else {
      prod.formats.forEach((f, fIdx) => {
        const key =
          typeof buildInventoryCountKey === "function"
            ? buildInventoryCountKey(prod, fIdx, null, hasDup)
            : `${prod.code || prod.id}|f${fIdx}`;
        const raw = Object.prototype.hasOwnProperty.call(remoteCounts, key)
          ? remoteCounts[key]
          : null;
        f.value =
          raw !== null && raw !== undefined && !isNaN(raw)
            ? Math.max(0, Number(raw))
            : null;
      });
    }

    return prod;
  });

  // Si el usuario está trabajando en Conway en este instante y ya existía Conway local,
  // solo adoptamos Inventario si no hay sesión local activa, si ya era Inventario o si se forzó unirse.
  if (!options.forceAdopt && state.mode === "conway" && state.conwayItems.length > 0) {
    return false;
  }

  state = {
    ...createEmptyState(),
    mode: "inventory",
    active: true,
    sessionId: remote.sessionId || null,
    fileName: remote.fileName,
    workbookBase64: keepLocalBase64,
    sheetName: remote.sheetName || "Sheet1",
    locationColIndex:
      typeof remote.locationColIndex === "number" ? remote.locationColIndex : 4,
    products: reconstructed,
    conwayItems: [],
    statusFilter: prevUiFilter,
    openProductId:
      prevUiOpenId && reconstructed.some((p) => p.id === prevUiOpenId)
        ? prevUiOpenId
        : reconstructed.length > 0
          ? reconstructed[0].id
          : null,
    locationChanges: Array.isArray(remote.locationChanges)
      ? remote.locationChanges
      : [],
  };

  writeStateToLocalOnly();
  return true;
}

/**
 * Fusiona un snapshot remoto de `gestinv_shared/conway` sobre el estado local.
 * @param {Object} remote Payload normalizado desde firebase-sync.js.
 * @param {{forceAdopt?: boolean}} [options={}] Si forceAdopt es true, reemplaza aunque hubiera otra sesión activa local.
 * @returns {boolean} true si el estado local fue actualizado.
 */
function applyRemoteConwayData(remote, options = {}) {
  if (!remote) return false;

  if (!remote.active) {
    if (state.mode === "conway") {
      state = createEmptyState();
      writeStateToLocalOnly();
      return true;
    }
    return false;
  }

  // No interrumpe una sesión activa de Inventario Mensual en pantalla salvo unión explícita.
  if (!options.forceAdopt && state.mode === "inventory" && state.products.length > 0) {
    return false;
  }

  const prevUiFilter = state.mode === "conway" ? state.statusFilter : "all";
  const remoteStocks = remote.stocks || {};
  const items = remote.items.map((item) => {
    const raw = Object.prototype.hasOwnProperty.call(remoteStocks, item.id)
      ? remoteStocks[item.id]
      : null;
    return {
      ...item,
      stockAlmacen:
        raw !== null && raw !== undefined && !isNaN(raw)
          ? Math.max(0, Number(raw))
          : null,
    };
  });

  state = {
    ...createEmptyState(),
    mode: "conway",
    active: true,
    sessionId: remote.sessionId || null,
    fileName: remote.fileName,
    workbookBase64: "",
    sheetName: remote.sheetName || "Sheet1",
    products: [],
    conwayItems: items,
    statusFilter: prevUiFilter,
    openProductId: null,
    locationChanges: [],
  };

  writeStateToLocalOnly();
  return true;
}

/**
 * Sobrescribe la caché local de conteos diarios con los datos recibidos de Firestore.
 * @param {Object} counts Mapa remoto de conteos diarios.
 */
function applyRemoteDailyCountsData(counts) {
  try {
    localStorage.setItem(DAILY_COUNTS_KEY, JSON.stringify(counts || {}));
  } catch (err) {
    console.warn("Error guardando conteos diarios remotos:", err);
  }
}

/**
 * Sobrescribe la caché local de personalizaciones diarias con los datos recibidos de Firestore.
 * @param {Object} customizations Personalizaciones remotas.
 */
function applyRemoteDailyCustomData(customizations) {
  const payload = {
    ...createEmptyDailyCustomizations(),
    ...(customizations || {}),
  };
  try {
    localStorage.setItem(DAILY_CUSTOM_KEY, JSON.stringify(payload));
  } catch (err) {
    console.warn("Error guardando personalizaciones diarias remotas:", err);
  }
}

// ==========================================
// 5. SERIALIZACIÓN BINARIA PARA ALMACENAMIENTO
// ==========================================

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
