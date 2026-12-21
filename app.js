/**
 * Orquestador principal de GestInv.
 * Coordina el arranque (carga del catálogo, listeners y restauración de sesión),
 * el tema claro/oscuro, la navegación entre la pantalla de inicio y los modos
 * (Inventario Mensual, Pedido Conway y Pedido Diario), la barra rápida compartida,
 * los modales globales, las notificaciones toast y utilidades comunes.
 */

const APP_VERSION = "4.3.5";
const APP_CACHE_VERSION = "gestinv-cache-v31";
let appVersionLabel = APP_VERSION;
window.__GESTINV_OUTDATED__ = false;

const SPANISH_NUM_RE =
  /^[+-]?(?:\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?)$/;
const MAX_DECIMAL_LEN = 32;
const MAX_DECIMAL_ABS = 1e9;

let versionCheckPromise = null;
let pendingUploadMode = "inventory";
let activeView = "home"; // "home" | "inventory" | "conway" | "daily"
let lastFocusedInput = null;
let quickBarEl = null;
let lastQuickTouchTime = 0;
let toastTimer = null;
let notifyBtnResetTimer = null;
let pendingExportCallback = null;
let pendingChangesReviewText = "";

window.addEventListener("DOMContentLoaded", async () => {
  applyAppVersionUI();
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

  window.addEventListener("online", () => {
    checkAppVersion();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkAppVersion();
    }
  });

  await checkAppVersion();
  if (window.__GESTINV_OUTDATED__) return;

  initFirebaseIntegration();

  // El fallo de registro del Service Worker se ignora para no bloquear entornos locales sin HTTPS.
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
});

/**
 * Devuelve el título visible de la aplicación usando la versión cargada.
 * @returns {string} Cadena con formato "GestInv vX.Y.Z" o "GestInv".
 */
function formatAppTitle() {
  return appVersionLabel ? `GestInv v${appVersionLabel}` : "GestInv";
}

/**
 * Actualiza los elementos visibles de la UI con la versión actual de la app.
 */
function applyAppVersionUI() {
  const title = formatAppTitle();
  document.title = title;
  if (activeView === "home") {
    const fileNameEl = document.getElementById("fileNameDisplay");
    if (fileNameEl) fileNameEl.textContent = title;
  }
}

/**
 * Comprueba la versión obligatoria en version.json contra las constantes locales.
 * Si no hay conexión o la petición falla, no bloquea el uso offline normal.
 * Si hay red y difiere la versión o caché, bloquea toda la interfaz e impide
 * cualquier escritura/sincronización hacia Firestore hasta actualizar.
 * @returns {Promise<boolean>} true si el dispositivo está obsoleto y quedó bloqueado.
 */
async function checkAppVersion() {
  if (navigator.onLine === false) return false;
  if (versionCheckPromise) return versionCheckPromise;

  versionCheckPromise = (async () => {
    try {
      const response = await fetch("./version.json?t=" + Date.now(), {
        cache: "no-store",
      });
      if (!response.ok) return window.__GESTINV_OUTDATED__ === true;

      const remote = await response.json();
      if (
        !remote ||
        typeof remote !== "object" ||
        typeof remote.version !== "string" ||
        typeof remote.cache !== "string"
      ) {
        return window.__GESTINV_OUTDATED__ === true;
      }

      if (
        remote.version !== APP_VERSION ||
        remote.cache !== APP_CACHE_VERSION
      ) {
        showMandatoryUpdateOverlay(remote.version);
        return true;
      }

      appVersionLabel = remote.version;
      applyAppVersionUI();
      return false;
    } catch (err) {
      // Sin red o error temporal al consultar version.json: se mantiene el modo offline normal.
      return window.__GESTINV_OUTDATED__ === true;
    } finally {
      versionCheckPromise = null;
    }
  })();

  return versionCheckPromise;
}

/**
 * Activa el bloqueo global de versión obsoleta, detiene la sincronización de Firebase
 * y muestra un overlay a pantalla completa sin botón de cierre.
 * @param {string} remoteVersion Versión obligatoria devuelta por version.json.
 */
