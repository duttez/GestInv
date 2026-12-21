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

const SAFE_ENTITY_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const RESERVED_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const FIRESTORE_INVALID_KEY_CHARS_RE = /[./*[\]~]/;
let lastQuotaToastAt = 0;

function isPlainObject(val) {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

function isSafeObjectKey(key) {
  return (
    typeof key === "string" &&
    key.length > 0 &&
    !RESERVED_OBJECT_KEYS.has(key)
  );
}

/**
 * Detecta si una clave contiene caracteres reservados por Firestore en rutas de mapa
 * (`.`, `/`, `*`, `[`, `]`, `~`).
 * @param {string} key Código o clave a comprobar.
 * @returns {boolean} true si contiene algún carácter no permitido.
 */
function hasInvalidFirestoreKeyChars(key) {
  return FIRESTORE_INVALID_KEY_CHARS_RE.test(String(key ?? ""));
}

/**
 * Comprueba si un código del Conteo Diario es seguro como clave de mapa en Firestore
 * (`daily_counts` / `daily_custom`): no vacío, no reservado por JS/Firestore (`__...__`)
 * y sin caracteres `.`, `/`, `*`, `[`, `]`, `~`.
 * @param {string} key Código a validar.
 * @returns {boolean} true si es válido para persistencia y sincronización.
 */
function isValidFirestoreDailyKey(key) {
  return (
    isSafeObjectKey(key) &&
    !FIRESTORE_INVALID_KEY_CHARS_RE.test(key) &&
    !/^__.*__$/.test(key)
  );
}

function sanitizeEntityId(rawId, fallbackPrefix = "item", fallbackIndex = 0) {
  const str = String(rawId ?? "").trim();
  if (SAFE_ENTITY_ID_RE.test(str) && !RESERVED_OBJECT_KEYS.has(str)) {
    return str;
  }
  const cleaned = str.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  if (cleaned && SAFE_ENTITY_ID_RE.test(cleaned) && !RESERVED_OBJECT_KEYS.has(cleaned)) {
    return cleaned;
  }
  return `${fallbackPrefix}_${fallbackIndex}`;
}

function toFiniteNonNegOrNull(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number(raw);
  return Number.isFinite(num) ? Math.max(0, num) : null;
}

function toFiniteNumberOrFallback(raw, fallback = 0) {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const num = Number(raw);
  return Number.isFinite(num) ? num : fallback;
}

function safeStorageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    console.warn(`Error leyendo localStorage (${key}):`, err);
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.warn(`Error guardando localStorage (${key}):`, err);
    const isQuota =
      err &&
      (err.name === "QuotaExceededError" ||
        err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
        err.code === 22 ||
        err.code === 1014);
    if (isQuota && typeof showToast === "function") {
      const now = Date.now();
      if (now - lastQuotaToastAt > 10000) {
        lastQuotaToastAt = now;
        showToast(
          "⚠️ Memoria local llena: no se pudieron guardar los últimos cambios en este dispositivo. Exporta tu trabajo o libera espacio.",
          6000,
        );
      }
    }
    return false;
  }
}

