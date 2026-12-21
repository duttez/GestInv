/**
 * Módulo de autenticación y sincronización en tiempo real con Firebase (Fase 5).
 * Conecta la capa de persistencia local (storage.js) con Firebase Authentication
 * (correo/contraseña) y Cloud Firestore usando el SDK compat desde CDN.
 *
 * Principios de diseño:
 * - Offline-first: si no hay red, sesión o falla el CDN, GestInv sigue operando
 *   al 100 % con localStorage.
 * - Escrituras granulares: los conteos se guardan en mapas clave-valor mediante
 *   set(..., { merge: true }) para que varios trabajadores cuenten en paralelo
 *   (incluso el mismo producto en distintas ubicaciones) sin sobrescribirse.
 * - Sin bucles infinitos: el flag isApplyingRemoteUpdate bloquea la re-escritura
 *   hacia Firestore cuando los cambios provienen de onSnapshot.
 */

const ENABLE_FIREBASE = true;

const firebaseConfig = {
  apiKey: "AIzaSyCexnT7CoeKnYJdqSKqUcBArjyBg85-y3c",
  authDomain: "gestinv-f6f14.firebaseapp.com",
  projectId: "gestinv-f6f14",
  storageBucket: "gestinv-f6f14.firebasestorage.app",
  messagingSenderId: "732216128424",
  appId: "1:732216128424:web:71b730febd39ab1f7b239d",
};

const FIRESTORE_COLLECTION = "gestinv_shared";
const FIRESTORE_DOCS = {
  inventory: "inventory",
  conway: "conway",
  dailyCounts: "daily_counts",
  dailyCustom: "daily_custom",
};

// Límite prudente para evitar exceder el máximo de 1 MiB por documento en Firestore.
const MAX_SYNC_BASE64_LENGTH = 750000;
const SYNC_DEBOUNCE_MS = 350;

let firebaseApp = null;
let firebaseAuth = null;
let firestoreDb = null;
let firebaseInitialized = false;
let currentFirebaseUser = null;
let currentSyncStatus = "sin_sesion"; // 'sincronizado' | 'sincronizando' | 'sin_conexion' | 'sin_sesion' | 'error'
let currentSyncErrorMsg = "";
let isApplyingRemoteUpdate = false;
let activeUnsubscribers = [];
let statusListeners = [];
let remoteCallbacks = null;
let persistenceEnabled = false;
let pendingWriteCount = 0;
let authFlowEpoch = 0;
let isBootstrappingAuth = false;

// Estado conocido de sesiones activas en la nube para bloquear cargas simultáneas de Excel.
let remoteSessionsCache = {
  inventory: { loaded: false, active: false, fileName: "", sessionId: null },
  conway: { loaded: false, active: false, fileName: "", sessionId: null },
};

// Caché de último estado conocido para calcular parches granulares y evitar sobrescrituras.
let syncMeta = {
  inventorySessionId: null,
  inventoryFileName: "",
  inventoryCountMap: {},
  inventoryProductsSig: "",
  conwaySessionId: null,
  conwayFileName: "",
  conwayStocksMap: {},
  conwayItemsSig: "",
  dailyCountsMap: {},
  dailyCustom: { flags: {}, overrides: {}, customItemCodes: [] },
};

// Temporizadores y colas de escritura debounced.
const debounceTimers = {
  inventoryCounts: null,
  inventoryMeta: null,
  conwayStocks: null,
  conwayMeta: null,
  dailyCounts: null,
  dailyCustom: null,
};

let pendingInventoryCountPatch = {};
let pendingConwayStockPatch = {};
let pendingDailyCountPatch = {};
let pendingDailyCustomPayload = null;
let pendingInventoryMetaFull = null;
let pendingConwayMetaFull = null;
let pendingFullUploadSessionId = {
  inventory: null,
  conway: null,
};

// ==========================================
// 1. UTILIDADES DE CLAVES Y ESTADO
// ==========================================

/**
 * Sanitiza un fragmento de clave para mapas de Firestore manteniendo legibilidad
 * y evitando caracteres conflictivos o patrones reservados (__...__).
 * @param {string|number} raw Texto original (código, ubicación o ID).
 * @returns {string} Segmento seguro para usar como parte de una clave de mapa.
 */
function sanitizeSyncKeyPart(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/[./\[\]*~|]/g, "_")
    .replace(/__/g, "_");
  return cleaned || "sin_clave";
}

/**
 * Construye una clave única y determinista para guardar un conteo de Inventario Mensual
 * en el mapa `counts` de Firestore.
 * Cuando el producto tiene 2 o más ubicaciones incluye producto + ubicación + formato,
 * de modo que dos trabajadores pueden contar ubicaciones distintas del mismo producto
 * simultáneamente sin pisarse.
 * @param {Object} product Producto de Inventario Mensual.
 * @param {number} formatIdx Índice del formato dentro de `product.formats`.
 * @param {string|null} [location=null] Nombre de la ubicación (si es multi-ubicación).
 * @param {boolean} [hasDuplicateCode=false] Si otro producto comparte el mismo código.
 * @returns {string} Clave de conteo para Firestore.
 */
function buildInventoryCountKey(
  product,
  formatIdx,
  location = null,
  hasDuplicateCode = false,
) {
  const code = String(product?.code || "").trim();
  const idPart = String(product?.id || "").trim();
  const baseRaw =
    code && !hasDuplicateCode ? code : idPart || code || "producto";
  const baseKey = sanitizeSyncKeyPart(baseRaw);
  const loc = location ? String(location).trim() : "";
  if (loc) {
    return `${baseKey}|${sanitizeSyncKeyPart(loc)}|f${formatIdx}`;
  }
  return `${baseKey}|f${formatIdx}`;
}

/**
 * Detecta códigos de producto duplicados dentro de una lista de inventario para
 * desambiguar las claves de conteo en Firestore si fuera necesario.
 * @param {Array<Object>} products Lista de productos.
 * @returns {Set<string>} Conjunto de códigos repetidos.
 */
function findDuplicateProductCodes(products) {
  const seen = new Set();
  const duplicates = new Set();
  (products || []).forEach((p) => {
    const code = String(p?.code || "").trim();
    if (!code) return;
    if (seen.has(code)) duplicates.add(code);
    else seen.add(code);
  });
  return duplicates;
}

/**
 * Genera una firma compacta de metadatos de productos de inventario (sin los conteos)
 * para saber si hubo altas, ediciones o cambios de ubicación.
 * @param {Array<Object>} products Lista de productos.
 * @returns {string} Firma JSON compacta.
 */
function buildInventoryProductsSignature(products) {
  return JSON.stringify(
    (products || []).map((p) => ({
      id: p.id,
      rowIndex: p.rowIndex,
      code: p.code,
      name: p.name,
      family: p.family,
      subFamily: p.subFamily,
      location: p.location,
      isNewLocation: Boolean(p.isNewLocation),
      locationModified: Boolean(p.locationModified),
      isEdited: Boolean(p.isEdited),
      isAdded: Boolean(p.isAdded),
      maxOriginalFormatCol: p.maxOriginalFormatCol,
      units: (p.formats || []).map((f) => ({ c: f.colIndex, u: f.unit })),
    })),
  );
}

/**
 * Genera una firma compacta de metadatos de artículos Conway (sin stockAlmacen).
 * @param {Array<Object>} items Lista de artículos Conway.
 * @returns {string} Firma JSON compacta.
 */
function buildConwayItemsSignature(items) {
  return JSON.stringify(
    (items || []).map((i) => ({
      id: i.id,
      rowIndex: i.rowIndex,
      code: i.code,
      ingredient: i.ingredient,
      rawIngredient: i.rawIngredient,
      cantidadTotal: i.cantidadTotal,
      coeficiente: i.coeficiente,
      missingCoefficient: Boolean(i.missingCoefficient),
      isEdited: Boolean(i.isEdited),
    })),
  );
}

/**
 * Extrae el mapa plano de conteos de inventario listo para Firestore (`counts`).
 * @param {Array<Object>} products Productos de inventario.
 * @returns {Object<string, number|null>} Mapa clave-valor de conteos.
 */
function extractInventoryCountMap(products) {
  const map = {};
  const duplicates = findDuplicateProductCodes(products);
  (products || []).forEach((p) => {
    const hasDup = duplicates.has(String(p.code || "").trim());
    const locs =
      typeof getProductLocations === "function"
        ? getProductLocations(p)
        : [];
    const formats = Array.isArray(p.formats) ? p.formats : [];

    if (locs.length >= 2) {
      locs.forEach((loc) => {
        const locCounts =
          p.countsByLocation &&
          Object.prototype.hasOwnProperty.call(p.countsByLocation, loc) &&
          Array.isArray(p.countsByLocation[loc])
            ? p.countsByLocation[loc]
            : [];
        formats.forEach((_, idx) => {
          const rawVal = locCounts[idx];
          const num =
            rawVal !== null && rawVal !== undefined && rawVal !== ""
              ? Number(rawVal)
              : NaN;
          map[buildInventoryCountKey(p, idx, loc, hasDup)] = Number.isFinite(num)
            ? num
            : null;
        });
      });
    } else {
      formats.forEach((f, idx) => {
        const num =
          f.value !== null && f.value !== undefined && f.value !== ""
            ? Number(f.value)
            : NaN;
        map[buildInventoryCountKey(p, idx, null, hasDup)] = Number.isFinite(num)
          ? num
          : null;
      });
    }
  });
  return map;
}

/**
 * Extrae únicamente los metadatos serializables de productos de inventario (sin cantidades
 * ni activeLocation) para almacenarlos sin interferir con el mapa granular `counts`.
 * @param {Array<Object>} products Productos de inventario.
 * @returns {Array<Object>} Lista de metadatos de productos.
 */
function extractInventoryProductMeta(products) {
  return (products || []).map((p) => ({
    id: p.id,
    rowIndex: p.rowIndex ?? null,
    code: p.code || "",
    name: p.name || "",
    family: p.family || "Sin familia",
    subFamily: p.subFamily || "",
    location: p.location || "Sin asignar",
    isNewLocation: Boolean(p.isNewLocation),
    locationModified: Boolean(p.locationModified),
    isEdited: Boolean(p.isEdited),
    isAdded: Boolean(p.isAdded),
    maxOriginalFormatCol: p.maxOriginalFormatCol ?? 6,
    formats: (p.formats || []).map((f) => ({
      colIndex: f.colIndex,
      unit: f.unit,
    })),
  }));
}

/**
 * Extrae los stocks actuales de Pedido Conway indexados por id de artículo.
 * @param {Array<Object>} items Artículos Conway.
 * @returns {Object<string, number|null>} Mapa id -> stockAlmacen.
 */
function extractConwayStocksMap(items) {
  const map = {};
  (items || []).forEach((item) => {
    const val = item.stockAlmacen;
    const num =
      val !== null && val !== undefined && val !== "" ? Number(val) : NaN;
    if (
      typeof item.id === "string" &&
      item.id &&
      item.id !== "__proto__" &&
      item.id !== "constructor" &&
      item.id !== "prototype"
    ) {
      map[item.id] = Number.isFinite(num) ? num : null;
    }
  });
  return map;
}

/**
 * Extrae los metadatos serializables de artículos Conway sin `stockAlmacen`.
 * @param {Array<Object>} items Artículos Conway.
 * @returns {Array<Object>} Lista de metadatos.
 */
function extractConwayItemMeta(items) {
  return (items || []).map((item) => {
    const clone = { ...item };
    delete clone.stockAlmacen;
    return clone;
  });
}

/**
 * Genera un identificador único usando crypto.randomUUID() cuando está disponible,
 * con respaldo basado en marca temporal y componente aleatorio para navegadores antiguos.
 * @param {string} [prefix="id"] Prefijo descriptivo para el identificador.
 * @returns {string} Identificador único con formato `${prefix}_${uniquePart}`.
 */