function showMandatoryUpdateOverlay(remoteVersion) {
  window.__GESTINV_OUTDATED__ = true;

  if (typeof clearPendingWriteTimers === "function") {
    clearPendingWriteTimers();
  }
  if (typeof stopFirestoreSubscriptions === "function") {
    stopFirestoreSubscriptions();
  }

  const versionText = remoteVersion
    ? `v${String(remoteVersion).replace(/^v/i, "")}`
    : "nueva";
  const message = `Hay una nueva versión obligatoria de GestInv (${versionText}). Tu dispositivo está usando una versión antigua y se ha bloqueado para evitar perder o pisar datos.`;

  let overlay = document.getElementById("versionBlockOverlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "versionBlockOverlay";
    overlay.className = "version-block-overlay";
    overlay.setAttribute("role", "alertdialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "versionBlockTitle");
    overlay.setAttribute("aria-describedby", "versionBlockMessage");
    // Estilos críticos en línea para garantizar el bloqueo total incluso si styles.css estuviera desactualizado.
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(15,23,42,0.96);backdrop-filter:blur(6px);";

    const card = document.createElement("div");
    card.className = "version-block-card";

    const icon = document.createElement("div");
    icon.className = "version-block-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "⚠️";

    const title = document.createElement("h2");
    title.id = "versionBlockTitle";
    title.textContent = "Actualización obligatoria";

    const desc = document.createElement("p");
    desc.id = "versionBlockMessage";
    desc.textContent = message;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "versionBlockUpdateBtn";
    btn.className = "btn btn-primary version-block-btn";
    btn.textContent = "Actualizar ahora";
    btn.addEventListener("click", () => forceMandatoryAppUpdate(btn));

    card.appendChild(icon);
    card.appendChild(title);
    card.appendChild(desc);
    card.appendChild(btn);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  } else {
    const desc = document.getElementById("versionBlockMessage");
    if (desc) desc.textContent = message;
  }

  document.querySelectorAll("header, main, footer").forEach((el) => {
    el.inert = true;
  });
  document.documentElement.style.overflow = "hidden";
  document.body.style.overflow = "hidden";
  if (
    document.activeElement &&
    typeof document.activeElement.blur === "function"
  ) {
    document.activeElement.blur();
  }
  const updateBtn = document.getElementById("versionBlockUpdateBtn");
  if (updateBtn && typeof updateBtn.focus === "function") {
    updateBtn.focus();
  }
}

/**
 * Desregistra todos los Service Workers activos, elimina todas las cachés
 * y recarga la página forzando una descarga limpia desde el servidor.
 * @param {HTMLButtonElement|null} btn Botón de actualización pulsado.
 */
async function forceMandatoryAppUpdate(btn) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Actualizando...";
  }
  try {
    if (
      "serviceWorker" in navigator &&
      typeof navigator.serviceWorker.getRegistrations === "function"
    ) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.allSettled(registrations.map((reg) => reg.unregister()));
    }
  } catch (err) {
    console.warn("No se pudieron desregistrar los Service Workers:", err);
  }
  try {
    if (typeof caches !== "undefined" && typeof caches.keys === "function") {
      const cacheKeys = await caches.keys();
      await Promise.allSettled(cacheKeys.map((key) => caches.delete(key)));
    }
  } catch (err) {
    console.warn("No se pudieron borrar las cachés:", err);
  }
  window.location.replace(window.location.pathname + "?v=" + Date.now());
}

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
    if (
      e.target &&
      e.target.matches("#appContent input[type='number'], #appContent input[inputmode='decimal']")
    ) {
      lastFocusedInput = e.target;
      updateQuickBarVisibility();
    }
  });

  // Delegación de eventos para tarjetas de Inventario Mensual y Pedido Conway (evita handlers inline con IDs).
  const appContentEl = document.getElementById("appContent");
  if (appContentEl) {
    appContentEl.addEventListener("click", (e) => {
      const invTarget = e.target.closest("[data-inv-action][data-prod-id]");
      if (invTarget) {
        const { invAction, prodId, locIdx } = invTarget.dataset;
        if (invAction === "toggle") toggleCard(prodId);
        else if (invAction === "select-loc") selectProductLocation(prodId, Number(locIdx));
        else if (invAction === "edit") openEditProductModal(prodId);
        else if (invAction === "delete") deleteManualProduct(prodId);
        else if (invAction === "clear") clearProduct(prodId);
        else if (invAction === "zero") setAllZero(prodId);
        return;
      }

      const conwayTarget = e.target.closest("[data-conway-action][data-conway-id]");
      if (conwayTarget) {
        const { conwayAction, conwayId } = conwayTarget.dataset;
        if (conwayAction === "status") handleConwayStatusClick(conwayId);
        else if (conwayAction === "clear") clearConwayStock(conwayId);
        else if (conwayAction === "edit") openConwayEditModal(conwayId);
      }
    });

    appContentEl.addEventListener("input", (e) => {
      const el = e.target;
      if (el.matches("[data-inv-field='qty'][data-prod-id]")) {
        updateValue(el.dataset.prodId, Number(el.dataset.formatIdx), el.value, true);
      } else if (el.matches("[data-conway-field='stock'][data-conway-id]")) {
        updateConwayStock(el.dataset.conwayId, el.value, true);
      }
    });

    appContentEl.addEventListener("change", (e) => {
      const el = e.target;
      if (el.matches("[data-inv-field='qty'][data-prod-id]")) {
        updateValue(el.dataset.prodId, Number(el.dataset.formatIdx), el.value);
      } else if (el.matches("[data-conway-field='stock'][data-conway-id]")) {
        updateConwayStock(el.dataset.conwayId, el.value);
      }
    });
  }

  // La barra rápida (-10..-1 / +1..+10) se crea de forma única y se inserta dentro de la tarjeta activa.
  getOrCreateQuickBar();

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
// 1B. SINCRONIZACIÓN FIREBASE Y MODAL DE LOGIN
// ==========================================

const SYNC_STATUS_LABELS = {
  sincronizado: "Sincronizado",
  sincronizando: "Sincronizando...",
  sin_conexion: "Sin conexión",
  sin_sesion: "Iniciar sesión",
  error: "Error sync",
};

/**
 * Conecta firebase-sync.js con los handlers de storage.js y actualiza la vista actual
 * al recibir cambios remotos en tiempo real (evitando perder el foco del input activo).
 */
function initFirebaseIntegration() {
  if (typeof onFirebaseSyncStatusChange === "function") {
    onFirebaseSyncStatusChange(updateSyncIndicatorUI);
  }
  if (typeof initFirebaseSync !== "function") return;

  initFirebaseSync({
    applyRemoteInventory: (remote, options) => {
      const changed = applyRemoteInventoryData(remote, options);
      if (!changed) return;
      refreshAfterRemoteUpdate("inventory");
    },
    applyRemoteConway: (remote, options) => {
      const changed = applyRemoteConwayData(remote, options);
      if (!changed) return;
      refreshAfterRemoteUpdate("conway");
    },
    applyRemoteDailyCounts: (counts) => {
      applyRemoteDailyCountsData(counts);
      if (activeView === "daily") {
        refreshDailyViewPreservingFocus();
      }
    },
    applyRemoteDailyCustom: (custom) => {
      applyRemoteDailyCustomData(custom);
      if (activeView === "daily") {
        refreshDailyViewPreservingFocus();
      }
    },
    onRemoteSessionLockChange: () => {
      updateUploadLockUI();
      if (activeView === "home") {
        showHomeScreen();
      }
    },
  });
}

/**
 * Refresca la interfaz cuando llegan cambios remotos de Inventario o Conway.
 * Si el usuario está escribiendo en un input numérico, evita reconstruir el DOM
 * de esa tarjeta para no cerrar el teclado móvil.
 * @param {"inventory"|"conway"} targetMode Modo del snapshot recibido.
 */