function safeStorageRemove(key) {
  try {
    localStorage.removeItem(key);
    return true;
  } catch (err) {
    console.warn(`Error eliminando localStorage (${key}):`, err);
    return false;
  }
}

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
    const raw = safeStorageGet(PENDING_LOCAL_SYNC_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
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
  safeStorageSet(PENDING_LOCAL_SYNC_KEY, JSON.stringify(normalized));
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
    if (details.countKey && isSafeObjectKey(details.countKey)) {
      flag.inventoryCounts[details.countKey] =
        details.countValue !== undefined ? details.countValue : null;
    }
    if (isPlainObject(details.countsPatch)) {
      Object.keys(details.countsPatch).forEach((k) => {
        if (isSafeObjectKey(k)) flag.inventoryCounts[k] = details.countsPatch[k];
      });
    }
    if (details.metadataChanged) {
      flag.inventoryMetaDirty = true;
    }
  } else if (area === "conway") {
    flag.conway = true;
    if (details.stockId && isSafeObjectKey(details.stockId)) {
      flag.conwayStocks[details.stockId] =
        details.stockValue !== undefined ? details.stockValue : null;
    }
    if (isPlainObject(details.stocksPatch)) {
      Object.keys(details.stocksPatch).forEach((k) => {
        if (isSafeObjectKey(k)) flag.conwayStocks[k] = details.stocksPatch[k];
      });
    }
    if (details.metadataChanged) {
      flag.conwayMetaDirty = true;
    }
  } else if (area === "daily") {
    flag.daily = true;
    if (details.deletedCode && isSafeObjectKey(details.deletedCode)) {
      flag.dailyCounts[details.deletedCode] = "__DELETE__";
    } else if (details.changedCode && isValidFirestoreDailyKey(details.changedCode)) {
      flag.dailyCounts[details.changedCode] = details.countEntry || {
        cajas: null,
        unidades: null,
      };
    } else if (isPlainObject(details.countsPatch)) {
      Object.keys(details.countsPatch).forEach((k) => {
        if (isValidFirestoreDailyKey(k)) flag.dailyCounts[k] = details.countsPatch[k];
      });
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
  safeStorageSet(STORAGE_KEY, JSON.stringify(state));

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
  safeStorageSet(STORAGE_KEY, JSON.stringify(state));
}

/**
 * Recupera la sesión guardada en localStorage y la carga en memoria.
 * Si detecta datos de la versión anterior (gestinv_inventario_v1), los migra al formato v2
 * enriqueciendo ubicaciones desde catalog.js para no perder conteos en curso.
 * @returns {Object} Estado cargado en memoria (vacío si no había sesión válida).
 */
function loadFromStorage() {
  const raw = safeStorageGet(STORAGE_KEY);
  if (!raw) {
    const migrated = migrateLegacyStorage();
    if (migrated) {
      state = migrated;
      if (Array.isArray(state.products)) {
        state.products.forEach((p) => normalizeProductLocationCounts(p));
      }
      writeStateToLocalOnly();
      safeStorageRemove(LEGACY_STORAGE_KEY);
      return state;
    }
    state = createEmptyState();
    return state;
  }

  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      safeStorageRemove(STORAGE_KEY);
      state = createEmptyState();
      return state;
    }
    const base = createEmptyState();
    const safeProducts = Array.isArray(parsed.products)
      ? parsed.products
          .filter((p) => isPlainObject(p))
          .map((p, idx) => ({
            ...p,
            id: sanitizeEntityId(p.id, "prod", idx),
            rowIndex:
              Number.isInteger(p.rowIndex) &&
              p.rowIndex >= 0 &&
              p.rowIndex <= 100000
                ? p.rowIndex
                : null,
            code: typeof p.code === "string" ? p.code : String(p.code ?? ""),
            name: typeof p.name === "string" ? p.name : String(p.name ?? ""),
            family:
              typeof p.family === "string" && p.family
                ? p.family
                : "Sin familia",
            subFamily:
              typeof p.subFamily === "string"
                ? p.subFamily
                : String(p.subFamily ?? ""),
            location:
              typeof p.location === "string" && p.location
                ? p.location
                : "Sin asignar",
            maxOriginalFormatCol:
              Number.isInteger(p.maxOriginalFormatCol) &&
              p.maxOriginalFormatCol >= 6 &&
              p.maxOriginalFormatCol <= 200
                ? p.maxOriginalFormatCol
                : 6,
            formats: Array.isArray(p.formats)
              ? p.formats
                  .filter((f) => isPlainObject(f))
                  .map((f) => ({
                    colIndex:
                      Number.isInteger(f.colIndex) &&
                      f.colIndex >= 6 &&
                      f.colIndex <= 200
                        ? f.colIndex
                        : 6,
                    unit: typeof f.unit === "string" ? f.unit : String(f.unit ?? ""),
                    value: toFiniteNonNegOrNull(f.value),
                  }))
              : [],
          }))
      : [];
    const safeConway = Array.isArray(parsed.conwayItems)
      ? parsed.conwayItems
          .filter((i) => isPlainObject(i))
          .map((i, idx) => ({
            ...i,
            id: sanitizeEntityId(i.id, "conway", idx),
            code: typeof i.code === "string" ? i.code : String(i.code ?? ""),
            ingredient:
              typeof i.ingredient === "string"
                ? i.ingredient
                : String(i.ingredient ?? ""),
            rawIngredient:
              typeof i.rawIngredient === "string"
                ? i.rawIngredient
                : String(i.rawIngredient ?? ""),
            cantidadTotal: toFiniteNumberOrFallback(i.cantidadTotal, 0),
            coeficiente: toFiniteNumberOrFallback(i.coeficiente, 0),
            stockAlmacen: toFiniteNonNegOrNull(i.stockAlmacen),
          }))
      : [];
    state = {
      ...base,
      mode:
        parsed.mode === "inventory" || parsed.mode === "conway"
          ? parsed.mode
          : null,
      active: Boolean(parsed.active),
      sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : null,
      fileName: typeof parsed.fileName === "string" ? parsed.fileName : "",
      workbookBase64:
        typeof parsed.workbookBase64 === "string" ? parsed.workbookBase64 : "",
      sheetName:
        typeof parsed.sheetName === "string" && parsed.sheetName
          ? parsed.sheetName
          : "Sheet1",
      locationColIndex:
        Number.isInteger(parsed.locationColIndex) &&
        parsed.locationColIndex >= 0 &&
        parsed.locationColIndex <= 10
          ? parsed.locationColIndex
          : 4,
      products: safeProducts,
      conwayItems: safeConway,
      statusFilter:
        parsed.statusFilter === "pending" || parsed.statusFilter === "done"
          ? parsed.statusFilter
          : "all",
      openProductId:
        typeof parsed.openProductId === "string"
          ? sanitizeEntityId(parsed.openProductId, "prod", 0)
          : null,
      locationChanges: Array.isArray(parsed.locationChanges)
        ? parsed.locationChanges.filter((c) => isPlainObject(c))
        : [],
    };
    state.products.forEach((p) => normalizeProductLocationCounts(p));
  } catch (e) {
    safeStorageRemove(STORAGE_KEY);
    state = createEmptyState();
  }
  return state;
}