function generateUniqueId(prefix = "id") {
  const safePrefix =
    String(prefix || "id").replace(/[^a-zA-Z0-9_-]/g, "_") || "id";
  const uniquePart =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `${safePrefix}_${uniquePart}`;
}

/**
 * Genera un identificador único para nuevas sesiones de Inventario o Conway.
 * @param {string} prefix Prefijo descriptivo ("inv" | "conway").
 * @returns {string} ID único de sesión.
 */
function generateSyncSessionId(prefix) {
  return generateUniqueId(prefix);
}

/**
 * Compara dos valores de conteo diario ({ cajas, unidades }).
 * @param {Object|undefined} a Primer valor.
 * @param {Object|undefined} b Segundo valor.
 * @returns {boolean} true si representan el mismo conteo.
 */
function areDailyCountEntriesEqual(a, b) {
  const aC = a?.cajas ?? null;
  const aU = a?.unidades ?? null;
  const bC = b?.cajas ?? null;
  const bU = b?.unidades ?? null;
  return aC === bC && aU === bU;
}

// ==========================================
// 2. GESTIÓN DE ESTADO DE SINCRONIZACIÓN
// ==========================================

/**
 * Actualiza el estado actual de sincronización y notifica a los suscriptores de la UI.
 * @param {"sincronizado"|"sincronizando"|"sin_conexion"|"sin_sesion"|"error"} nextStatus Nuevo estado.
 * @param {string} [errorMsg=""] Detalle opcional si el estado es error.
 */
function setSyncStatus(nextStatus, errorMsg = "") {
  currentSyncStatus = nextStatus;
  currentSyncErrorMsg = nextStatus === "error" ? errorMsg : "";
  statusListeners.forEach((cb) => {
    try {
      cb(getFirebaseSyncInfo());
    } catch (err) {
      console.warn("Error en listener de estado Firebase:", err);
    }
  });
}

/**
 * Devuelve información legible del estado actual de Firebase Auth y Firestore.
 * @returns {{enabled: boolean, initialized: boolean, status: string, error: string, user: Object|null, email: string, online: boolean, isAuthenticated: boolean, remoteSessions: Object}}
 */
function getFirebaseSyncInfo() {
  return {
    enabled: ENABLE_FIREBASE,
    initialized: firebaseInitialized,
    status: currentSyncStatus,
    error: currentSyncErrorMsg,
    user: currentFirebaseUser,
    email: currentFirebaseUser?.email || "",
    online: navigator.onLine !== false,
    isAuthenticated: Boolean(currentFirebaseUser),
    remoteSessions: {
      inventory: { ...remoteSessionsCache.inventory },
      conway: { ...remoteSessionsCache.conway },
    },
  };
}

/**
 * Devuelve el estado de sesión activa en Firestore cacheado para un modo dado.
 * @param {"inventory"|"conway"} mode Modo a consultar.
 * @returns {{loaded: boolean, active: boolean, fileName: string, sessionId: string|null}}
 */
function getRemoteSessionInfo(mode) {
  const entry = remoteSessionsCache[mode === "conway" ? "conway" : "inventory"];
  return { ...entry };
}

/**
 * Actualiza la caché de sesión activa remota y notifica siempre a la UI de bloqueo
 * tras recibir un snapshot o una lectura del servidor.
 * @param {"inventory"|"conway"} mode Modo actualizado.
 * @param {Object|null} data Datos del documento de Firestore (null si no existe).
 * @param {boolean} [forceNotify=false] Si es true, fuerza la notificación a la UI aunque no cambien campos.
 */
function updateRemoteSessionCache(mode, data, forceNotify = false) {
  const key = mode === "conway" ? "conway" : "inventory";
  const prev = remoteSessionsCache[key];
  const isDocActive = Boolean(data && data.active === true);
  const next = {
    loaded: true,
    active: isDocActive,
    fileName: isDocActive ? String(data.fileName || "") : "",
    sessionId: data?.sessionId || null,
  };
  remoteSessionsCache[key] = next;

  const changed =
    prev.loaded !== next.loaded ||
    prev.active !== next.active ||
    prev.fileName !== next.fileName ||
    prev.sessionId !== next.sessionId;
  if ((changed || forceNotify) && remoteCallbacks?.onRemoteSessionLockChange) {
    try {
      remoteCallbacks.onRemoteSessionLockChange(key, { ...next });
    } catch (err) {
      console.warn("Error notificando cambio de bloqueo de sesión:", err);
    }
  }
}

/**
 * Indica si la carga de un nuevo Excel está bloqueada porque ya existe una sesión
 * compartida activa en Firestore para ese modo (o cargada localmente bajo sesión iniciada).
 * @param {"inventory"|"conway"} mode Modo a comprobar.
 * @returns {boolean} true si no se debe permitir subir un nuevo Excel.
 */
function isCloudUploadLocked(mode) {
  if (!isFirebaseSyncActive()) return false;
  const key = mode === "conway" ? "conway" : "inventory";
  if (remoteSessionsCache[key]?.active === true) return true;

  // Respaldo local inmediato: si el estado local ya tiene una sesión activa del mismo modo
  // mientras hay sesión iniciada en Firebase (ej. descargada de Firestore), bloquear también.
  const localState = typeof getState === "function" ? getState() : null;
  if (
    localState &&
    localState.mode === key &&
    localState.active === true &&
    Boolean(localState.sessionId)
  ) {
    const hasLocalItems =
      key === "conway"
        ? Array.isArray(localState.conwayItems) && localState.conwayItems.length > 0
        : Array.isArray(localState.products) && localState.products.length > 0;
    if (hasLocalItems) return true;
  }

  return false;
}

/**
 * Permite suscribirse a cambios del estado de sincronización o de usuario autenticado.
 * @param {Function} callback Función que recibe `getFirebaseSyncInfo()`.
 */
function onFirebaseSyncStatusChange(callback) {
  if (typeof callback === "function") {
    statusListeners.push(callback);
    callback(getFirebaseSyncInfo());
  }
}

/**
 * Indica si la app ha sido bloqueada por versión desactualizada obligatoria.
 * Cuando es true, no se permite ninguna escritura ni sincronización hacia Firestore.
 * @returns {boolean} true si el cliente está obsoleto.
 */
function isAppOutdated() {
  return Boolean(
    typeof window !== "undefined" && window.__GESTINV_OUTDATED__ === true,
  );
}

/**
 * Indica si Firebase está habilitado, inicializado y con usuario autenticado.
 * @returns {boolean} true si se puede leer/escribir en Firestore.
 */
function isFirebaseSyncActive() {
  if (isAppOutdated()) return false;
  return Boolean(
    ENABLE_FIREBASE &&
      firebaseInitialized &&
      firestoreDb &&
      currentFirebaseUser,
  );
}

/**
 * Indica si se está aplicando una actualización remota de Firestore sobre el estado local.
 * @returns {boolean} true mientras dura la aplicación de un snapshot remoto.
 */
function isFirebaseApplyingRemote() {
  return isApplyingRemoteUpdate;
}

/**
 * Comprueba si hay escrituras locales en vuelo y actualiza el indicador visual.
 */
function updateStatusAfterWrite() {
  if (!currentFirebaseUser) {
    setSyncStatus("sin_sesion");
    return;
  }
  if (navigator.onLine === false) {
    setSyncStatus("sin_conexion");
    return;
  }
  setSyncStatus(pendingWriteCount > 0 ? "sincronizando" : "sincronizado");
}

// ==========================================
// 3. INICIALIZACIÓN SEGURA Y AUTENTICACIÓN
// ==========================================

/**
 * Inicializa Firebase App, Authentication (persistencia LOCAL) y Cloud Firestore
 * (persistencia offline nativa) de forma tolerante a fallos si no hay red o el CDN no cargó.
 * @param {Object} [callbacks={}] Hooks para aplicar cambios remotos sobre storage.js y la UI.
 * @returns {boolean} true si la inicialización fue correcta.
 */