function refreshAfterRemoteUpdate(targetMode) {
  if (activeView === "home") {
    showHomeScreen();
    return;
  }
  if (activeView !== targetMode) return;

  if (!hasActiveSession()) {
    showHomeScreen();
    return;
  }

  const focusedEl = document.activeElement;
  const isTypingNumber =
    focusedEl &&
    focusedEl.matches &&
    focusedEl.matches("#appContent input[type='number'], #appContent input[inputmode='decimal']");

  if (targetMode === "inventory") {
    populateInventoryFilters();
    updateCounters();
    if (!isTypingNumber) {
      renderProducts();
    } else {
      // Actualiza badges y desgloses sin perder el foco del input actual.
      getInventoryProducts().forEach((p) => {
        const card = document.getElementById(`card_${p.id}`);
        if (!card) return;
        const status = getProductStatus(p);
        const isOpen = card.classList.contains("open");
        card.className = `product-card ${status}${isOpen ? " open" : ""}`;
        const badgeEl = card.querySelector(".badge");
        if (badgeEl && typeof getProductProgressCounts === "function") {
          const progress = getProductProgressCounts(p);
          const badge = getBadgeInfo(status, progress.filled, progress.total);
          badgeEl.textContent = badge.text;
          badgeEl.className = badge.cls;
        }
        if (
          typeof isMultiLocationProduct === "function" &&
          isMultiLocationProduct(p)
        ) {
          const breakdownEl = document.getElementById(`breakdown_${p.id}`);
          if (breakdownEl && typeof buildMultiLocationBreakdownHtml === "function") {
            breakdownEl.outerHTML = buildMultiLocationBreakdownHtml(p);
          }
          const locs = getProductLocations(p);
          const activeLoc =
            typeof getActiveProductLocation === "function"
              ? getActiveProductLocation(p, locs)
              : p.activeLocation && locs.includes(p.activeLocation)
                ? p.activeLocation
                : locs[0];
          const chips = card.querySelectorAll(".multi-loc-chip");
          chips.forEach((chip, idx) => {
            const loc = locs[idx];
            if (!loc) return;
            const slotStatus = getLocationSlotStatus(p, loc);
            const dot =
              slotStatus === "completed"
                ? "✓"
                : slotStatus === "partial"
                  ? "•"
                  : "";
            chip.className = `multi-loc-chip status-${slotStatus} ${loc === activeLoc ? "active" : ""}`;
            chip.innerHTML = `${escapeHtml(loc)}${dot ? ` <span class="chip-mark">${dot}</span>` : ""}`;
          });
        }
      });
    }
  } else if (targetMode === "conway") {
    updateConwayCounters();
    if (!isTypingNumber) {
      renderConwayProducts();
    }
  }
}

/**
 * Refresca el listado de Pedido Diario tras un snapshot remoto intentando conservar
 * el campo que el usuario pudiera estar editando.
 */
function refreshDailyViewPreservingFocus() {
  const focusedEl = document.activeElement;
  const focusedId =
    focusedEl &&
    focusedEl.matches &&
    focusedEl.matches("#appContent input[type='number'], #appContent input[inputmode='decimal']")
      ? focusedEl.id
      : null;

  if (typeof updateDailyCounters === "function") updateDailyCounters();
  if (!focusedId && typeof renderDailyProducts === "function") {
    renderDailyProducts();
  }
}

/**
 * Actualiza el texto, color y tooltip del indicador compacto de sincronización en cabecera.
 * @param {{status: string, email: string, error: string, isAuthenticated: boolean}} info
 */
function updateSyncIndicatorUI(info) {
  const btn = document.getElementById("syncStatusBtn");
  const label = document.getElementById("syncStatusLabel");
  if (!btn || !label) return;

  const status = info?.status || "sin_sesion";
  const text = SYNC_STATUS_LABELS[status] || "Iniciar sesión";
  btn.className = `sync-pill status-${status}`;
  label.textContent = text;

  if (info?.isAuthenticated) {
    btn.title = `${text} · ${info.email || "Sesión activa"}`;
  } else if (info?.error) {
    btn.title = info.error;
  } else {
    btn.title = "Pulsa para iniciar sesión y sincronizar en equipo";
  }

  const emailEl = document.getElementById("authConnectedEmail");
  const stateEl = document.getElementById("authSyncStateText");
  if (emailEl && info?.isAuthenticated) {
    emailEl.textContent = info.email || "Usuario autenticado";
  }
  if (stateEl) {
    stateEl.textContent = info?.error ? `${text} (${info.error})` : text;
    stateEl.className = `auth-state-badge status-${status}`;
  }
}

/**
 * Abre el modal de inicio de sesión o de gestión de cuenta según exista sesión activa.
 */
function handleSyncButtonClick() {
  openAuthModal();
}

/**
 * Muestra #authModal en el panel correspondiente (login o sesión conectada).
 */
function openAuthModal() {
  const modal = document.getElementById("authModal");
  const loginPane = document.getElementById("authLoginPane");
  const sessionPane = document.getElementById("authSessionPane");
  const errEl = document.getElementById("authError");
  if (!modal) return;

  if (errEl) {
    errEl.style.display = "none";
    errEl.textContent = "";
  }

  const info =
    typeof getFirebaseSyncInfo === "function"
      ? getFirebaseSyncInfo()
      : { isAuthenticated: false, status: "sin_sesion", email: "" };

  if (info.isAuthenticated) {
    if (loginPane) loginPane.style.display = "none";
    if (sessionPane) sessionPane.style.display = "block";
    updateSyncIndicatorUI(info);
  } else {
    if (loginPane) loginPane.style.display = "block";
    if (sessionPane) sessionPane.style.display = "none";
    const passInput = document.getElementById("authPassword");
    if (passInput) passInput.value = "";
  }

  modal.classList.add("show");
}

/**
 * Cierra #authModal.
 */
function closeAuthModal() {
  const modal = document.getElementById("authModal");
  if (modal) modal.classList.remove("show");
}

/**
 * Permite continuar trabajando en modo 100 % local sin cuenta ni conexión.
 */
function useLocalOnlyMode() {
  closeAuthModal();
  showToast("Modo local activo. Tus datos se guardan en este dispositivo.", 3500);
}

/**
 * Procesa el formulario de inicio de sesión con correo y contraseña en Firebase Auth.
 * @param {SubmitEvent} e Evento submit del formulario `#authLoginForm`.
 */
async function handleAuthLoginSubmit(e) {
  e.preventDefault();
  const emailInput = document.getElementById("authEmail");
  const passInput = document.getElementById("authPassword");
  const errEl = document.getElementById("authError");
  const submitBtn = document.getElementById("authSubmitBtn");

  const email = emailInput ? emailInput.value.trim() : "";
  const password = passInput ? passInput.value : "";

  if (errEl) {
    errEl.style.display = "none";
    errEl.textContent = "";
  }
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Iniciando sesión...";
  }

  try {
    await signInWithFirebase(email, password);
    if (passInput) passInput.value = "";
    closeAuthModal();
    showToast("✅ Sesión iniciada. Sincronización en tiempo real activa.", 4000);
  } catch (err) {
    if (errEl) {
      errEl.textContent =
        err?.message || "No se pudo iniciar sesión. Revisa tus credenciales.";
      errEl.style.display = "block";
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = "Iniciar sesión";
    }
  }
}

/**
 * Ejecuta una sincronización manual forzada desde Firestore.
 */
async function handleForceSync() {
  const btn = document.getElementById("authForceSyncBtn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Sincronizando...";
  }
  try {
    await forceFirebaseSync();
    showToast("✅ Datos sincronizados con la nube.", 3500);
  } catch (err) {
    showToast("⚠️ No se pudo sincronizar ahora mismo. Revisa la conexión.", 4000);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "🔄 Forzar sincronización";
    }
  }
}

/**
 * Cierra la sesión actual de Firebase Auth conservando los datos locales.
 */