/**
 * Intenta migrar una sesión almacenada con la clave antigua (v1) al formato v2.
 * @returns {Object|null} Estado migrado si existían datos válidos; null en caso contrario.
 */
function migrateLegacyStorage() {
  const legacyRaw = safeStorageGet(LEGACY_STORAGE_KEY);
  if (!legacyRaw) return null;

  try {
    const legacy = JSON.parse(legacyRaw);
    if (isPlainObject(legacy) && Array.isArray(legacy.products) && legacy.products.length) {
      return {
        ...createEmptyState(),
        mode: "inventory",
        fileName: typeof legacy.fileName === "string" ? legacy.fileName : "",
        workbookBase64:
          typeof legacy.workbookBase64 === "string" ? legacy.workbookBase64 : "",
        sheetName:
          typeof legacy.sheetName === "string" && legacy.sheetName
            ? legacy.sheetName
            : "Sheet1",
        statusFilter: legacy.statusFilter || "all",
        openProductId:
          typeof legacy.openProductId === "string"
            ? sanitizeEntityId(legacy.openProductId, "prod", 0)
            : null,
        products: legacy.products
          .filter((p) => isPlainObject(p))
          .map((p, idx) => {
            const defLoc = lookupDefaultLocation(p.code);
            return {
              ...p,
              id: sanitizeEntityId(p.id, "prod", idx),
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
    safeStorageRemove(LEGACY_STORAGE_KEY);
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
  const prevSessionId = state.sessionId || null;
  const shouldClearRemote = options.clearRemote !== false;
  safeStorageRemove(STORAGE_KEY);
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
    syncClearSessionToFirebase(prevMode, prevSessionId);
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
  const saved = safeStorageGet(THEME_KEY);
  return saved === "light" || saved === "dark" ? saved : null;
}

/**
 * Guarda la preferencia manual de tema visual en localStorage.
 * @param {"light"|"dark"} theme Tema seleccionado por el usuario.
 */
function saveThemePreference(theme) {
  safeStorageSet(THEME_KEY, theme);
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
 * Elimina de la sesión en memoria un producto añadido manualmente a posteriori,
 * limpia sus registros asociados en `locationChanges`, prepara el parche `"__DELETE__"`
 * para borrar sus claves de conteo en Firestore y persiste/sincroniza de inmediato.
 * @param {string} prodId Identificador del producto manual.
 * @returns {Object|null} Producto eliminado o null si no existía o provenía del Excel original.
 */
function removeManualInventoryProduct(prodId) {
  if (!Array.isArray(state.products)) return null;
  const idx = state.products.findIndex((p) => p.id === prodId);
  if (idx === -1) return null;

  const prod = state.products[idx];
  const isManual =
    typeof isManuallyAddedProduct === "function"
      ? isManuallyAddedProduct(prod)
      : prod.isAdded === true ||
        (prod.isAdded !== false &&
          (prod.rowIndex === null || prod.rowIndex === undefined) &&
          String(prod.id || "").startsWith("added_"));
  if (!isManual) return null;

  const countsPatch = {};
  if (typeof buildInventoryCountKey === "function") {
    const dupCodes =
      typeof findDuplicateProductCodes === "function"
        ? findDuplicateProductCodes(state.products)
        : new Set();
    const hasDup = dupCodes.has(String(prod.code || "").trim());
    const locs =
      typeof getProductLocations === "function"
        ? getProductLocations(prod)
        : [];
    const formats = Array.isArray(prod.formats) ? prod.formats : [];

    if (locs.length >= 2) {
      locs.forEach((loc) => {
        formats.forEach((_, fIdx) => {
          const key = buildInventoryCountKey(prod, fIdx, loc, hasDup);
          if (isSafeObjectKey(key)) countsPatch[key] = "__DELETE__";
        });
      });
    } else {
      formats.forEach((_, fIdx) => {
        const key = buildInventoryCountKey(prod, fIdx, null, hasDup);
        if (isSafeObjectKey(key)) countsPatch[key] = "__DELETE__";
      });
    }
  }

  state.products.splice(idx, 1);
  if (state.openProductId === prodId) {
    state.openProductId = null;
  }

  const prodCode = String(prod.code || "").trim();
  const hasOtherWithCode = prodCode
    ? state.products.some((p) => String(p.code || "").trim() === prodCode)
    : false;
  if (Array.isArray(state.locationChanges)) {
    state.locationChanges = state.locationChanges.filter((entry) => {
      if (!entry) return false;
      if (entry.isAdded !== true) return true;
      const entryCode = String(entry.code || "").trim();
      if (prodCode && !hasOtherWithCode && entryCode === prodCode) {
        return false;
      }
      return !(entryCode === prodCode && entry.name === prod.name);
    });
  }

  const syncOptions = {
    metadataChanged: true,
    immediate: true,
  };
  if (Object.keys(countsPatch).length > 0) {
    syncOptions.countsPatch = countsPatch;
  }
  saveToStorage(syncOptions);
  return prod;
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
      if (!isSafeObjectKey(loc)) return;
      const locMap = product.countsByLocation;
      const val =
        isPlainObject(locMap) &&
        Object.prototype.hasOwnProperty.call(locMap, loc) &&
        Array.isArray(locMap[loc])
          ? locMap[loc][idx]
          : undefined;
      const num = val !== null && val !== undefined && val !== "" ? Number(val) : NaN;
      if (Number.isFinite(num)) {
        hasAnyValue = true;
        sum += num;
      }
    });
    f.value =
      hasAnyValue && Number.isFinite(sum)
        ? roundCountValue(Math.max(0, sum))
        : null;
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
    if (!isSafeObjectKey(loc)) return;
    const existingArr =
      prevMap &&
      Object.prototype.hasOwnProperty.call(prevMap, loc) &&
      Array.isArray(prevMap[loc])
        ? prevMap[loc]
        : null;
    nextMap[loc] = product.formats.map((f, fIdx) => {
      if (existingArr) {
        const raw = existingArr[fIdx];
        return toFiniteNonNegOrNull(raw);
      }
      if (!prevMap && migrateSingleCount && locIdx === 0) {
        return toFiniteNonNegOrNull(f.value);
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
    const raw = safeStorageGet(DAILY_COUNTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return {};
    const clean = {};
    Object.keys(parsed).forEach((k) => {
      if (isSafeObjectKey(k) && isPlainObject(parsed[k])) {
        clean[k] = parsed[k];
      }
    });
    return clean;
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
  safeStorageSet(DAILY_COUNTS_KEY, JSON.stringify(safeCounts));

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
      countEntry:
        isSafeObjectKey(syncOptions.changedCode) &&
        Object.prototype.hasOwnProperty.call(safeCounts, syncOptions.changedCode)
          ? safeCounts[syncOptions.changedCode]
          : { cajas: null, unidades: null },
    });
  } else {
    markPendingLocalSync("daily", { countsPatch: safeCounts });
  }
}

const DAILY_INT_RE = /^\d{1,9}$/;

/**
 * Normaliza un valor de conteo diario para almacenamiento:
 * conserva null cuando el campo está vacío y devuelve un entero >= 0 (1-9 dígitos) cuando es válido.
 * @param {*} val Valor crudo de caja o unidad.
 * @returns {number|null} Entero >= 0 o null si está vacío o no es válido.
 */
function normalizeDailyStoredCount(val) {
  if (val === null || val === undefined) {
    return null;
  }
  if (typeof val === "number") {
    return Number.isInteger(val) && val >= 0 && val <= 999999999 ? val : null;
  }
  const trimmed = String(val).trim();
  if (!DAILY_INT_RE.test(trimmed)) return null;
  return Number(trimmed);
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
  if (!isValidFirestoreDailyKey(code)) return counts;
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
  if (!isSafeObjectKey(code)) return;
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
    if (isSafeObjectKey(code)) {
      nextCounts[code] = { cajas: null, unidades: null };
    }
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
    const raw = safeStorageGet(DAILY_CUSTOM_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      return fallback;
    }
    const flags = {};
    if (isPlainObject(parsed.flags)) {
      Object.keys(parsed.flags).forEach((k) => {
        if (isSafeObjectKey(k) && typeof parsed.flags[k] === "boolean") {
          flags[k] = parsed.flags[k];
        }
      });
    }
    const overrides = {};
    if (isPlainObject(parsed.overrides)) {
      Object.keys(parsed.overrides).forEach((k) => {
        if (isSafeObjectKey(k) && isPlainObject(parsed.overrides[k])) {
          overrides[k] = {
            nombre:
              typeof parsed.overrides[k].nombre === "string"
                ? parsed.overrides[k].nombre
                : "",
          };
        }
      });
    }
    const customItems = Array.isArray(parsed.customItems)
      ? parsed.customItems
          .filter((entry) => isPlainObject(entry) && typeof entry.code === "string" && isSafeObjectKey(entry.code))
          .map((entry) => ({
            code: entry.code,
            nombre: typeof entry.nombre === "string" ? entry.nombre : String(entry.nombre ?? ""),
            ubicacion: typeof entry.ubicacion === "string" ? entry.ubicacion : "",
            isCustom: true,
          }))
      : [];
    return { flags, overrides, customItems };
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
  safeStorageSet(DAILY_CUSTOM_KEY, JSON.stringify(payload));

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
  const remoteCounts = isPlainObject(remote.counts) ? remote.counts : {};
  const remoteProducts = Array.isArray(remote.products)
    ? remote.products.filter((m) => isPlainObject(m))
    : [];

  const reconstructed = remoteProducts.map((meta, mIdx) => {
    const prod = {
      id: sanitizeEntityId(meta.id, "prod", mIdx),
      rowIndex:
        Number.isInteger(meta.rowIndex) &&
        meta.rowIndex >= 0 &&
        meta.rowIndex <= 100000
          ? meta.rowIndex
          : null,
      code: typeof meta.code === "string" ? meta.code : String(meta.code ?? ""),
      name: typeof meta.name === "string" ? meta.name : String(meta.name ?? ""),
      family:
        typeof meta.family === "string" && meta.family.trim()
          ? meta.family
          : "Sin familia",
      subFamily:
        typeof meta.subFamily === "string"
          ? meta.subFamily
          : String(meta.subFamily ?? ""),
      location:
        typeof meta.location === "string" && meta.location.trim()
          ? meta.location
          : "Sin asignar",
      isNewLocation: Boolean(meta.isNewLocation),
      locationModified: Boolean(meta.locationModified),
      isEdited: Boolean(meta.isEdited),
      isAdded: Boolean(meta.isAdded),
      maxOriginalFormatCol:
        Number.isInteger(meta.maxOriginalFormatCol) &&
        meta.maxOriginalFormatCol >= 6 &&
        meta.maxOriginalFormatCol <= 200
          ? meta.maxOriginalFormatCol
          : 6,
      formats: Array.isArray(meta.formats)
        ? meta.formats
            .filter((f) => isPlainObject(f))
            .map((f) => ({
              colIndex:
                Number.isInteger(f.colIndex) &&
                f.colIndex >= 6 &&
                f.colIndex <= 200
                  ? f.colIndex
                  : 6,
              unit: typeof f.unit === "string" ? f.unit : String(f.unit ?? ""),
              value: null,
            }))
        : [],
    };
    const locs = getProductLocations(prod);
    const hasDup = duplicates.has(String(prod.code || "").trim());

    if (locs.length >= 2) {
      prod.countsByLocation = {};
      locs.forEach((loc) => {
        if (!isSafeObjectKey(loc)) return;
        prod.countsByLocation[loc] = prod.formats.map((_, fIdx) => {
          const key =
            typeof buildInventoryCountKey === "function"
              ? buildInventoryCountKey(prod, fIdx, loc, hasDup)
              : `${prod.code || prod.id}|${loc}|f${fIdx}`;
          const raw =
            isSafeObjectKey(key) &&
            Object.prototype.hasOwnProperty.call(remoteCounts, key)
              ? remoteCounts[key]
              : null;
          return toFiniteNonNegOrNull(raw);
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
        const raw =
          isSafeObjectKey(key) &&
          Object.prototype.hasOwnProperty.call(remoteCounts, key)
            ? remoteCounts[key]
            : null;
        f.value = toFiniteNonNegOrNull(raw);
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
          .filter((c) => isPlainObject(c))
          .map((c) => ({
            code: typeof c.code === "string" ? c.code : String(c.code ?? ""),
            name: typeof c.name === "string" ? c.name : String(c.name ?? ""),
            oldLoc: typeof c.oldLoc === "string" ? c.oldLoc : String(c.oldLoc ?? ""),
            newLoc: typeof c.newLoc === "string" ? c.newLoc : String(c.newLoc ?? ""),
            isAdded: Boolean(c.isAdded),
          }))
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
  const remoteStocks = isPlainObject(remote.stocks) ? remote.stocks : {};
  const remoteItems = Array.isArray(remote.items)
    ? remote.items.filter((i) => isPlainObject(i))
    : [];
  const items = remoteItems.map((item, idx) => {
    const rawId = typeof item.id === "string" ? item.id : "";
    const safeId = sanitizeEntityId(rawId, "conway", idx);
    const lookupKey =
      rawId && isSafeObjectKey(rawId) && Object.prototype.hasOwnProperty.call(remoteStocks, rawId)
        ? rawId
        : isSafeObjectKey(safeId) && Object.prototype.hasOwnProperty.call(remoteStocks, safeId)
          ? safeId
          : null;
    const raw = lookupKey ? remoteStocks[lookupKey] : null;
    return {
      id: safeId,
      rowIndex:
        Number.isInteger(item.rowIndex) && item.rowIndex >= 0
          ? item.rowIndex
          : idx,
      code: typeof item.code === "string" ? item.code : String(item.code ?? ""),
      ingredient:
        typeof item.ingredient === "string"
          ? item.ingredient
          : String(item.ingredient ?? ""),
      rawIngredient:
        typeof item.rawIngredient === "string"
          ? item.rawIngredient
          : String(item.rawIngredient ?? ""),
      cantidadTotal: toFiniteNumberOrFallback(item.cantidadTotal, 0),
      coeficiente: toFiniteNumberOrFallback(item.coeficiente, 0),
      missingCoefficient: Boolean(item.missingCoefficient),
      isEdited: Boolean(item.isEdited),
      stockAlmacen: toFiniteNonNegOrNull(raw),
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
  safeStorageSet(DAILY_COUNTS_KEY, JSON.stringify(counts || {}));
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
  safeStorageSet(DAILY_CUSTOM_KEY, JSON.stringify(payload));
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