function initFirebaseSync(callbacks = {}) {
  remoteCallbacks = callbacks;

  if (!ENABLE_FIREBASE) {
    setSyncStatus("sin_sesion");
    return false;
  }

  window.addEventListener("online", async () => {
    if (isAppOutdated()) return;
    if (typeof checkAppVersion === "function") {
      const outdated = await checkAppVersion();
      if (outdated || isAppOutdated()) return;
    }
    if (navigator.onLine === false) return;
    if (currentFirebaseUser) {
      if (
        typeof hasPendingLocalSync === "function" &&
        hasPendingLocalSync() &&
        !isBootstrappingAuth
      ) {
        const epoch = ++authFlowEpoch;
        bootstrapAuthenticatedSync(epoch);
        return;
      }
      flushPendingFirebaseWrites();
      setSyncStatus(pendingWriteCount > 0 ? "sincronizando" : "sincronizado");
    } else {
      setSyncStatus("sin_sesion");
    }
  });

  window.addEventListener("offline", () => {
    if (currentFirebaseUser) {
      setSyncStatus("sin_conexion");
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (isAppOutdated()) return;
    if (document.visibilityState === "hidden" && currentFirebaseUser) {
      flushPendingFirebaseWrites();
    }
  });

  window.addEventListener("pagehide", () => {
    if (isAppOutdated()) return;
    if (currentFirebaseUser) {
      flushPendingFirebaseWrites();
    }
  });

  if (typeof firebase === "undefined" || !firebase.initializeApp) {
    console.warn(
      "SDK de Firebase no disponible; GestInv continuará funcionando en modo local.",
    );
    setSyncStatus(navigator.onLine === false ? "sin_conexion" : "sin_sesion");
    return false;
  }

  try {
    firebaseApp = firebase.apps.length
      ? firebase.app()
      : firebase.initializeApp(firebaseConfig);
    firebaseAuth = firebase.auth();
    firestoreDb = firebase.firestore();
    firebaseInitialized = true;
  } catch (err) {
    console.warn("No se pudo inicializar Firebase:", err);
    setSyncStatus("error", "No se pudo iniciar la sincronización.");
    return false;
  }

  // Sesión persistente en local para no pedir credenciales en cada apertura del móvil.
  firebaseAuth
    .setPersistence(firebase.auth.Auth.Persistence.LOCAL)
    .catch((err) => {
      console.warn("No se pudo fijar persistencia local de Auth:", err);
    });

  // Persistencia offline de Firestore (útil en cámaras o congeladores sin cobertura).
  if (!persistenceEnabled && typeof firestoreDb.enablePersistence === "function") {
    persistenceEnabled = true;
    firestoreDb
      .enablePersistence({ synchronizeTabs: true })
      .catch((err) => {
        if (err && err.code === "failed-precondition") {
          console.warn(
            "Persistencia offline de Firestore no disponible (varias pestañas abiertas).",
          );
        } else if (err && err.code === "unimplemented") {
          console.warn(
            "El navegador no soporta persistencia offline de Firestore.",
          );
        } else {
          console.warn("Aviso al activar persistencia offline:", err);
        }
      });
  }

  firebaseAuth.onAuthStateChanged((user) => {
    const epoch = ++authFlowEpoch;
    currentFirebaseUser = user || null;
    if (currentFirebaseUser) {
      setSyncStatus(navigator.onLine === false ? "sin_conexion" : "sincronizando");
      bootstrapAuthenticatedSync(epoch);
    } else {
      stopFirestoreSubscriptions();
      clearPendingWriteTimers();
      isBootstrappingAuth = false;
      remoteSessionsCache = {
        inventory: { loaded: false, active: false, fileName: "", sessionId: null },
        conway: { loaded: false, active: false, fileName: "", sessionId: null },
      };
      setSyncStatus("sin_sesion");
      if (remoteCallbacks?.onRemoteSessionLockChange) {
        remoteCallbacks.onRemoteSessionLockChange("inventory", getRemoteSessionInfo("inventory"));
        remoteCallbacks.onRemoteSessionLockChange("conway", getRemoteSessionInfo("conway"));
      }
    }
  });

  return true;
}

/**
 * Inicia sesión con correo y contraseña en Firebase Authentication.
 * @param {string} email Correo electrónico.
 * @param {string} password Contraseña.
 * @returns {Promise<Object>} Credencial del usuario autenticado.
 */
async function signInWithFirebase(email, password) {
  if (!firebaseInitialized || !firebaseAuth) {
    throw new Error(
      "Firebase no está disponible en este momento. Comprueba tu conexión o usa el modo local.",
    );
  }
  const cleanEmail = String(email || "").trim();
  if (!cleanEmail || !password) {
    throw new Error("Introduce tu correo electrónico y contraseña.");
  }

  try {
    setSyncStatus("sincronizando");
    const cred = await firebaseAuth.signInWithEmailAndPassword(
      cleanEmail,
      password,
    );
    return cred.user;
  } catch (err) {
    setSyncStatus(navigator.onLine === false ? "sin_conexion" : "sin_sesion");
    throw new Error(translateFirebaseAuthError(err));
  }
}

/**
 * Cierra la sesión activa de Firebase Authentication manteniendo intactos los datos en localStorage
 * y sin activar `gestinv_pending_local_sync` (solo se marcará si el usuario edita después).
 * @returns {Promise<void>}
 */
async function signOutFromFirebase() {
  authFlowEpoch++;
  stopFirestoreSubscriptions();
  clearPendingWriteTimers();
  isBootstrappingAuth = false;
  if (firebaseAuth) {
    await firebaseAuth.signOut();
  }
  currentFirebaseUser = null;
  remoteSessionsCache = {
    inventory: { loaded: false, active: false, fileName: "", sessionId: null },
    conway: { loaded: false, active: false, fileName: "", sessionId: null },
  };
  syncMeta.dailyCustom = { flags: {}, overrides: {}, customItemCodes: [] };
  setSyncStatus("sin_sesion");
  if (remoteCallbacks?.onRemoteSessionLockChange) {
    remoteCallbacks.onRemoteSessionLockChange("inventory", getRemoteSessionInfo("inventory"));
    remoteCallbacks.onRemoteSessionLockChange("conway", getRemoteSessionInfo("conway"));
  }
}

/**
 * Traduce códigos de error habituales de Firebase Auth a mensajes claros en español.
 * @param {Error & {code?: string}} err Error de Firebase.
 * @returns {string} Mensaje legible para el usuario.
 */
function translateFirebaseAuthError(err) {
  const code = err?.code || "";
  if (
    code === "auth/invalid-credential" ||
    code === "auth/wrong-password" ||
    code === "auth/user-not-found"
  ) {
    return "Correo o contraseña incorrectos.";
  }
  if (code === "auth/invalid-email") {
    return "El formato del correo electrónico no es válido.";
  }
  if (code === "auth/too-many-requests") {
    return "Demasiados intentos fallidos. Espera un momento e inténtalo de nuevo.";
  }
  if (code === "auth/network-request-failed") {
    return "Sin conexión a internet. Puedes seguir trabajando en modo local.";
  }
  if (code === "auth/user-disabled") {
    return "Esta cuenta está deshabilitada.";
  }
  return "No se pudo iniciar sesión. Revisa tus datos o usa el modo local.";
}

// ==========================================
// 4. SUSCRIPCIONES EN TIEMPO REAL (onSnapshot)
// ==========================================

/**
 * Devuelve la referencia a uno de los documentos compartidos en `gestinv_shared`.
 * @param {"inventory"|"conway"|"dailyCounts"|"dailyCustom"} docKey Clave interna del documento.
 * @returns {Object} Referencia de documento de Firestore.
 */
function getSharedDocRef(docKey) {
  return firestoreDb.collection(FIRESTORE_COLLECTION).doc(FIRESTORE_DOCS[docKey]);
}

/**
 * Cancela todas las suscripciones activas a Firestore.
 */
function stopFirestoreSubscriptions() {
  activeUnsubscribers.forEach((unsub) => {
    try {
      if (typeof unsub === "function") unsub();
    } catch (e) {
      // Se ignora si la suscripción ya fue cerrada.
    }
  });
  activeUnsubscribers = [];
}

/**
 * Cancela los temporizadores de escritura debounced pendientes.
 */
function clearPendingWriteTimers() {
  Object.keys(debounceTimers).forEach((k) => {
    if (debounceTimers[k]) {
      clearTimeout(debounceTimers[k]);
      debounceTimers[k] = null;
    }
  });
  pendingInventoryCountPatch = {};
  pendingConwayStockPatch = {};
  pendingDailyCountPatch = {};
  pendingDailyCustomPayload = null;
  pendingInventoryMetaFull = null;
  pendingConwayMetaFull = null;
  pendingFullUploadSessionId = { inventory: null, conway: null };
  pendingWriteCount = 0;
}

/**
 * Lee un documento de Firestore priorizando servidor y cayendo a caché local solo si falla la red.
 * @param {"inventory"|"conway"|"dailyCounts"|"dailyCustom"} docKey Clave interna del documento.
 * @returns {Promise<Object>} Snapshot de Firestore.
 */
async function fetchSharedDocOnce(docKey) {
  const ref = getSharedDocRef(docKey);
  try {
    return await ref.get({ source: "server" });
  } catch (err) {
    if (navigator.onLine === false) {
      return await ref.get();
    }
    throw err;
  }
}

/**
 * Arranque seguro tras autenticarse en Firebase:
 * 1. Si existe `gestinv_pending_local_sync`, lee una vez con `get()` el estado en Firestore
 *    ANTES de activar `onSnapshot`.
 * 2. Valida por `sessionId` (Inventario y Conway):
 *    - Si coincide: fusiona solo las claves locales sucias con `set(..., { merge: true })`.
 *    - Si difiere (o se cerró en la nube): descarta conteos locales antiguos, limpia el flag
 *      pendiente y descarga la sesión remota para no mezclar meses.
 * 3. Fusiona `daily_counts` y `daily_custom` con `merge: true` si estaban pendientes.
 * 4. Solo cuando la operación confirma éxito limpia el flag pendiente y abre `onSnapshot`.
 * @param {number} epoch Identificador de la transición de autenticación actual.
 */
async function bootstrapAuthenticatedSync(epoch) {
  if (!isFirebaseSyncActive()) return;
  const pendingFlag =
    typeof loadPendingLocalSync === "function"
      ? loadPendingLocalSync()
      : { pending: false };

  if (!pendingFlag.pending) {
    startFirestoreSubscriptions();
    if (navigator.onLine !== false) {
      // Consulta rápida inicial para asegurar que el bloqueo visual esté actualizado
      // incluso antes de que llegue el primer evento de onSnapshot.
      Promise.all([
        checkCloudSessionLockFromServer("inventory").catch(() => null),
        checkCloudSessionLockFromServer("conway").catch(() => null),
      ]).finally(() => {
        if (epoch === authFlowEpoch && remoteCallbacks?.onRemoteSessionLockChange) {
          remoteCallbacks.onRemoteSessionLockChange("inventory", getRemoteSessionInfo("inventory"));
          remoteCallbacks.onRemoteSessionLockChange("conway", getRemoteSessionInfo("conway"));
        }
      });
    }
    return;
  }

  // En modo avión no intentamos bloquear el arranque: dejamos el flag pendiente
  // y la app seguirá funcionando offline hasta recuperar conexión.
  if (navigator.onLine === false) {
    setSyncStatus("sin_conexion");
    startFirestoreSubscriptions();
    return;
  }

  isBootstrappingAuth = true;
  setSyncStatus("sincronizando");

  try {
    const [invSnap, conwaySnap, dailyCountsSnap, dailyCustomSnap] =
      await Promise.all([
        fetchSharedDocOnce("inventory"),
        fetchSharedDocOnce("conway"),
        fetchSharedDocOnce("dailyCounts"),
        fetchSharedDocOnce("dailyCustom"),
      ]);

    if (epoch !== authFlowEpoch || !isFirebaseSyncActive()) return;

    await reconcilePendingLocalChangesWithServer(
      pendingFlag,
      invSnap,
      conwaySnap,
      dailyCountsSnap,
      dailyCustomSnap,
    );
  } catch (err) {
    console.warn("Error conciliando cambios locales pendientes antes de onSnapshot:", err);
    if (navigator.onLine === false) {
      setSyncStatus("sin_conexion");
    } else {
      setSyncStatus("error", "No se pudieron conciliar los cambios locales.");
    }
  } finally {
    if (epoch === authFlowEpoch) {
      isBootstrappingAuth = false;
      if (isFirebaseSyncActive()) {
        startFirestoreSubscriptions();
        if (remoteCallbacks?.onRemoteSessionLockChange) {
          remoteCallbacks.onRemoteSessionLockChange("inventory", getRemoteSessionInfo("inventory"));
          remoteCallbacks.onRemoteSessionLockChange("conway", getRemoteSessionInfo("conway"));
        }
      }
    }
  }
}

/**
 * Concilia los cambios locales pendientes con el estado recién leído de Firestore.
 * Exportada en ámbito global para poder probarse de forma determinista con snapshots simulados.
 * @param {Object} pendingFlag Estado de `gestinv_pending_local_sync`.
 * @param {Object} invSnap Snapshot de `gestinv_shared/inventory`.
 * @param {Object} conwaySnap Snapshot de `gestinv_shared/conway`.
 * @param {Object} dailyCountsSnap Snapshot de `gestinv_shared/daily_counts`.
 * @param {Object} dailyCustomSnap Snapshot de `gestinv_shared/daily_custom`.
 */
async function reconcilePendingLocalChangesWithServer(
  pendingFlag,
  invSnap,
  conwaySnap,
  dailyCountsSnap,
  dailyCustomSnap,
) {
  if (isAppOutdated()) return;
  const localState = typeof getState === "function" ? getState() : createEmptyState();
  const invData = invSnap && invSnap.exists ? invSnap.data() || {} : null;
  const conwayData = conwaySnap && conwaySnap.exists ? conwaySnap.data() || {} : null;
  const dailyCountsData =
    dailyCountsSnap && dailyCountsSnap.exists ? dailyCountsSnap.data() || {} : null;
  const dailyCustomData =
    dailyCustomSnap && dailyCustomSnap.exists ? dailyCustomSnap.data() || {} : null;

  updateRemoteSessionCache("inventory", invData);
  updateRemoteSessionCache("conway", conwayData);

  // ---- A. INVENTARIO MENSUAL ----
  if (pendingFlag.inventory) {
    const remoteActive = Boolean(
      invData &&
        invData.active === true &&
        Array.isArray(invData.products) &&
        invData.products.length > 0,
    );
    const remoteSessionId = invData?.sessionId || null;

    if (localState.mode === "inventory" && localState.products.length > 0) {
      if (!invData) {
        // No existe sesión remota aún: subimos la sesión local completa.
        const uploaded = await pushFullInventoryState(localState);
        if (uploaded && typeof clearPendingLocalSync === "function") {
          clearPendingLocalSync("inventory");
        }
      } else if (
        remoteActive &&
        localState.sessionId &&
        localState.sessionId === remoteSessionId
      ) {
        // Mismo sessionId: fusionamos únicamente las claves locales sucias con merge: true.
        const dirtyCounts =
          pendingFlag.inventoryCounts &&
          Object.keys(pendingFlag.inventoryCounts).length > 0
            ? { ...pendingFlag.inventoryCounts }
            : null;
        const mergePayload = {
          updatedAt: getServerTimestamp(),
          updatedBy: currentFirebaseUser?.email || "",
        };
        if (dirtyCounts) {
          const firestoreCounts = {};
          Object.keys(dirtyCounts).forEach((k) => {
            if (!isSafeSyncMapKey(k)) return;
            firestoreCounts[k] =
              dirtyCounts[k] === "__DELETE__"
                ? firebase.firestore.FieldValue.delete()
                : dirtyCounts[k];
          });
          mergePayload.counts = firestoreCounts;
        }
        if (pendingFlag.inventoryMetaDirty) {
          mergePayload.products = extractInventoryProductMeta(localState.products);
          mergePayload.locationChanges = Array.isArray(localState.locationChanges)
            ? localState.locationChanges
            : [];
        }

        if (dirtyCounts || pendingFlag.inventoryMetaDirty) {
          if (isAppOutdated()) return;
          await getSharedDocRef("inventory").set(mergePayload, { merge: true });
        }

        const mergedCounts = { ...(invData.counts || {}) };
        if (dirtyCounts) {
          Object.keys(dirtyCounts).forEach((k) => {
            if (!isSafeSyncMapKey(k)) return;
            if (dirtyCounts[k] === "__DELETE__") delete mergedCounts[k];
            else mergedCounts[k] = dirtyCounts[k];
          });
        }

        const mergedRemoteData = {
          ...invData,
          counts: mergedCounts,
          ...(pendingFlag.inventoryMetaDirty
            ? {
                products: extractInventoryProductMeta(localState.products),
                locationChanges: Array.isArray(localState.locationChanges)
                  ? localState.locationChanges
                  : [],
              }
            : {}),
        };
        if (typeof clearPendingLocalSync === "function") {
          clearPendingLocalSync("inventory");
        }
        applyRemoteInventorySnapshot(mergedRemoteData, { forceAdopt: true });
      } else {
        // sessionId distinto o sesión cerrada en la nube: descartamos conteos locales antiguos.
        if (typeof clearPendingLocalSync === "function") {
          clearPendingLocalSync("inventory");
        }
        applyRemoteInventorySnapshot(invData, { forceAdopt: true });
        if (typeof showToast === "function") {
          showToast(
            remoteActive
              ? "ℹ️ Se detectó una nueva sesión de Inventario en la nube. Se descargaron los datos actuales sin mezclar conteos antiguos."
              : "ℹ️ La sesión de Inventario se había finalizado en la nube. Se descartaron los cambios locales antiguos.",
            5500,
          );
        }
      }
    } else {
      if (typeof clearPendingLocalSync === "function") {
        clearPendingLocalSync("inventory");
      }
      if (invData && remoteActive) {
        applyRemoteInventorySnapshot(invData);
      }
    }
  }

  // ---- B. PEDIDO CONWAY ----
  if (pendingFlag.conway) {
    const remoteActive = Boolean(
      conwayData &&
        conwayData.active === true &&
        Array.isArray(conwayData.items) &&
        conwayData.items.length > 0,
    );
    const remoteSessionId = conwayData?.sessionId || null;

    if (localState.mode === "conway" && localState.conwayItems.length > 0) {
      if (!conwayData) {
        const uploaded = await pushFullConwayState(localState);
        if (uploaded && typeof clearPendingLocalSync === "function") {
          clearPendingLocalSync("conway");
        }
      } else if (
        remoteActive &&
        localState.sessionId &&
        localState.sessionId === remoteSessionId
      ) {
        const dirtyStocks =
          pendingFlag.conwayStocks &&
          Object.keys(pendingFlag.conwayStocks).length > 0
            ? { ...pendingFlag.conwayStocks }
            : null;
        const mergePayload = {
          updatedAt: getServerTimestamp(),
          updatedBy: currentFirebaseUser?.email || "",
        };
        if (dirtyStocks) {
          mergePayload.stocks = dirtyStocks;
        }
        if (pendingFlag.conwayMetaDirty) {
          mergePayload.items = extractConwayItemMeta(localState.conwayItems);
        }

        if (dirtyStocks || pendingFlag.conwayMetaDirty) {
          if (isAppOutdated()) return;
          await getSharedDocRef("conway").set(mergePayload, { merge: true });
        }

        const mergedRemoteData = {
          ...conwayData,
          stocks: {
            ...(conwayData.stocks || {}),
            ...(dirtyStocks || {}),
          },
          ...(pendingFlag.conwayMetaDirty
            ? { items: extractConwayItemMeta(localState.conwayItems) }
            : {}),
        };
        if (typeof clearPendingLocalSync === "function") {
          clearPendingLocalSync("conway");
        }
        applyRemoteConwaySnapshot(mergedRemoteData, { forceAdopt: true });
      } else {
        if (typeof clearPendingLocalSync === "function") {
          clearPendingLocalSync("conway");
        }
        applyRemoteConwaySnapshot(conwayData, { forceAdopt: true });
        if (typeof showToast === "function") {
          showToast(
            remoteActive
              ? "ℹ️ Se detectó una nueva sesión de Pedido Conway en la nube. Se descargaron los datos actuales sin mezclar conteos antiguos."
              : "ℹ️ La sesión de Pedido Conway se había finalizado en la nube. Se descartaron los cambios locales antiguos.",
            5500,
          );
        }
      }
    } else {
      if (typeof clearPendingLocalSync === "function") {
        clearPendingLocalSync("conway");
      }
      if (conwayData && remoteActive) {
        applyRemoteConwaySnapshot(conwayData);
      }
    }
  }

  // ---- C. PEDIDO DIARIO ----
  if (pendingFlag.daily) {
    const dirtyDaily = pendingFlag.dailyCounts || {};
    const dirtyCodes = Object.keys(dirtyDaily);
    if (dirtyCodes.length > 0) {
      const firestoreCountsPatch = {};
      dirtyCodes.forEach((code) => {
        firestoreCountsPatch[code] =
          dirtyDaily[code] === "__DELETE__"
            ? firebase.firestore.FieldValue.delete()
            : dirtyDaily[code];
      });
      if (isAppOutdated()) return;
      await getSharedDocRef("dailyCounts").set(
        {
          counts: firestoreCountsPatch,
          updatedAt: getServerTimestamp(),
          updatedBy: currentFirebaseUser?.email || "",
        },
        { merge: true },
      );
      const mergedDaily = { ...(dailyCountsData?.counts || {}) };
      dirtyCodes.forEach((code) => {
        if (dirtyDaily[code] === "__DELETE__") delete mergedDaily[code];
        else mergedDaily[code] = dirtyDaily[code];
      });
      applyRemoteDailyCountsSnapshot({ counts: mergedDaily });
    } else if (dailyCountsData) {
      applyRemoteDailyCountsSnapshot(dailyCountsData);
    }

    if (pendingFlag.dailyCustomDirty) {
      if (isAppOutdated()) return;
      const localCustom =
        typeof loadDailyCustomizations === "function"
          ? loadDailyCustomizations()
          : { flags: {}, overrides: {}, customItems: [] };
      const mergedFlags = {
        ...copySafeSyncMap(dailyCustomData?.flags),
        ...copySafeSyncMap(localCustom.flags),
      };
      const mergedOverrides = {
        ...copySafeSyncMap(dailyCustomData?.overrides),
        ...copySafeSyncMap(localCustom.overrides),
      };
      const mergedCustomItems = mergeDailyCustomItems(
        dailyCustomData?.customItems,
        localCustom.customItems,
      );
      await getSharedDocRef("dailyCustom").set(
        {
          flags: mergedFlags,
          overrides: mergedOverrides,
          customItems: mergedCustomItems,
          updatedAt: getServerTimestamp(),
          updatedBy: currentFirebaseUser?.email || "",
        },
        { merge: true },
      );
      applyRemoteDailyCustomSnapshot({
        flags: mergedFlags,
        overrides: mergedOverrides,
        customItems: mergedCustomItems,
      });
    } else if (dailyCustomData) {
      applyRemoteDailyCustomSnapshot(dailyCustomData);
    }

    if (typeof clearPendingLocalSync === "function") {
      clearPendingLocalSync("daily");
    }
  }
}

/**
 * Consulta en el servidor si un módulo ya tiene un Excel activo (`active === true`).
 * @param {"inventory"|"conway"} mode Modo a comprobar.
 * @returns {Promise<{locked: boolean, fileName: string, sessionId: string|null, data: Object|null}>}
 */
async function checkCloudSessionLockFromServer(mode) {
  const key = mode === "conway" ? "conway" : "inventory";
  if (!isFirebaseSyncActive()) {
    return { locked: false, fileName: "", sessionId: null, data: null };
  }
  if (navigator.onLine === false) {
    const localLocked = isCloudUploadLocked(key);
    const info = getRemoteSessionInfo(key);
    return {
      locked: localLocked,
      fileName: info.fileName || (state?.mode === key ? state.fileName || "" : ""),
      sessionId: info.sessionId || (state?.mode === key ? state.sessionId || null : null),
      data: null,
    };
  }
  const snap = await fetchSharedDocOnce(key);
  const data = snap.exists ? snap.data() || {} : null;
  updateRemoteSessionCache(key, data, true);
  const info = getRemoteSessionInfo(key);
  return {
    locked: info.active,
    fileName: info.fileName,
    sessionId: info.sessionId,
    data,
  };
}

/**
 * Descarga y adopta explícitamente la sesión compartida activa en Firestore para un modo.
 * @param {"inventory"|"conway"} mode Modo al que unirse.
 * @returns {Promise<boolean>} true si existía sesión activa y se cargó correctamente.
 */
async function joinSharedCloudSession(mode) {
  const key = mode === "conway" ? "conway" : "inventory";
  if (!isFirebaseSyncActive()) return false;
  const check = await checkCloudSessionLockFromServer(key);
  if (!check.locked || !check.data) return false;
  if (typeof clearPendingLocalSync === "function") {
    clearPendingLocalSync(key);
  }
  if (key === "conway") {
    applyRemoteConwaySnapshot(check.data, { forceAdopt: true });
  } else {
    applyRemoteInventorySnapshot(check.data, { forceAdopt: true });
  }
  return true;
}

/**
 * Cierra explícitamente la sesión compartida activa en Firestore (`active: false`)
 * para todos los dispositivos y limpia el estado local si coincidía con ese modo.
 * @param {"inventory"|"conway"} mode Modo cuya sesión compartida se finaliza.
 * @returns {Promise<void>}
 */
async function closeSharedCloudSession(mode) {
  const key = mode === "conway" ? "conway" : "inventory";
  const localState = typeof getState === "function" ? getState() : null;
  const expectedSessionId =
    (localState && localState.mode === key && localState.sessionId) ||
    syncMeta[key === "conway" ? "conwaySessionId" : "inventorySessionId"] ||
    remoteSessionsCache[key]?.sessionId ||
    null;
  let cleared = true;
  if (isFirebaseSyncActive()) {
    cleared = await syncClearSessionToFirebase(key, expectedSessionId);
  }
  if (cleared === false) {
    return;
  }
  if (localState && localState.mode === key && typeof clearStorageSession === "function") {
    clearStorageSession({ clearRemote: false });
  }
  updateRemoteSessionCache(key, {
    active: false,
    sessionId: syncMeta[key === "conway" ? "conwaySessionId" : "inventorySessionId"],
  });
}

/**
 * Activa los listeners en tiempo real (`onSnapshot`) sobre los cuatro documentos
 * compartidos de la colección `gestinv_shared`.
 */
function startFirestoreSubscriptions() {
  if (!isFirebaseSyncActive()) return;
  stopFirestoreSubscriptions();

  const handleSnapshotError = (label) => (err) => {
    console.warn(`Error en suscripción Firestore (${label}):`, err);
    if (navigator.onLine === false) {
      setSyncStatus("sin_conexion");
    } else if (err && err.code === "permission-denied") {
      setSyncStatus("error", "Sin permisos en Firestore.");
    } else {
      setSyncStatus("error", "Error al sincronizar datos.");
    }
  };

  // 1. Inventario Mensual
  activeUnsubscribers.push(
    getSharedDocRef("inventory").onSnapshot(
      { includeMetadataChanges: true },
      (snapshot) => {
        if (!snapshot.exists) {
          if (snapshot.metadata.fromCache) return;
          updateRemoteSessionCache("inventory", null, true);
          const localState = typeof getState === "function" ? getState() : null;
          if (
            localState &&
            localState.mode === "inventory" &&
            Array.isArray(localState.products) &&
            localState.products.length > 0 &&
            !syncMeta.inventorySessionId
          ) {
            pushFullInventoryState(localState);
          }
          updateStatusAfterWrite();
          return;
        }
        const data = snapshot.data() || {};
        updateRemoteSessionCache("inventory", data, true);
        applyRemoteInventorySnapshot(data);
        if (snapshot.metadata.fromCache && navigator.onLine === false) {
          setSyncStatus("sin_conexion");
        } else if (snapshot.metadata.hasPendingWrites) {
          setSyncStatus("sincronizando");
        } else {
          updateStatusAfterWrite();
        }
      },
      handleSnapshotError("inventory"),
    ),
  );

  // 2. Pedido Conway
  activeUnsubscribers.push(
    getSharedDocRef("conway").onSnapshot(
      { includeMetadataChanges: true },
      (snapshot) => {
        if (!snapshot.exists) {
          if (snapshot.metadata.fromCache) return;
          updateRemoteSessionCache("conway", null, true);
          const localState = typeof getState === "function" ? getState() : null;
          if (
            localState &&
            localState.mode === "conway" &&
            Array.isArray(localState.conwayItems) &&
            localState.conwayItems.length > 0 &&
            !syncMeta.conwaySessionId
          ) {
            pushFullConwayState(localState);
          }
          return;
        }
        const data = snapshot.data() || {};
        updateRemoteSessionCache("conway", data, true);
        applyRemoteConwaySnapshot(data);
        if (snapshot.metadata.fromCache && navigator.onLine === false) {
          setSyncStatus("sin_conexion");
        } else if (snapshot.metadata.hasPendingWrites) {
          setSyncStatus("sincronizando");
        } else {
          updateStatusAfterWrite();
        }
      },
      handleSnapshotError("conway"),
    ),
  );

  // 3. Conteos de Pedido Diario
  activeUnsubscribers.push(
    getSharedDocRef("dailyCounts").onSnapshot(
      { includeMetadataChanges: true },
      (snapshot) => {
        if (!snapshot.exists) {
          if (snapshot.metadata.fromCache) return;
          const localCounts =
            typeof loadDailyCounts === "function" ? loadDailyCounts() : {};
          if (Object.keys(localCounts).length > 0) {
            pushFullDailyCounts(localCounts);
          }
          return;
        }
        applyRemoteDailyCountsSnapshot(snapshot.data() || {});
        if (snapshot.metadata.fromCache && navigator.onLine === false) {
          setSyncStatus("sin_conexion");
        } else if (!snapshot.metadata.hasPendingWrites) {
          updateStatusAfterWrite();
        }
      },
      handleSnapshotError("daily_counts"),
    ),
  );

  // 4. Personalizaciones de Pedido Diario
  activeUnsubscribers.push(
    getSharedDocRef("dailyCustom").onSnapshot(
      { includeMetadataChanges: true },
      (snapshot) => {
        if (!snapshot.exists) {
          if (snapshot.metadata.fromCache) return;
          const localCustom =
            typeof loadDailyCustomizations === "function"
              ? loadDailyCustomizations()
              : null;
          if (
            localCustom &&
            (Object.keys(localCustom.flags || {}).length > 0 ||
              Object.keys(localCustom.overrides || {}).length > 0 ||
              (localCustom.customItems || []).length > 0)
          ) {
            pushDailyCustomizations(localCustom);
          }
          return;
        }
        applyRemoteDailyCustomSnapshot(snapshot.data() || {});
        if (snapshot.metadata.fromCache && navigator.onLine === false) {
          setSyncStatus("sin_conexion");
        } else if (!snapshot.metadata.hasPendingWrites) {
          updateStatusAfterWrite();
        }
      },
      handleSnapshotError("daily_custom"),
    ),
  );
}

function isSafeSyncMapKey(key) {
  return (
    typeof key === "string" &&
    key.length > 0 &&
    key !== "__proto__" &&
    key !== "constructor" &&
    key !== "prototype" &&
    !/[./*[\]~]/.test(key) &&
    !/^__.*__$/.test(key)
  );
}

function copySafeSyncMap(source) {
  const out = {};
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return out;
  }
  Object.keys(source).forEach((k) => {
    if (isSafeSyncMapKey(k)) {
      out[k] = source[k];
    }
  });
  return out;
}

/**
 * Fusiona dos arrays de `customItems` del Conteo Diario por `code` sin perder ítems remotos.
 * Las entradas locales prevalecen cuando comparten el mismo código.
 * @param {Array<Object>} remoteItems Ítems remotos actuales.
 * @param {Array<Object>} localItems Ítems locales.
 * @param {Set<string>} [removedCodes] Códigos eliminados localmente respecto al último snapshot conocido.
 * @returns {Array<Object>} Lista fusionada.
 */
function mergeDailyCustomItems(remoteItems, localItems, removedCodes = null) {
  const merged = [];
  const indexByCode = new Map();
  const addOrUpdate = (entry) => {
    if (!entry || typeof entry !== "object" || typeof entry.code !== "string") return;
    if (!isSafeSyncMapKey(entry.code)) return;
    if (indexByCode.has(entry.code)) {
      merged[indexByCode.get(entry.code)] = entry;
    } else {
      indexByCode.set(entry.code, merged.length);
      merged.push(entry);
    }
  };
  (Array.isArray(remoteItems) ? remoteItems : []).forEach((entry) => {
    if (removedCodes && entry && removedCodes.has(entry.code)) return;
    addOrUpdate(entry);
  });
  (Array.isArray(localItems) ? localItems : []).forEach(addOrUpdate);
  return merged;
}

/**
 * Reconstruye y fusiona un snapshot remoto de `gestinv_shared/inventory` sobre el estado local
 * sin disparar escrituras de vuelta hacia Firestore.
 * @param {Object} data Datos recibidos de Firestore.
 * @param {Object} [options={}] Opciones adicionales de fusión pasadas al callback remoto.
 */
function applyRemoteInventorySnapshot(data, options = {}) {
  if (!remoteCallbacks?.applyRemoteInventory) return;

  const mergedCounts = copySafeSyncMap(data.counts);
  // Preserva cambios locales en cola (debounce) para evitar sobrescribir lo que el usuario teclea ahora.
  Object.keys(pendingInventoryCountPatch).forEach((k) => {
    if (isSafeSyncMapKey(k)) {
      const val = pendingInventoryCountPatch[k];
      if (val === "__DELETE__") delete mergedCounts[k];
      else mergedCounts[k] = val;
    }
  });

  const payload = {
    active: data.active === true && Array.isArray(data.products) && data.products.length > 0,
    sessionId: typeof data.sessionId === "string" ? data.sessionId : null,
    fileName: typeof data.fileName === "string" ? data.fileName : "",
    sheetName: typeof data.sheetName === "string" ? data.sheetName : "Sheet1",
    locationColIndex:
      Number.isInteger(data.locationColIndex) &&
      data.locationColIndex >= 0 &&
      data.locationColIndex <= 10
        ? data.locationColIndex
        : 4,
    workbookBase64:
      typeof data.workbookBase64 === "string" ? data.workbookBase64 : "",
    products: Array.isArray(data.products) ? data.products : [],
    locationChanges: Array.isArray(data.locationChanges)
      ? data.locationChanges
      : [],
    counts: mergedCounts,
  };

  try {
    isApplyingRemoteUpdate = true;
    remoteCallbacks.applyRemoteInventory(payload, options);
    syncMeta.inventorySessionId = payload.sessionId;
    syncMeta.inventoryFileName = payload.fileName;
    syncMeta.inventoryCountMap = { ...mergedCounts };
    syncMeta.inventoryProductsSig = payload.active
      ? buildInventoryProductsSignature(payload.products)
      : "";
  } finally {
    isApplyingRemoteUpdate = false;
  }
}

/**
 * Reconstruye y fusiona un snapshot remoto de `gestinv_shared/conway` sobre el estado local.
 * @param {Object} data Datos recibidos de Firestore.
 * @param {{forceAdopt?: boolean}} [options={}] Opciones de adopción.
 */
function applyRemoteConwaySnapshot(data, options = {}) {
  if (!remoteCallbacks?.applyRemoteConway) return;

  const mergedStocks = copySafeSyncMap(data.stocks);
  Object.keys(pendingConwayStockPatch).forEach((k) => {
    if (isSafeSyncMapKey(k)) {
      mergedStocks[k] = pendingConwayStockPatch[k];
    }
  });

  const payload = {
    active: data.active === true && Array.isArray(data.items) && data.items.length > 0,
    sessionId: typeof data.sessionId === "string" ? data.sessionId : null,
    fileName: typeof data.fileName === "string" ? data.fileName : "",
    sheetName: typeof data.sheetName === "string" ? data.sheetName : "Sheet1",
    items: Array.isArray(data.items) ? data.items : [],
    stocks: mergedStocks,
  };

  try {
    isApplyingRemoteUpdate = true;
    remoteCallbacks.applyRemoteConway(payload, options);
    syncMeta.conwaySessionId = payload.sessionId;
    syncMeta.conwayFileName = payload.fileName;
    syncMeta.conwayStocksMap = { ...mergedStocks };
    syncMeta.conwayItemsSig = payload.active
      ? buildConwayItemsSignature(payload.items)
      : "";
  } finally {
    isApplyingRemoteUpdate = false;
  }
}

/**
 * Aplica un snapshot remoto de `gestinv_shared/daily_counts`.
 * @param {Object} data Datos recibidos de Firestore.
 */
function applyRemoteDailyCountsSnapshot(data) {
  if (!remoteCallbacks?.applyRemoteDailyCounts) return;

  const remoteCounts = copySafeSyncMap(data.counts);

  // Mantiene cambios locales en cola de debounce.
  Object.keys(pendingDailyCountPatch).forEach((code) => {
    if (!isSafeSyncMapKey(code)) return;
    const val = pendingDailyCountPatch[code];
    if (val === "__DELETE__") delete remoteCounts[code];
    else remoteCounts[code] = val;
  });

  try {
    isApplyingRemoteUpdate = true;
    remoteCallbacks.applyRemoteDailyCounts(remoteCounts);
    syncMeta.dailyCountsMap = cloneSimpleObject(remoteCounts);
  } finally {
    isApplyingRemoteUpdate = false;
  }
}

/**
 * Aplica un snapshot remoto de `gestinv_shared/daily_custom`.
 * @param {Object} data Datos recibidos de Firestore.
 */
function applyRemoteDailyCustomSnapshot(data) {
  if (!remoteCallbacks?.applyRemoteDailyCustom) return;
  const payload = {
    flags: copySafeSyncMap(data.flags),
    overrides: copySafeSyncMap(data.overrides),
    customItems: Array.isArray(data.customItems) ? data.customItems : [],
  };

  try {
    isApplyingRemoteUpdate = true;
    remoteCallbacks.applyRemoteDailyCustom(payload);
    syncMeta.dailyCustom = {
      flags: { ...payload.flags },
      overrides: { ...payload.overrides },
      customItemCodes: payload.customItems
        .filter((e) => e && typeof e.code === "string" && isSafeSyncMapKey(e.code))
        .map((e) => e.code),
    };
  } finally {
    isApplyingRemoteUpdate = false;
  }
}

// ==========================================
// 5. ESCRITURA GRANULAR Y SOBRESCRITURAS EXPLÍCITAS
// ==========================================

/**
 * Envuelve una promesa de escritura de Firestore gestionando contador pendiente y estado visual.
 * @param {Promise<void>} writePromise Operación Firestore.
 * @param {string} context Nombre de contexto para registro de errores.
 */
function trackFirestoreWrite(writePromise, context) {
  if (isAppOutdated()) return Promise.resolve(false);
  pendingWriteCount++;
  setSyncStatus(navigator.onLine === false ? "sin_conexion" : "sincronizando");

  return writePromise
    .then((result) => {
      pendingWriteCount = Math.max(0, pendingWriteCount - 1);
      updateStatusAfterWrite();
      return result !== undefined ? result : true;
    })
    .catch((err) => {
      pendingWriteCount = Math.max(0, pendingWriteCount - 1);
      console.warn(`Error escribiendo en Firestore (${context}):`, err);
      if (navigator.onLine === false) {
        setSyncStatus("sin_conexion");
      } else {
        setSyncStatus("error", "No se pudo guardar en la nube.");
      }
      return false;
    });
}

/**
 * Devuelve la marca de tiempo de servidor de Firestore o null si no está disponible.
 * @returns {*} FieldValue.serverTimestamp().
 */
function getServerTimestamp() {
  return firebase.firestore.FieldValue.serverTimestamp();
}

/**
 * Clona superficialmente un diccionario de objetos sencillos (conteos diarios).
 * @param {Object} obj Mapa original.
 * @returns {Object} Copia independiente.
 */
function cloneSimpleObject(obj) {
  const out = {};
  Object.keys(obj || {}).forEach((k) => {
    if (!isSafeSyncMapKey(k)) return;
    const val = obj[k];
    out[k] = val && typeof val === "object" ? { ...val } : val;
  });
  return out;
}

/**
 * Sincroniza el estado de sesión (Inventario o Conway) con Firestore.
 * Realiza sobrescritura completa solo cuando `options.fullOverwrite` es true o se detecta
 * un nuevo archivo/sesión; en cambios de conteo usa escrituras granulares `set(..., { merge: true })`.
 * @param {Object} currentState Estado actual en memoria de storage.js.
 * @param {{fullOverwrite?: boolean, metadataChanged?: boolean, countKey?: string, countValue?: number|null}} [options={}]
 */
function syncSessionStateToFirebase(currentState, options = {}) {
  if (!isFirebaseSyncActive() || isApplyingRemoteUpdate) return;
  if (!currentState || !currentState.mode) return;

  if (currentState.mode === "inventory") {
    if (
      currentState.sessionId &&
      pendingFullUploadSessionId.inventory === currentState.sessionId
    ) {
      return;
    }

    const isNewFile =
      Boolean(options.fullOverwrite) ||
      !syncMeta.inventorySessionId ||
      (currentState.sessionId && syncMeta.inventorySessionId !== currentState.sessionId) ||
      syncMeta.inventoryFileName !== currentState.fileName;

    if (isNewFile) {
      pushFullInventoryState(currentState);
      return;
    }

    // Si solo cambió un conteo concreto (o varios), enviamos únicamente esas claves.
    const nextCountMap = extractInventoryCountMap(currentState.products);
    const countDiff = {};
    if (options.countKey && isSafeSyncMapKey(options.countKey)) {
      countDiff[options.countKey] =
        options.countValue !== undefined ? options.countValue : nextCountMap[options.countKey] ?? null;
    } else {
      Object.keys(nextCountMap).forEach((k) => {
        if (isSafeSyncMapKey(k) && nextCountMap[k] !== syncMeta.inventoryCountMap[k]) {
          countDiff[k] = nextCountMap[k];
        }
      });
      if (options.countsPatch && typeof options.countsPatch === "object") {
        Object.keys(options.countsPatch).forEach((k) => {
          if (isSafeSyncMapKey(k) && options.countsPatch[k] === "__DELETE__") {
            countDiff[k] = "__DELETE__";
          }
        });
      }
    }

    if (Object.keys(countDiff).length > 0) {
      queueInventoryCountsPatch(countDiff);
    }

    const nextSig = buildInventoryProductsSignature(currentState.products);
    if (options.metadataChanged || nextSig !== syncMeta.inventoryProductsSig) {
      queueInventoryMetaPatch(currentState, nextSig);
    }

    if (options.immediate) {
      flushInventoryCountsPatch();
      flushInventoryMetaPatch();
    }
    return;
  }

  if (currentState.mode === "conway") {
    if (
      currentState.sessionId &&
      pendingFullUploadSessionId.conway === currentState.sessionId
    ) {
      return;
    }

    const currentIds = (currentState.conwayItems || [])
      .map((i) => String(i.id || ""))
      .sort()
      .join(",");
    const prevIds = Object.keys(syncMeta.conwayStocksMap || {})
      .sort()
      .join(",");
    const isNewFile =
      Boolean(options.fullOverwrite) ||
      !syncMeta.conwaySessionId ||
      (currentState.sessionId && syncMeta.conwaySessionId !== currentState.sessionId) ||
      syncMeta.conwayFileName !== currentState.fileName ||
      (currentIds !== prevIds &&
        (currentState.conwayItems || []).length > 0 &&
        prevIds.length > 0);

    if (isNewFile) {
      pushFullConwayState(currentState);
      return;
    }

    const nextStocks = extractConwayStocksMap(currentState.conwayItems);
    const stockDiff = {};
    Object.keys(nextStocks).forEach((id) => {
      if (nextStocks[id] !== syncMeta.conwayStocksMap[id]) {
        stockDiff[id] = nextStocks[id];
      }
    });

    if (Object.keys(stockDiff).length > 0) {
      queueConwayStockPatch(stockDiff);
    }

    const nextSig = buildConwayItemsSignature(currentState.conwayItems);
    if (options.metadataChanged || nextSig !== syncMeta.conwayItemsSig) {
      queueConwayMetaPatch(currentState, nextSig);
    }
  }
}

/**
 * Encola un parche granular de conteos de Inventario Mensual con debounce.
 * @param {Object<string, number|null>} diff Claves cambiadas -> nuevo valor o null.
 */
function queueInventoryCountsPatch(diff) {
  Object.keys(diff || {}).forEach((k) => {
    if (isSafeSyncMapKey(k)) {
      pendingInventoryCountPatch[k] = diff[k];
    }
  });
  if (debounceTimers.inventoryCounts) {
    clearTimeout(debounceTimers.inventoryCounts);
  }
  debounceTimers.inventoryCounts = setTimeout(() => {
    flushInventoryCountsPatch();
  }, SYNC_DEBOUNCE_MS);
}

/**
 * Envía a Firestore los cambios granulares acumulados del mapa `counts` de Inventario.
 */
function flushInventoryCountsPatch() {
  if (debounceTimers.inventoryCounts) {
    clearTimeout(debounceTimers.inventoryCounts);
    debounceTimers.inventoryCounts = null;
  }
  const patch = { ...pendingInventoryCountPatch };
  pendingInventoryCountPatch = {};
  if (!Object.keys(patch).length || !isFirebaseSyncActive()) return;

  const firestorePatch = {};
  Object.keys(patch).forEach((k) => {
    if (!isSafeSyncMapKey(k)) return;
    if (patch[k] === "__DELETE__") {
      firestorePatch[k] = firebase.firestore.FieldValue.delete();
      delete syncMeta.inventoryCountMap[k];
    } else {
      firestorePatch[k] = patch[k];
      syncMeta.inventoryCountMap[k] = patch[k];
    }
  });
  if (!Object.keys(firestorePatch).length) return;

  trackFirestoreWrite(
    getSharedDocRef("inventory").set(
      {
        counts: firestorePatch,
        updatedAt: getServerTimestamp(),
        updatedBy: currentFirebaseUser.email || "",
      },
      { merge: true },
    ),
    "inventory counts patch",
  );
}

/**
 * Encola la actualización de metadatos de Inventario (altas/ediciones/ubicaciones)
 * sin tocar el mapa `counts` de otros trabajadores.
 * @param {Object} currentState Estado actual.
 * @param {string} nextSig Firma actualizada.
 */
function queueInventoryMetaPatch(currentState, nextSig) {
  pendingInventoryMetaFull = {
    products: extractInventoryProductMeta(currentState.products),
    locationChanges: Array.isArray(currentState.locationChanges)
      ? currentState.locationChanges
      : [],
    sig: nextSig,
  };
  if (debounceTimers.inventoryMeta) {
    clearTimeout(debounceTimers.inventoryMeta);
  }
  debounceTimers.inventoryMeta = setTimeout(() => {
    flushInventoryMetaPatch();
  }, SYNC_DEBOUNCE_MS);
}

/**
 * Envía los metadatos de Inventario mediante merge para no sobrescribir `counts`.
 */
function flushInventoryMetaPatch() {
  if (debounceTimers.inventoryMeta) {
    clearTimeout(debounceTimers.inventoryMeta);
    debounceTimers.inventoryMeta = null;
  }
  const meta = pendingInventoryMetaFull;
  pendingInventoryMetaFull = null;
  if (!meta || !isFirebaseSyncActive()) return;

  syncMeta.inventoryProductsSig = meta.sig;

  trackFirestoreWrite(
    getSharedDocRef("inventory").set(
      {
        products: meta.products,
        locationChanges: meta.locationChanges,
        updatedAt: getServerTimestamp(),
        updatedBy: currentFirebaseUser.email || "",
      },
      { merge: true },
    ),
    "inventory metadata patch",
  );
}

/**
 * Sobrescribe por completo `gestinv_shared/inventory` (solo carga inicial de Excel o reseteo).
 * @param {Object} currentState Estado de inventario completo.
 */
function pushFullInventoryState(currentState) {
  if (!isFirebaseSyncActive() || isApplyingRemoteUpdate) return Promise.resolve(false);
  if (debounceTimers.inventoryCounts) clearTimeout(debounceTimers.inventoryCounts);
  if (debounceTimers.inventoryMeta) clearTimeout(debounceTimers.inventoryMeta);
  pendingInventoryCountPatch = {};
  pendingInventoryMetaFull = null;

  if (
    remoteSessionsCache.inventory.active === true &&
    remoteSessionsCache.inventory.sessionId &&
    remoteSessionsCache.inventory.sessionId !== (currentState.sessionId || null)
  ) {
    console.warn(
      "Bloqueada sobrescritura de gestinv_shared/inventory: ya existe una sesión activa en la nube.",
    );
    if (typeof showToast === "function") {
      showToast(
        "Ya hay una sesión activa en la nube. Debes finalizarla antes de subir un nuevo Excel.",
        5000,
      );
    }
    return Promise.resolve(false);
  }

  const sessionId = currentState.sessionId || generateSyncSessionId("inv");
  if (!currentState.sessionId || !currentState.active) {
    currentState.sessionId = sessionId;
    currentState.active = true;
    if (typeof writeStateToLocalOnly === "function") writeStateToLocalOnly();
  }
  const countMap = extractInventoryCountMap(currentState.products);
  const prodMeta = extractInventoryProductMeta(currentState.products);
  const base64 = String(currentState.workbookBase64 || "");
  const includeBase64 = base64.length > 0 && base64.length <= MAX_SYNC_BASE64_LENGTH;
  if (base64.length > MAX_SYNC_BASE64_LENGTH) {
    console.warn(
      "El Excel original supera el límite seguro de Firestore; se mantiene solo en localStorage y se sincronizan productos y conteos.",
    );
  }

  const nextProductsSig = buildInventoryProductsSignature(currentState.products);
  const docPayload = {
    active: true,
    sessionId,
    fileName: currentState.fileName || "",
    sheetName: currentState.sheetName || "Sheet1",
    locationColIndex:
      typeof currentState.locationColIndex === "number"
        ? currentState.locationColIndex
        : 4,
    workbookBase64: includeBase64 ? base64 : "",
    products: prodMeta,
    locationChanges: Array.isArray(currentState.locationChanges)
      ? currentState.locationChanges
      : [],
    counts: countMap,
    updatedAt: getServerTimestamp(),
    updatedBy: currentFirebaseUser.email || "",
  };

  const commitLocalMeta = () => {
    syncMeta.inventorySessionId = sessionId;
    syncMeta.inventoryFileName = docPayload.fileName;
    syncMeta.inventoryCountMap = { ...countMap };
    syncMeta.inventoryProductsSig = nextProductsSig;
    updateRemoteSessionCache("inventory", docPayload);
  };

  const docRef = getSharedDocRef("inventory");
  pendingFullUploadSessionId.inventory = sessionId;

  const writePromise =
    navigator.onLine !== false && typeof firestoreDb.runTransaction === "function"
      ? firestoreDb
          .runTransaction(async (tx) => {
            const snap = await tx.get(docRef);
            const existing = snap.exists ? snap.data() || {} : null;
            if (
              existing &&
              existing.active === true &&
              existing.sessionId !== sessionId
            ) {
              return { conflicted: true, existing };
            }
            tx.set(docRef, docPayload);
            return { conflicted: false, existing: null };
          })
          .then((result) => {
            if (result && result.conflicted) {
              const localState = typeof getState === "function" ? getState() : null;
              if (
                localState &&
                localState.mode === "inventory" &&
                localState.sessionId === sessionId &&
                typeof clearStorageSession === "function"
              ) {
                clearStorageSession({ clearRemote: false });
              }
              updateRemoteSessionCache("inventory", result.existing, true);
              if (typeof showHomeScreen === "function") showHomeScreen();
              if (typeof showToast === "function") {
                showToast(
                  "Ya hay una sesión activa en la nube. Debes finalizarla antes de subir un nuevo Excel.",
                  5000,
                );
              }
              return false;
            }
            commitLocalMeta();
            return true;
          })
      : docRef.set(docPayload).then(() => {
          commitLocalMeta();
          return true;
        });

  return trackFirestoreWrite(
    writePromise.finally(() => {
      if (pendingFullUploadSessionId.inventory === sessionId) {
        pendingFullUploadSessionId.inventory = null;
      }
    }),
    "inventory full upload",
  );
}

/**
 * Encola un parche granular de stocks de Pedido Conway con debounce.
 * @param {Object<string, number|null>} diff Mapa itemId -> stockAlmacen.
 */
function queueConwayStockPatch(diff) {
  Object.assign(pendingConwayStockPatch, diff);
  if (debounceTimers.conwayStocks) {
    clearTimeout(debounceTimers.conwayStocks);
  }
  debounceTimers.conwayStocks = setTimeout(() => {
    flushConwayStockPatch();
  }, SYNC_DEBOUNCE_MS);
}

/**
 * Envía el parche granular de stocks de Pedido Conway a Firestore.
 */
function flushConwayStockPatch() {
  if (debounceTimers.conwayStocks) {
    clearTimeout(debounceTimers.conwayStocks);
    debounceTimers.conwayStocks = null;
  }
  const patch = { ...pendingConwayStockPatch };
  pendingConwayStockPatch = {};
  if (!Object.keys(patch).length || !isFirebaseSyncActive()) return;

  Object.assign(syncMeta.conwayStocksMap, patch);

  trackFirestoreWrite(
    getSharedDocRef("conway").set(
      {
        stocks: patch,
        updatedAt: getServerTimestamp(),
        updatedBy: currentFirebaseUser.email || "",
      },
      { merge: true },
    ),
    "conway stocks patch",
  );
}

/**
 * Encola los metadatos de artículos Conway (edición manual de nombre, coeficiente o cantidad).
 * @param {Object} currentState Estado actual.
 * @param {string} nextSig Firma actualizada.
 */
function queueConwayMetaPatch(currentState, nextSig) {
  pendingConwayMetaFull = {
    items: extractConwayItemMeta(currentState.conwayItems),
    sig: nextSig,
  };
  if (debounceTimers.conwayMeta) {
    clearTimeout(debounceTimers.conwayMeta);
  }
  debounceTimers.conwayMeta = setTimeout(() => {
    flushConwayMetaPatch();
  }, SYNC_DEBOUNCE_MS);
}

/**
 * Envía los metadatos de Conway mediante merge para respetar el mapa `stocks`.
 */
function flushConwayMetaPatch() {
  if (debounceTimers.conwayMeta) {
    clearTimeout(debounceTimers.conwayMeta);
    debounceTimers.conwayMeta = null;
  }
  const meta = pendingConwayMetaFull;
  pendingConwayMetaFull = null;
  if (!meta || !isFirebaseSyncActive()) return;

  syncMeta.conwayItemsSig = meta.sig;

  trackFirestoreWrite(
    getSharedDocRef("conway").set(
      {
        items: meta.items,
        updatedAt: getServerTimestamp(),
        updatedBy: currentFirebaseUser.email || "",
      },
      { merge: true },
    ),
    "conway metadata patch",
  );
}

/**
 * Sobrescribe por completo `gestinv_shared/conway` (solo nueva carga Excel o reseteo).
 * @param {Object} currentState Estado de Conway completo.
 */
function pushFullConwayState(currentState) {
  if (!isFirebaseSyncActive() || isApplyingRemoteUpdate) return Promise.resolve(false);
  if (debounceTimers.conwayStocks) clearTimeout(debounceTimers.conwayStocks);
  if (debounceTimers.conwayMeta) clearTimeout(debounceTimers.conwayMeta);
  pendingConwayStockPatch = {};
  pendingConwayMetaFull = null;

  if (
    remoteSessionsCache.conway.active === true &&
    remoteSessionsCache.conway.sessionId &&
    remoteSessionsCache.conway.sessionId !== (currentState.sessionId || null)
  ) {
    console.warn(
      "Bloqueada sobrescritura de gestinv_shared/conway: ya existe una sesión activa en la nube.",
    );
    if (typeof showToast === "function") {
      showToast(
        "Ya hay una sesión activa en la nube. Debes finalizarla antes de subir un nuevo Excel.",
        5000,
      );
    }
    return Promise.resolve(false);
  }

  const sessionId = currentState.sessionId || generateSyncSessionId("conway");
  if (!currentState.sessionId || !currentState.active) {
    currentState.sessionId = sessionId;
    currentState.active = true;
    if (typeof writeStateToLocalOnly === "function") writeStateToLocalOnly();
  }
  const stocksMap = extractConwayStocksMap(currentState.conwayItems);
  const itemsMeta = extractConwayItemMeta(currentState.conwayItems);
  const nextItemsSig = buildConwayItemsSignature(currentState.conwayItems);

  const docPayload = {
    active: true,
    sessionId,
    fileName: currentState.fileName || "",
    sheetName: currentState.sheetName || "Sheet1",
    items: itemsMeta,
    stocks: stocksMap,
    updatedAt: getServerTimestamp(),
    updatedBy: currentFirebaseUser.email || "",
  };

  const commitLocalMeta = () => {
    syncMeta.conwaySessionId = sessionId;
    syncMeta.conwayFileName = docPayload.fileName;
    syncMeta.conwayStocksMap = { ...stocksMap };
    syncMeta.conwayItemsSig = nextItemsSig;
    updateRemoteSessionCache("conway", docPayload);
  };

  const docRef = getSharedDocRef("conway");
  pendingFullUploadSessionId.conway = sessionId;

  const writePromise =
    navigator.onLine !== false && typeof firestoreDb.runTransaction === "function"
      ? firestoreDb
          .runTransaction(async (tx) => {
            const snap = await tx.get(docRef);
            const existing = snap.exists ? snap.data() || {} : null;
            if (
              existing &&
              existing.active === true &&
              existing.sessionId !== sessionId
            ) {
              return { conflicted: true, existing };
            }
            tx.set(docRef, docPayload);
            return { conflicted: false, existing: null };
          })
          .then((result) => {
            if (result && result.conflicted) {
              const localState = typeof getState === "function" ? getState() : null;
              if (
                localState &&
                localState.mode === "conway" &&
                localState.sessionId === sessionId &&
                typeof clearStorageSession === "function"
              ) {
                clearStorageSession({ clearRemote: false });
              }
              updateRemoteSessionCache("conway", result.existing, true);
              if (typeof showHomeScreen === "function") showHomeScreen();
              if (typeof showToast === "function") {
                showToast(
                  "Ya hay una sesión activa en la nube. Debes finalizarla antes de subir un nuevo Excel.",
                  5000,
                );
              }
              return false;
            }
            commitLocalMeta();
            return true;
          })
      : docRef.set(docPayload).then(() => {
          commitLocalMeta();
          return true;
        });

  return trackFirestoreWrite(
    writePromise.finally(() => {
      if (pendingFullUploadSessionId.conway === sessionId) {
        pendingFullUploadSessionId.conway = null;
      }
    }),
    "conway full upload",
  );
}

/**
 * Limpia en Firestore el documento de la sesión borrada explícitamente por el usuario.
 * Cuando hay conexión, verifica en transacción que `existing.sessionId` coincida con la
 * sesión que se intenta cerrar para no cerrar una sesión nueva iniciada por otro dispositivo.
 * @param {"inventory"|"conway"} mode Modo cuya sesión se borra.
 * @param {string|null} [expectedSessionId=null] sessionId que se pretende cerrar.
 * @returns {Promise<boolean>} true si se cerró; false si se omitió por conflicto o error.
 */
function syncClearSessionToFirebase(mode, expectedSessionId = null) {
  if (!isFirebaseSyncActive() || isApplyingRemoteUpdate) return Promise.resolve(false);
  const targetDoc = mode === "conway" ? "conway" : "inventory";
  const sessionId = generateSyncSessionId("clear");
  const prevLocalState = typeof getState === "function" ? getState() : null;
  const targetSessionId =
    expectedSessionId ||
    (prevLocalState && prevLocalState.mode === targetDoc && prevLocalState.sessionId) ||
    syncMeta[targetDoc === "conway" ? "conwaySessionId" : "inventorySessionId"] ||
    remoteSessionsCache[targetDoc]?.sessionId ||
    null;

  let clearPayload;
  let commitClearedMeta;
  if (targetDoc === "conway") {
    if (debounceTimers.conwayStocks) clearTimeout(debounceTimers.conwayStocks);
    if (debounceTimers.conwayMeta) clearTimeout(debounceTimers.conwayMeta);
    pendingConwayStockPatch = {};
    pendingConwayMetaFull = null;
    clearPayload = {
      active: false,
      sessionId,
      fileName: "",
      sheetName: "Sheet1",
      items: [],
      stocks: {},
      updatedAt: getServerTimestamp(),
      updatedBy: currentFirebaseUser.email || "",
    };
    commitClearedMeta = () => {
      syncMeta.conwaySessionId = sessionId;
      syncMeta.conwayFileName = "";
      syncMeta.conwayStocksMap = {};
      syncMeta.conwayItemsSig = "";
      updateRemoteSessionCache("conway", { active: false, sessionId });
    };
  } else {
    if (debounceTimers.inventoryCounts) clearTimeout(debounceTimers.inventoryCounts);
    if (debounceTimers.inventoryMeta) clearTimeout(debounceTimers.inventoryMeta);
    pendingInventoryCountPatch = {};
    pendingInventoryMetaFull = null;
    clearPayload = {
      active: false,
      sessionId,
      fileName: "",
      sheetName: "Sheet1",
      locationColIndex: 4,
      workbookBase64: "",
      products: [],
      locationChanges: [],
      counts: {},
      updatedAt: getServerTimestamp(),
      updatedBy: currentFirebaseUser.email || "",
    };
    commitClearedMeta = () => {
      syncMeta.inventorySessionId = sessionId;
      syncMeta.inventoryFileName = "";
      syncMeta.inventoryCountMap = {};
      syncMeta.inventoryProductsSig = "";
      updateRemoteSessionCache("inventory", { active: false, sessionId });
    };
  }

  const docRef = getSharedDocRef(targetDoc);
  const writePromise =
    navigator.onLine !== false && typeof firestoreDb.runTransaction === "function"
      ? firestoreDb
          .runTransaction(async (tx) => {
            const snap = await tx.get(docRef);
            const existing = snap.exists ? snap.data() || {} : null;
            if (
              existing &&
              existing.active === true &&
              existing.sessionId &&
              existing.sessionId !== targetSessionId
            ) {
              return { skipped: true, existing };
            }
            tx.set(docRef, clearPayload);
            return { skipped: false, existing: null };
          })
          .then((result) => {
            if (result && result.skipped) {
              updateRemoteSessionCache(targetDoc, result.existing, true);
              if (typeof showToast === "function") {
                showToast(
                  "ℹ️ Otro dispositivo ya inició una sesión nueva. No se cerró la sesión compartida actual.",
                  5500,
                );
              }
              return false;
            }
            commitClearedMeta();
            return true;
          })
      : (() => {
          commitClearedMeta();
          return docRef.set(clearPayload).then(() => true);
        })();

  return trackFirestoreWrite(writePromise, `${targetDoc} clear session`);
}

/**
 * Sincroniza los conteos de Pedido Diario de forma granular o completa (al resetear).
 * @param {Object<string, {cajas: number|null, unidades: number|null}>} counts Mapa completo actual.
 * @param {{fullOverwrite?: boolean, changedCode?: string, deletedCode?: string}} [options={}]
 */
function syncDailyCountsToFirebase(counts, options = {}) {
  if (!isFirebaseSyncActive() || isApplyingRemoteUpdate) return;
  const safeCounts = counts || {};

  if (options.fullOverwrite) {
    pushFullDailyCounts(safeCounts);
    return;
  }

  const diff = {};
  if (options.deletedCode) {
    diff[options.deletedCode] = "__DELETE__";
  } else if (options.changedCode) {
    diff[options.changedCode] = safeCounts[options.changedCode] || {
      cajas: null,
      unidades: null,
    };
  } else {
    const allCodes = new Set([
      ...Object.keys(syncMeta.dailyCountsMap || {}),
      ...Object.keys(safeCounts),
    ]);
    allCodes.forEach((code) => {
      const hasNext = Object.prototype.hasOwnProperty.call(safeCounts, code);
      if (!hasNext) {
        diff[code] = "__DELETE__";
      } else if (!areDailyCountEntriesEqual(syncMeta.dailyCountsMap[code], safeCounts[code])) {
        diff[code] = { ...safeCounts[code] };
      }
    });
  }

  if (!Object.keys(diff).length) return;
  Object.assign(pendingDailyCountPatch, diff);

  if (debounceTimers.dailyCounts) {
    clearTimeout(debounceTimers.dailyCounts);
  }
  debounceTimers.dailyCounts = setTimeout(() => {
    flushDailyCountsPatch();
  }, SYNC_DEBOUNCE_MS);
}

/**
 * Envía el parche granular de `gestinv_shared/daily_counts` usando merge.
 */
function flushDailyCountsPatch() {
  if (debounceTimers.dailyCounts) {
    clearTimeout(debounceTimers.dailyCounts);
    debounceTimers.dailyCounts = null;
  }
  const patch = { ...pendingDailyCountPatch };
  pendingDailyCountPatch = {};
  if (!Object.keys(patch).length || !isFirebaseSyncActive()) return;

  const firestorePatch = {};
  Object.keys(patch).forEach((code) => {
    if (!isSafeSyncMapKey(code)) return;
    if (patch[code] === "__DELETE__") {
      firestorePatch[code] = firebase.firestore.FieldValue.delete();
      delete syncMeta.dailyCountsMap[code];
    } else {
      firestorePatch[code] = patch[code];
      syncMeta.dailyCountsMap[code] = { ...patch[code] };
    }
  });
  if (Object.keys(firestorePatch).length === 0) return;

  trackFirestoreWrite(
    getSharedDocRef("dailyCounts").set(
      {
        counts: firestorePatch,
        updatedAt: getServerTimestamp(),
        updatedBy: currentFirebaseUser.email || "",
      },
      { merge: true },
    ),
    "daily counts patch",
  );
}

/**
 * Sobrescribe `gestinv_shared/daily_counts` completo (usado al vaciar todo el conteo diario).
 * @param {Object<string, {cajas: number|null, unidades: number|null}>} counts Mapa a persistir.
 */
function pushFullDailyCounts(counts) {
  if (!isFirebaseSyncActive() || isApplyingRemoteUpdate) return;
  if (debounceTimers.dailyCounts) {
    clearTimeout(debounceTimers.dailyCounts);
    debounceTimers.dailyCounts = null;
  }
  pendingDailyCountPatch = {};
  syncMeta.dailyCountsMap = cloneSimpleObject(counts || {});

  trackFirestoreWrite(
    getSharedDocRef("dailyCounts").set({
      counts: counts || {},
      updatedAt: getServerTimestamp(),
      updatedBy: currentFirebaseUser.email || "",
    }),
    "daily counts full reset",
  );
}

/**
 * Encola la sincronización de personalizaciones de Pedido Diario con debounce.
 * @param {{flags: Object, overrides: Object, customItems: Array}} customizations
 */
function syncDailyCustomizationsToFirebase(customizations) {
  if (!isFirebaseSyncActive() || isApplyingRemoteUpdate) return;
  pendingDailyCustomPayload = {
    flags: { ...(customizations?.flags || {}) },
    overrides: { ...(customizations?.overrides || {}) },
    customItems: Array.isArray(customizations?.customItems)
      ? customizations.customItems
      : [],
  };
  if (debounceTimers.dailyCustom) {
    clearTimeout(debounceTimers.dailyCustom);
  }
  debounceTimers.dailyCustom = setTimeout(() => {
    flushDailyCustomizations();
  }, SYNC_DEBOUNCE_MS);
}

/**
 * Guarda las personalizaciones de Pedido Diario en Firestore fusionando de forma segura
 * `flags`, `overrides` y `customItems` para no sobrescribir cambios simultáneos de otros usuarios.
 * @param {{flags: Object, overrides: Object, customItems: Array}} [explicitPayload=null]
 * @returns {Promise<boolean>}
 */
function pushDailyCustomizations(explicitPayload = null) {
  const payload = explicitPayload || pendingDailyCustomPayload;
  pendingDailyCustomPayload = null;
  if (!payload || !isFirebaseSyncActive() || isApplyingRemoteUpdate) {
    return Promise.resolve(false);
  }

  const docRef = getSharedDocRef("dailyCustom");
  const safeFlags = copySafeSyncMap(payload.flags);
  const safeOverrides = copySafeSyncMap(payload.overrides);
  const safeCustomItems = Array.isArray(payload.customItems)
    ? payload.customItems
    : [];

  const prev = syncMeta.dailyCustom || {
    flags: {},
    overrides: {},
    customItemCodes: [],
  };
  const removedFlagKeys = Object.keys(prev.flags || {}).filter(
    (k) => !Object.prototype.hasOwnProperty.call(safeFlags, k),
  );
  const removedOverrideKeys = Object.keys(prev.overrides || {}).filter(
    (k) => !Object.prototype.hasOwnProperty.call(safeOverrides, k),
  );
  const localCustomCodes = new Set(
    safeCustomItems
      .filter((e) => e && typeof e.code === "string" && isSafeSyncMapKey(e.code))
      .map((e) => e.code),
  );
  const removedCustomCodes = new Set(
    (prev.customItemCodes || []).filter((code) => !localCustomCodes.has(code)),
  );

  const writePromise =
    navigator.onLine !== false && typeof firestoreDb.runTransaction === "function"
      ? firestoreDb.runTransaction(async (tx) => {
          const snap = await tx.get(docRef);
          const existing = snap.exists ? snap.data() || {} : {};
          const mergedFlags = { ...copySafeSyncMap(existing.flags) };
          removedFlagKeys.forEach((k) => delete mergedFlags[k]);
          Object.assign(mergedFlags, safeFlags);

          const mergedOverrides = { ...copySafeSyncMap(existing.overrides) };
          removedOverrideKeys.forEach((k) => delete mergedOverrides[k]);
          Object.assign(mergedOverrides, safeOverrides);

          const mergedCustomItems = mergeDailyCustomItems(
            existing.customItems,
            safeCustomItems,
            removedCustomCodes,
          );

          tx.set(docRef, {
            flags: mergedFlags,
            overrides: mergedOverrides,
            customItems: mergedCustomItems,
            updatedAt: getServerTimestamp(),
            updatedBy: currentFirebaseUser.email || "",
          });

          const nextDailyCustomMeta = {
            flags: { ...mergedFlags },
            overrides: { ...mergedOverrides },
            customItemCodes: mergedCustomItems
              .filter((e) => e && typeof e.code === "string" && isSafeSyncMapKey(e.code))
              .map((e) => e.code),
          };
          return nextDailyCustomMeta;
        })
          .then((nextMeta) => {
            syncMeta.dailyCustom = nextMeta;
            return true;
          })
      : docRef
          .set(
            {
              flags: safeFlags,
              overrides: safeOverrides,
              customItems: safeCustomItems,
              updatedAt: getServerTimestamp(),
              updatedBy: currentFirebaseUser.email || "",
            },
            { merge: true },
          )
          .then(() => {
            syncMeta.dailyCustom = {
              flags: { ...safeFlags },
              overrides: { ...safeOverrides },
              customItemCodes: Array.from(localCustomCodes),
            };
            return true;
          });

  return trackFirestoreWrite(writePromise, "daily customizations");
}

/**
 * Envía inmediatamente las personalizaciones diarias pendientes.
 */
function flushDailyCustomizations() {
  if (debounceTimers.dailyCustom) {
    clearTimeout(debounceTimers.dailyCustom);
    debounceTimers.dailyCustom = null;
  }
  if (pendingDailyCustomPayload) {
    pushDailyCustomizations(pendingDailyCustomPayload);
  }
}

/**
 * Envía de inmediato todas las escrituras debounced pendientes.
 */
function flushPendingFirebaseWrites() {
  if (!isFirebaseSyncActive()) return;
  flushInventoryCountsPatch();
  flushInventoryMetaPatch();
  flushConwayStockPatch();
  flushConwayMetaPatch();
  flushDailyCountsPatch();
  flushDailyCustomizations();
}

/**
 * Fuerza una sincronización completa leyendo los cuatro documentos desde servidor
 * tras vaciar cualquier cola local pendiente.
 * @returns {Promise<void>}
 */
async function forceFirebaseSync() {
  if (!isFirebaseSyncActive()) return;
  flushPendingFirebaseWrites();
  setSyncStatus(navigator.onLine === false ? "sin_conexion" : "sincronizando");

  try {
    const [invSnap, conwaySnap, dailyCountsSnap, dailyCustomSnap] =
      await Promise.all([
        getSharedDocRef("inventory").get({ source: "server" }),
        getSharedDocRef("conway").get({ source: "server" }),
        getSharedDocRef("dailyCounts").get({ source: "server" }),
        getSharedDocRef("dailyCustom").get({ source: "server" }),
      ]);

    if (invSnap.exists) {
      const invData = invSnap.data() || {};
      updateRemoteSessionCache("inventory", invData);
      applyRemoteInventorySnapshot(invData);
    } else {
      updateRemoteSessionCache("inventory", null);
    }
    if (conwaySnap.exists) {
      const conwayData = conwaySnap.data() || {};
      updateRemoteSessionCache("conway", conwayData);
      applyRemoteConwaySnapshot(conwayData);
    } else {
      updateRemoteSessionCache("conway", null);
    }
    if (dailyCountsSnap.exists) {
      applyRemoteDailyCountsSnapshot(dailyCountsSnap.data() || {});
    }
    if (dailyCustomSnap.exists) {
      applyRemoteDailyCustomSnapshot(dailyCustomSnap.data() || {});
    }

    updateStatusAfterWrite();
  } catch (err) {
    console.warn("Error forzando sincronización:", err);
    if (navigator.onLine === false) {
      setSyncStatus("sin_conexion");
    } else {
      setSyncStatus("error", "No se pudo conectar con Firestore.");
    }
    throw err;
  }
}