async function handleSignOut() {
  try {
    await signOutFromFirebase();
    closeAuthModal();
    showToast("Sesión cerrada. La app sigue funcionando en local.", 3500);
  } catch (err) {
    showToast("⚠️ No se pudo cerrar sesión.", 3500);
  }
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

  document.getElementById("fileNameDisplay").textContent = formatAppTitle();
  document.getElementById("modeBadge").style.display = "none";
  document.getElementById("filterArea").style.display = "none";
  document.getElementById("footerBar").style.display = "none";
  document.getElementById("homeBtn").style.display = "none";
  document.getElementById("addProductBtn").style.display = "none";
  const resetBtn = document.getElementById("resetBtn");
  resetBtn.title = "Borrar sesión actual";
  resetBtn.style.display = hasActiveSession() ? "inline-flex" : "none";

  const isCloudAuth =
    typeof isFirebaseSyncActive === "function" && isFirebaseSyncActive();
  const invLocked =
    typeof isCloudUploadLocked === "function" && isCloudUploadLocked("inventory");
  const conwayLocked =
    typeof isCloudUploadLocked === "function" && isCloudUploadLocked("conway");
  const invInfo =
    typeof getRemoteSessionInfo === "function"
      ? getRemoteSessionInfo("inventory")
      : { active: false, fileName: "" };
  const conwayInfo =
    typeof getRemoteSessionInfo === "function"
      ? getRemoteSessionInfo("conway")
      : { active: false, fileName: "" };

  const isActiveModeLockedInCloud =
    (state.mode === "inventory" && invLocked) ||
    (state.mode === "conway" && conwayLocked);
  const showLocalResumeCard = hasActiveSession() && !isActiveModeLockedInCloud;

  const resumeHtml = showLocalResumeCard
    ? `
    <div class="resume-card">
      <div class="resume-info">
        <strong>${state.mode === "conway" ? "🚚 Pedido Conway en curso" : "📦 Inventario en curso"}</strong>
        <span>${escapeHtml(state.fileName)}</span>
      </div>
      <div class="resume-actions">
        <button class="btn btn-primary btn-sm" onclick="resumeActiveSession()">▶️ Continuar</button>
        ${
          isCloudAuth && navigator.onLine !== false
            ? `<button class="btn btn-outline btn-sm" onclick="openCloseSharedSessionModal('${state.mode === "conway" ? "conway" : "inventory"}')">🔒 Finalizar sesión compartida</button>`
            : ""
        }
      </div>
    </div>
  `
    : "";

  const lockBanners = [];
  if (invLocked) {
    lockBanners.push(`
      <div class="cloud-lock-banner" id="cloudLockInventory">
        <div class="cloud-lock-text">
          <strong>🔒 Inventario Mensual en marcha</strong>
          <span>Archivo abierto: <em>${escapeHtml(invInfo.fileName || "Sin nombre")}</em>. Solo una persona sube el Excel; únete para contar con el equipo. Al terminar el mes, pulsa «Finalizar sesión compartida».</span>
        </div>
        <div class="cloud-lock-actions">
          <button type="button" class="btn btn-primary btn-sm" onclick="handleJoinSharedSession('inventory')">🔗 Unirse a la sesión activa</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="openCloseSharedSessionModal('inventory')">🔒 Finalizar sesión compartida</button>
        </div>
      </div>
    `);
  }
  if (conwayLocked) {
    lockBanners.push(`
      <div class="cloud-lock-banner" id="cloudLockConway">
        <div class="cloud-lock-text">
          <strong>🔒 Pedido Conway en marcha</strong>
          <span>Archivo abierto: <em>${escapeHtml(conwayInfo.fileName || "Sin nombre")}</em>. Solo una persona sube el Excel; únete para trabajar a la vez (también mientras otros hacen Inventario). Al terminar, pulsa «Finalizar sesión compartida».</span>
        </div>
        <div class="cloud-lock-actions">
          <button type="button" class="btn btn-primary btn-sm" onclick="handleJoinSharedSession('conway')">🔗 Unirse a la sesión activa</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="openCloseSharedSessionModal('conway')">🔒 Finalizar sesión compartida</button>
        </div>
      </div>
    `);
  }

  document.getElementById("appContent").innerHTML = `
    <div class="home-screen">
      ${resumeHtml}
      ${lockBanners.join("")}

      <section class="home-hero">
        <span class="home-badge">${isCloudAuth ? "☁️ Trabajo en equipo activo · Funciona sin conexión" : "🔒 Modo local · Funciona sin conexión"}</span>
        <h1>GestInv</h1>
        <p>
          Haz el inventario mensual, calcula el pedido Conway y apunta el conteo diario desde el móvil.
          Todo se guarda al momento y, si inicias sesión, el equipo trabaja a la vez sin pisarse.
        </p>

        <div class="mode-selector">
          <button type="button" id="uploadInventoryBtn" class="mode-btn inventory-btn${invLocked ? " is-locked" : ""}"
            ${invLocked ? 'disabled aria-disabled="true"' : 'aria-disabled="false"'}
            onclick="triggerFileSelect('inventory')">
            <span class="mode-icon">${invLocked ? "🔒" : "📦"}</span>
            <span class="mode-title">${invLocked ? "Inventario en marcha en equipo" : "Cargar Inventario Mensual (.xlsx)"}</span>
            <span class="mode-sub">${invLocked ? `Archivo abierto: ${escapeHtml(invInfo.fileName || "Excel compartido")}. Únete para contar a la vez o finaliza la sesión al cambiar de mes.` : "Excel aportado por un supervisor (formato fijo A–F + pares desde G). Solo una persona lo sube y el resto se une."}</span>
          </button>

          <button type="button" id="uploadConwayBtn" class="mode-btn conway-btn${conwayLocked ? " is-locked" : ""}"
            ${conwayLocked ? 'disabled aria-disabled="true"' : 'aria-disabled="false"'}
            onclick="triggerFileSelect('conway')">
            <span class="mode-icon">${conwayLocked ? "🔒" : "🚚"}</span>
            <span class="mode-title">${conwayLocked ? "Pedido Conway en marcha en equipo" : "Cargar Pedido Conway (.xlsx)"}</span>
            <span class="mode-sub">${conwayLocked ? `Archivo abierto: ${escapeHtml(conwayInfo.fileName || "Excel compartido")}. Únete para calcular a la vez o finaliza la sesión al terminar.` : "Obtenido en StoresAce (Informes / Ventas / Artículos / Consumo Teórico). Compatible en paralelo con Inventario."}</span>
          </button>

          <button type="button" class="mode-btn daily-btn" onclick="openDailyMode()">
            <span class="mode-icon">📋</span>
            <span class="mode-title">Conteo Diario</span>
            <span class="mode-sub">Apunta cajas y unidades de los productos de cada día y expórtalo en Excel o PDF.</span>
          </button>
        </div>
      </section>

      <section class="home-steps">
        <h3>Cómo empezar en un minuto</h3>
        <ol>
          <li><strong>Inicia sesión en equipo:</strong> pulsa el botón de arriba a la derecha para compartir datos en tiempo real. Si no tienes conexión, puedes seguir usando la app solo en tu móvil.</li>
          <li><strong>Excel de Inventario Mensual (formato obligatorio):</strong> es aportado por uno de los supervisores de la empresa. Fila 1: encabezados; columnas A a F: <em>Cód. Artículo</em>, <em>Nombre artículo</em>, <em>Familia</em>, <em>SubFamilia</em>, <em>Cód. Barras</em> y <em>Localización</em>; desde la columna G: pares de <em>Cantidad</em> y <em>Unidad</em>. <strong>Cualquier otro formato distinto no será leído ni entendido por la app.</strong></li>
          <li><strong>Cómo obtener el Excel de Pedido Conway:</strong> entra en <strong>https://burgerking.storesace.com/</strong> con el usuario y la contraseña de la empresa → menú izquierdo <strong>Informes / Ventas / Artículos / Consumo Teórico</strong> → filtra el <strong>rango de fechas</strong> → pulsa <strong>Exportar / Excel</strong>.</li>
          <li><strong>Una sola carga por módulo:</strong> una persona sube el Excel y el resto pulsa <strong>Unirse a la sesión activa</strong>. Inventario Mensual y Pedido Conway pueden usarse a la vez por distintos compañeros.</li>
          <li><strong>Exporta y cierra el mes:</strong> abajo tienes los botones para sacar el archivo en <strong>Excel</strong> o <strong>PDF</strong>. Al terminar el mes, pulsa <strong>Finalizar sesión compartida</strong> para poder subir el siguiente Excel.</li>
          <li><strong>Más ayuda:</strong> pulsa <strong>❓</strong> para ver la guía completa (incluido cómo instalarla como app en el móvil) o <strong>✉️</strong> para avisar de un fallo, un producto nuevo o una mejora.</li>
        </ol>
      </section>
    </div>
  `;

  updateUploadLockUI();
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

let pendingCloseSharedMode = null;

const CLOUD_LOCK_TOAST_MSG =
  "Ya hay un archivo abierto en equipo. Únete a la sesión activa o pulsa «Finalizar sesión compartida» antes de subir otro Excel.";

/**
 * Sincroniza el estado visual y funcional (`disabled`, `aria-disabled`, clase `.is-locked`)
 * de los botones de carga y del `<input type="file">` según el bloqueo activo en la nube.
 */
function updateUploadLockUI() {
  const isCloudAuth =
    typeof isFirebaseSyncActive === "function" && isFirebaseSyncActive();
  const invLocked =
    isCloudAuth &&
    typeof isCloudUploadLocked === "function" &&
    isCloudUploadLocked("inventory");
  const conwayLocked =
    isCloudAuth &&
    typeof isCloudUploadLocked === "function" &&
    isCloudUploadLocked("conway");

  const invBtn = document.getElementById("uploadInventoryBtn");
  if (invBtn) {
    invBtn.disabled = invLocked;
    invBtn.setAttribute("aria-disabled", invLocked ? "true" : "false");
    invBtn.classList.toggle("is-locked", invLocked);
  }

  const conwayBtn = document.getElementById("uploadConwayBtn");
  if (conwayBtn) {
    conwayBtn.disabled = conwayLocked;
    conwayBtn.setAttribute("aria-disabled", conwayLocked ? "true" : "false");
    conwayBtn.classList.toggle("is-locked", conwayLocked);
  }

  const fileInput = document.getElementById("fileInput");
  if (fileInput) {
    const bothLocked = invLocked && conwayLocked;
    const activeTargetLocked =
      (pendingUploadMode === "conway" && conwayLocked) ||
      (pendingUploadMode === "inventory" && invLocked);
    const shouldDisableInput = Boolean(bothLocked || (activeView === "home" && activeTargetLocked));
    fileInput.disabled = shouldDisableInput;
    fileInput.setAttribute("aria-disabled", shouldDisableInput ? "true" : "false");
    if (shouldDisableInput) fileInput.value = "";
  }
}

/**
 * Comprueba localmente (antes incluso de consultar red) si existe una sesión sincronizada activa.
 * @param {"inventory"|"conway"} mode Modo a comprobar.
 * @returns {boolean} true si la subida debe bloquearse.
 */
function isUploadBlockedLocally(mode) {
  if (typeof isFirebaseSyncActive !== "function" || !isFirebaseSyncActive()) {
    return false;
  }
  if (typeof isCloudUploadLocked === "function" && isCloudUploadLocked(mode)) {
    return true;
  }
  const localState = typeof getState === "function" ? getState() : state;
  return Boolean(localState && localState.mode === mode && localState.active === true);
}

/**
 * Comprueba localmente y en Firestore antes de abrir el selector si ya existe un Excel activo.
 * Si está bloqueado, detiene la carga, limpia `#fileInput` y muestra el aviso de bloqueo.
 * @param {"inventory"|"conway"} mode Modo de trabajo que procesará el archivo.
 */
async function triggerFileSelect(mode) {
  pendingUploadMode = mode;
  const fileInput = document.getElementById("fileInput");

  if (isUploadBlockedLocally(mode)) {
    if (fileInput) fileInput.value = "";
    updateUploadLockUI();
    if (activeView === "home") showHomeScreen();
    showToast(CLOUD_LOCK_TOAST_MSG, 5000);
    return;
  }

  if (
    typeof isFirebaseSyncActive === "function" &&
    isFirebaseSyncActive() &&
    typeof checkCloudSessionLockFromServer === "function"
  ) {
    try {
      const check = await checkCloudSessionLockFromServer(mode);
      if (check.locked) {
        if (fileInput) fileInput.value = "";
        updateUploadLockUI();
        if (activeView === "home") showHomeScreen();
        showToast(CLOUD_LOCK_TOAST_MSG, 5000);
        return;
      }
    } catch (err) {
      console.warn("No se pudo comprobar bloqueo de sesión en servidor:", err);
      if (isUploadBlockedLocally(mode)) {
        if (fileInput) fileInput.value = "";
        updateUploadLockUI();
        showToast(CLOUD_LOCK_TOAST_MSG, 5000);
        return;
      }
    }
  }

  if (fileInput) {
    fileInput.disabled = false;
    fileInput.setAttribute("aria-disabled", "false");
    fileInput.click();
  }
}

/**
 * Une el dispositivo actual a la sesión compartida activa en Firestore para el modo elegido.
 * @param {"inventory"|"conway"} mode Modo al que unirse.
 */
async function handleJoinSharedSession(mode) {
  if (typeof joinSharedCloudSession !== "function") return;
  try {
    showToast("Conectando con la sesión activa...", 2500);
    const joined = await joinSharedCloudSession(mode);
    if (!joined) {
      showToast("ℹ️ La sesión compartida ya no está activa.", 3500);
      showHomeScreen();
      return;
    }
    activeView = mode;
    initUI();
    showToast("✅ Te has unido a la sesión compartida.", 3500);
  } catch (err) {
    showToast("⚠️ No se pudo cargar la sesión compartida. Revisa tu conexión.", 4000);
  }
}

/**
 * Abre el modal de confirmación para finalizar explícitamente una sesión compartida
 * para todos los dispositivos.
 * @param {"inventory"|"conway"} mode Modo cuya sesión se va a cerrar.
 */
function openCloseSharedSessionModal(mode) {
  pendingCloseSharedMode = mode === "conway" ? "conway" : "inventory";
  const modal = document.getElementById("closeSharedSessionModal");
  const desc = document.getElementById("closeSharedSessionDesc");
  const info =
    typeof getRemoteSessionInfo === "function"
      ? getRemoteSessionInfo(pendingCloseSharedMode)
      : { fileName: "" };
  const fileLabel = info.fileName || state.fileName || "el archivo actual";
  const modeLabel =
    pendingCloseSharedMode === "conway" ? "Pedido Conway" : "Inventario Mensual";

  if (desc) {
    desc.innerHTML = `¿Seguro que quieres finalizar la sesión compartida de <strong>${escapeHtml(modeLabel)}</strong> (<em>${escapeHtml(fileLabel)}</em>)? Se cerrará para <strong>todos los dispositivos</strong> y volverá a habilitarse la carga de un nuevo archivo Excel.`;
  }
  if (modal) modal.classList.add("show");
}

/**
 * Cierra el modal de confirmación de finalización de sesión compartida.
 */
function closeSharedSessionModal() {
  pendingCloseSharedMode = null;
  const modal = document.getElementById("closeSharedSessionModal");
  if (modal) modal.classList.remove("show");
}

/**
 * Confirma y ejecuta el cierre explícito (`active: false`) en Firestore para todos los dispositivos.
 */
async function confirmCloseSharedSession() {
  const mode = pendingCloseSharedMode || (state.mode === "conway" ? "conway" : "inventory");
  const btn = document.getElementById("confirmCloseSharedBtn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Finalizando...";
  }
  try {
    if (typeof closeSharedCloudSession === "function") {
      await closeSharedCloudSession(mode);
    } else {
      clearStorageSession();
    }
    closeSharedSessionModal();
    showHomeScreen();
    showToast("✅ Sesión compartida finalizada. Ya puedes cargar un nuevo Excel.", 4000);
  } catch (err) {
    showToast("⚠️ No se pudo finalizar la sesión en la nube. Revisa tu conexión.", 4000);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "🔒 Sí, finalizar para todos";
    }
  }
}

