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

// Estado global en memoria compartido entre los módulos de la aplicación.
let state = createEmptyState();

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
  saveToStorage();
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
 */
function saveToStorage() {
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
      saveToStorage();
      localStorage.removeItem(LEGACY_STORAGE_KEY);
      return state;
    }
    state = createEmptyState();
    return state;
  }

  try {
    const parsed = JSON.parse(raw);
    state = { ...createEmptyState(), ...parsed };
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
 * Elimina la sesión activa de localStorage y reinicia el estado en memoria.
 */
function clearStorageSession() {
  localStorage.removeItem(STORAGE_KEY);
  state = createEmptyState();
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
 * Guarda en localStorage los conteos actuales del Pedido Diario.
 * @param {Object<string, {cajas: number, unidades: number}>} counts Mapa de conteos por código.
 */
function saveDailyCounts(counts) {
  try {
    localStorage.setItem(DAILY_COUNTS_KEY, JSON.stringify(counts || {}));
  } catch (err) {
    console.warn("Error guardando conteos diarios en localStorage:", err);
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
  saveDailyCounts(counts);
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
    saveDailyCounts(counts);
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
  saveDailyCounts(nextCounts);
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
 * Guarda en localStorage las personalizaciones de la lista de Pedido Diario.
 * @param {{flags: Object<string, boolean>, overrides: Object<string, {nombre: string}>, customItems: Array<Object>}} customizations
 */
function saveDailyCustomizations(customizations) {
  try {
    const payload = {
      ...createEmptyDailyCustomizations(),
      ...(customizations || {}),
    };
    localStorage.setItem(DAILY_CUSTOM_KEY, JSON.stringify(payload));
  } catch (err) {
    console.warn("Error guardando personalizaciones diarias en localStorage:", err);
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
