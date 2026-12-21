/**
 * Service Worker de GestInv 2.0.
 * Permite el funcionamiento completo sin conexión (offline-first) dentro de cámaras
 * o almacenes sin cobertura mediante una estrategia Cache-First sobre los recursos de la app.
 */

// Identificador de versión de caché; debe incrementarse solo cuando cambien los archivos estáticos.
const CACHE_NAME = "gestinv-cache-v26";

// Recursos esenciales del shell de la app y librerías (SheetJS, jsPDF, Firebase compat) necesarios para trabajar offline.
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./catalog.json",
  "./catalog.js",
  "./firebase-sync.js",
  "./storage.js",
  "./inventory.js",
  "./conway.js",
  "./daily.js",
  "./pdf-export.js",
  "./app.js",
  "./manifest.json",
  "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js",
  "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js",
  "https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth-compat.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-compat.js",
];

// Instalación: precachea todos los recursos críticos y fuerza la activación inmediata
// (skipWaiting) para que el usuario no quede anclado a una versión anterior en segundo plano.
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});

// Activación: elimina cachés de versiones obsoletas para liberar espacio y toma el control
// inmediato de las pestañas abiertas (clients.claim).
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// Interceptación de peticiones (Cache-First con respaldo en red y fallback offline):
// 0. Excluye peticiones no GET, version.json (siempre directo a red para el control de
//    versión obligatoria) y tráfico de API de Firebase Auth/Firestore para que su
//    propia persistencia offline gestione la sincronización sin recibir index.html.
// 1. Busca primero en caché ignorando parámetros query (ignoreSearch) para garantizar acierto local.
// 2. Si no está en caché, intenta descargarlo de la red.
// 3. Si no hay conexión y falla la red, devuelve index.html como shell de respaldo.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  try {
    const url = new URL(e.request.url);
    if (/(?:^|\/)version\.json$/i.test(url.pathname)) {
      return;
    }
    if (
      url.hostname.endsWith("googleapis.com") ||
      url.hostname.endsWith("firebaseio.com") ||
      url.hostname.endsWith("firebaseapp.com")
    ) {
      return;
    }
  } catch (err) {
    // Si la URL no es parseable, excluye igualmente version.json y continúa el flujo normal.
    if (String(e.request.url || "").includes("version.json")) return;
  }

  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((res) => {
      return res || fetch(e.request).catch(() => caches.match("./index.html"));
    }),
  );
});