/**
 * Lee el archivo .xlsx seleccionado en memoria y lo delega al parser del modo activo.
 * Incluye una verificación rápida `get()` en Firestore para impedir cargas simultáneas.
 * @param {Event} e Evento change del input file.
 */
async function handleFileUpload(e) {
  const fileInput = e.target;
  const file = fileInput.files && fileInput.files[0];
  if (!file) return;

  const MAX_EXCEL_BYTES = 8 * 1024 * 1024; // 8 MB
  if (!/\.(xlsx|xls)$/i.test(String(file.name || ""))) {
    fileInput.value = "";
    alert("Formato no válido. Selecciona un archivo Excel (.xlsx o .xls).");
    return;
  }
  if (file.size === 0 || file.size > MAX_EXCEL_BYTES) {
    fileInput.value = "";
    alert("El archivo está vacío o supera el tamaño máximo permitido (8 MB).");
    return;
  }

  const targetMode = pendingUploadMode;

  if (isUploadBlockedLocally(targetMode)) {
    fileInput.value = "";
    updateUploadLockUI();
    if (activeView === "home") showHomeScreen();
    showToast(CLOUD_LOCK_TOAST_MSG, 5000);
    return;
  }

  if (
    typeof isFirebaseSyncActive === "function" &&
    isFirebaseSyncActive() &&
    typeof checkCloudSessionLockFromServer === "function"
  ) {
    try {
      const check = await checkCloudSessionLockFromServer(targetMode);
      if (check.locked) {
        fileInput.value = "";
        updateUploadLockUI();
        if (activeView === "home") showHomeScreen();
        showToast(CLOUD_LOCK_TOAST_MSG, 5000);
        return;
      }
    } catch (err) {
      console.warn("Error verificando bloqueo de sesión antes de parsear Excel:", err);
      if (isUploadBlockedLocally(targetMode)) {
        fileInput.value = "";
        updateUploadLockUI();
        showToast(CLOUD_LOCK_TOAST_MSG, 5000);
        return;
      }
    }
  }

  const reader = new FileReader();
  reader.onerror = function () {
    fileInput.value = "";
    alert("No se pudo leer el archivo seleccionado. Inténtalo de nuevo.");
  };
  reader.onload = async function (evt) {
    const arrayBuffer = evt.target.result;

    // Última comprobación justo antes de parsear y escribir en estado/Firestore.
    if (
      typeof isFirebaseSyncActive === "function" &&
      isFirebaseSyncActive() &&
      typeof checkCloudSessionLockFromServer === "function"
    ) {
      try {
        const check = await checkCloudSessionLockFromServer(targetMode);
        if (check.locked) {
          fileInput.value = "";
          updateUploadLockUI();
          if (activeView === "home") showHomeScreen();
          showToast(CLOUD_LOCK_TOAST_MSG, 5000);
          return;
        }
      } catch (err) {
        console.warn("Error en segunda comprobación de bloqueo antes de parsear Excel:", err);
      }
    }

    if (isUploadBlockedLocally(targetMode)) {
      fileInput.value = "";
      updateUploadLockUI();
      if (activeView === "home") showHomeScreen();
      showToast(CLOUD_LOCK_TOAST_MSG, 5000);
      return;
    }

    if (targetMode === "conway") {
      parseConwayWorkbook(arrayBuffer, file.name);
    } else {
      parseInventoryWorkbook(arrayBuffer, file.name);
    }
  };
  reader.readAsArrayBuffer(file);
  // Se limpia el valor para permitir recargar exactamente el mismo archivo si el usuario lo desea.
  fileInput.value = "";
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
    document.getElementById("fileNameDisplay").textContent = "Conteo Diario";
    document.getElementById("filterArea").style.display = "block";
    document.getElementById("footerBar").style.display = "flex";
    document.getElementById("homeBtn").style.display = "inline-flex";
    resetBtn.style.display = "inline-flex";
    resetBtn.title = "Limpiar conteo diario (dejar vacío)";
    addBtn.style.display = "inline-flex";
    addBtn.title = "Añadir artículo al Conteo Diario";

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
  if (
    typeof isFirebaseSyncActive === "function" &&
    isFirebaseSyncActive() &&
    navigator.onLine !== false &&
    (state.mode === "inventory" || state.mode === "conway")
  ) {
    openCloseSharedSessionModal(state.mode);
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
// 3. BARRA RÁPIDA EN TARJETA (-10..-1 / +1..+10)
// ==========================================

/**
 * Crea una única instancia reutilizable de la barra rápida y registra sus eventos con preventDefault()
 * para mantener el foco en el campo activo y evitar que se cierre el teclado virtual en móvil.
 * @returns {HTMLDivElement} Nodo DOM de la barra rápida.
 */
function getOrCreateQuickBar() {
  if (quickBarEl) return quickBarEl;

  const bar = document.createElement("div");
  bar.className = "quick-bar";
  bar.id = "quickBar";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Ajuste rápido de cantidad");
  bar.innerHTML = `
    <button type="button" class="quick-btn neg" data-delta="-10">-10</button>
    <button type="button" class="quick-btn neg" data-delta="-5">-5</button>
    <button type="button" class="quick-btn neg" data-delta="-1">-1</button>
    <button type="button" class="quick-btn pos" data-delta="1">+1</button>
    <button type="button" class="quick-btn pos" data-delta="5">+5</button>
    <button type="button" class="quick-btn pos" data-delta="10">+10</button>
  `;

  bar.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const btn = e.target.closest(".quick-btn");
    if (!btn) return;
    applyQuickDelta(Number(btn.dataset.delta));
  });

  bar.addEventListener(
    "touchstart",
    (e) => {
      e.preventDefault();
      if (window.PointerEvent) return;
      const btn = e.target.closest(".quick-btn");
      if (!btn) return;
      lastQuickTouchTime = Date.now();
      applyQuickDelta(Number(btn.dataset.delta));
    },
    { passive: false },
  );

  bar.addEventListener("mousedown", (e) => {
    e.preventDefault();
    if (window.PointerEvent || Date.now() - lastQuickTouchTime < 500 || e.button !== 0) return;
    const btn = e.target.closest(".quick-btn");
    if (!btn) return;
    applyQuickDelta(Number(btn.dataset.delta));
  });

  bar.addEventListener("click", (e) => {
    // Fallback solo para activación por teclado (Enter/Space)
    if (e.detail !== 0) return;
    const btn = e.target.closest(".quick-btn");
    if (!btn) return;
    applyQuickDelta(Number(btn.dataset.delta));
  });

  quickBarEl = bar;
  return quickBarEl;
}

/**
 * Monta la barra rápida única dentro de la tarjeta del input numérico activo (justo encima
 * de los botones de acción) o la oculta y retira del DOM cuando no hay edición activa.
 */
function updateQuickBarVisibility() {
  const workingView = activeView === "daily" || (activeView !== "home" && hasActiveSession());
  const hasValidInput =
    workingView &&
    lastFocusedInput &&
    document.body.contains(lastFocusedInput);

  if (!hasValidInput) {
    if (quickBarEl) {
      quickBarEl.classList.remove("show");
      if (quickBarEl.parentNode) {
        quickBarEl.parentNode.removeChild(quickBarEl);
      }
    }
    return;
  }

  const card = lastFocusedInput.closest(".product-card");
  const actions = card ? card.querySelector(".card-actions") : null;
  if (!card || !actions || !actions.parentNode) {
    if (quickBarEl) {
      quickBarEl.classList.remove("show");
      if (quickBarEl.parentNode) {
        quickBarEl.parentNode.removeChild(quickBarEl);
      }
    }
    return;
  }

  const bar = getOrCreateQuickBar();
  if (bar.parentNode !== actions.parentNode || bar.nextElementSibling !== actions) {
    actions.parentNode.insertBefore(bar, actions);
  }
  bar.classList.add("show");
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
  const parsedCurrent = parseSpanishDecimal(raw);
  const safeCurrent = parsedCurrent === null ? 0 : parsedCurrent;

  let next = Math.round((safeCurrent + delta) * 10000) / 10000;
  if (next < 0) next = 0; // Mínimo 0 tanto en Inventario como en Stock Conway

  lastFocusedInput.value =
    lastFocusedInput.getAttribute("inputmode") === "decimal"
      ? formatSpanishDecimal(next)
      : String(next);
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
        "📋 Cambios y altas manuales en Conteo Diario";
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
          label: "No está en el catálogo",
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
          label: "No está en el catálogo",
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
          detail: `${code} · ${ing}: sin coef. → ${formatSpanishDecimal(itemCoef)}`,
        });
      } else if (itemCoef !== catCoef) {
        items.push({
          category: "modified",
          label: "Coeficiente modificado",
          detail: `${code} · ${ing}: ${formatSpanishDecimal(catCoef)} → ${formatSpanishDecimal(itemCoef)}`,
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
        label: "Alta manual en Conteo Diario",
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
    daily: "Conteo Diario",
  };
  const baseSummary = buildNovedadesSummary();
  const extraLines = detectedItems
    .filter((entry) => {
      if (!baseSummary) return true;
      const codeKey = entry.detail.split(/[·:]/)[0].trim();
      if (
        entry.label === "Coeficiente modificado" ||
        entry.label === "Coeficiente asignado" ||
        entry.label === "No está en el catálogo" ||
        entry.label === "Sin código en catálogo"
      ) {
        return true;
      }
      if (entry.label === "Nombre modificado") {
        return (
          mode !== "daily" ||
          !baseSummary.includes("Nombres editados en Conteo Diario:")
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

  const notifyBtn = document.getElementById("changesReviewNotifyBtn");
  if (notifyBtnResetTimer) {
    clearTimeout(notifyBtnResetTimer);
    notifyBtnResetTimer = null;
  }
  if (notifyBtn) notifyBtn.textContent = "📋 Copiar novedades y avisar";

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
  const notifyBtn = document.getElementById("changesReviewNotifyBtn");
  const text = pendingChangesReviewText || buildNovedadesSummary();
  if (!text) return;

  let copied = false;
  if (textarea) {
    textarea.value = text;
    copied = await copyNovedades();
  }

  const msg = copied
    ? "Lista copiada al portapapeles. Ya puedes pegarla en el formulario o mensaje de aviso."
    : "No se pudo copiar automáticamente. Usa el icono ✉️ de arriba para copiar la lista manualmente.";
  if (reviewFeedback) reviewFeedback.textContent = copied ? `✅ ${msg}` : `⚠️ ${msg}`;
  if (notifyBtn && copied) {
    notifyBtn.textContent = "✅ ¡Copiado al portapapeles!";
    if (notifyBtnResetTimer) clearTimeout(notifyBtnResetTimer);
    notifyBtnResetTimer = setTimeout(() => {
      notifyBtn.textContent = "📋 Copiar novedades y avisar";
      notifyBtnResetTimer = null;
    }, 3500);
  }
  showToast(copied ? `✅ ${msg}` : `⚠️ ${msg}`, 4500);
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
 * @returns {Promise<boolean>} true si el texto se copió al portapapeles.
 */
async function copyNovedades() {
  const textarea = document.getElementById("novedadesText");
  const feedback = document.getElementById("copyFeedback");
  if (!textarea) return false;
  const text = textarea.value;
  if (!text) return false;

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
      if (feedback) feedback.textContent = successMsg;
      return true;
    } else {
      const copied = fallbackCopy();
      if (feedback) {
        feedback.textContent = copied
          ? successMsg
          : "⚠️ Selecciona y copia el texto manualmente.";
      }
      return copied;
    }
  } catch (err) {
    const copied = fallbackCopy();
    if (feedback) {
      feedback.textContent = isConwayMode
        ? successMsg
        : copied
          ? "✅ Novedades copiadas al portapapeles."
          : "⚠️ Selecciona y copia el texto manualmente.";
    }
    return copied;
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
  const safeFileName = sanitizeFileName(outFileName, "exportacion.xlsx");
  const wbout = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  const blob = new Blob([wbout], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const file = new File([blob], safeFileName, { type: blob.type });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title: safeFileName,
      });
      return;
    } catch (err) {
      // Si el usuario cancela el diálogo nativo de compartir, no se fuerza descarga duplicada.
      if (err.name === "AbortError") return;
    }
  }

  XLSX.writeFile(workbook, safeFileName);
}

/**
 * Sanitiza un nombre de archivo reemplazando caracteres prohibidos o problemáticos
 * (`/`, `\`, `:`, `*`, `?`, `"`, `<`, `>`, `|` y caracteres de control) por `_`,
 * limitando la longitud máxima y evitando nombres vacíos. Preserva la extensión final
 * cuando es necesario truncar por longitud.
 * @param {string} name Nombre de archivo o cadena base sin sanitizar.
 * @param {string} [fallback="archivo"] Nombre alternativo si el resultado queda vacío.
 * @returns {string} Nombre de archivo seguro (máximo 100 caracteres).
 */
function sanitizeFileName(name, fallback = "archivo") {
  const MAX_LEN = 100;
  let cleaned = String(name ?? "")
    .replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");

  if (!cleaned || /^_+$/.test(cleaned)) {
    cleaned = fallback;
  }

  if (cleaned.length > MAX_LEN) {
    const extMatch = cleaned.match(/(\.[a-zA-Z0-9]{1,10})$/);
    if (extMatch && extMatch[1].length < MAX_LEN) {
      const ext = extMatch[1];
      const stem = cleaned
        .slice(0, MAX_LEN - ext.length)
        .replace(/[.\s]+$/, "");
      cleaned = (stem || fallback) + ext;
    } else {
      cleaned = cleaned.slice(0, MAX_LEN).replace(/[.\s]+$/, "") || fallback;
    }
  }

  return cleaned || fallback;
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

/**
 * Neutraliza fórmulas en celdas de texto exportadas a Excel anteponiendo un apóstrofo
 * cuando la cadena comienza por '=', '+', '-', '@', '\t' o '\r'.
 * Mantiene intactos los valores numéricos reales (t: "n") y null/undefined.
 * @param {*} val Valor de la celda a sanitizar.
 * @returns {*} Número original o cadena segura para Excel.
 */
function sanitizeExcelText(val) {
  if (val === null || val === undefined || typeof val === "number") return val;
  const str = String(val);
  return /^[=+\-@\t\r]/.test(str) ? "'" + str : str;
}

/**
 * Convierte una entrada de texto o número (con coma o punto decimal) en número JavaScript válido.
 * Soporta también cadenas en formato español o anglosajón con separador de miles (ej. "1.234,56"),
 * aplicando validación estricta (SPANISH_NUM_RE), longitud máxima de 32 caracteres y |num| <= 1e9.
 * @param {string|number|null|undefined} raw Valor de entrada.
 * @returns {number|null} Número válido o null si está vacío o no es parseable.
 */
function parseSpanishDecimal(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) && Math.abs(raw) <= MAX_DECIMAL_ABS
      ? raw
      : null;
  }
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed.length > MAX_DECIMAL_LEN) return null;
  if (!SPANISH_NUM_RE.test(trimmed)) return null;

  let normalized = trimmed;
  const lastComma = normalized.lastIndexOf(",");
  const lastDot = normalized.lastIndexOf(".");
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      normalized = normalized.replace(/\./g, "").replace(",", ".");
    } else {
      normalized = normalized.replace(/,/g, "");
    }
  } else if (lastComma !== -1) {
    const commaCount = (normalized.match(/,/g) || []).length;
    normalized =
      commaCount > 1
        ? normalized.replace(/,/g, "")
        : normalized.replace(",", ".");
  } else if (lastDot !== -1) {
    const dotCount = (normalized.match(/\./g) || []).length;
    if (dotCount > 1) {
      normalized = normalized.replace(/\./g, "");
    }
  }

  const num = Number(normalized);
  if (!Number.isFinite(num) || Math.abs(num) > MAX_DECIMAL_ABS) return null;
  return num;
}

/**
 * Formatea un número para mostrarlo al usuario usando coma decimal española (ej. 1.5 -> "1,5").
 * @param {string|number|null|undefined} num Valor numérico a formatear.
 * @returns {string} Representación con coma decimal o cadena vacía si no hay valor válido.
 */
function formatSpanishDecimal(num) {
  if (num === null || num === undefined || num === "") return "";
  const parsed = typeof num === "number" ? num : parseSpanishDecimal(num);
  if (parsed === null || isNaN(parsed) || !isFinite(parsed)) return "";
  const clean = parseFloat(parsed.toPrecision(12));
  return String(clean).replace(".", ",");
}
