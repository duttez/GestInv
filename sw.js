/**
 * Service Worker de GestInv 2.0.
 * Permite el funcionamiento completo sin conexión (offline-first) dentro de cámaras
 * o almacenes sin cobertura mediante una estrategia Cache-First sobre los recursos de la app.
 */

// Identificador de versión de caché; debe incrementarse solo cuando cambien los archivos estáticos.
const CACHE_NAME = "gestinv-cache-v31";

// Recursos esenciales del shell de la app, iconos y librerías locales (SheetJS, jsPDF, Firebase compat) necesarios para trabajar offline.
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
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./vendor/xlsx.full.min.js",
  "./vendor/jspdf.umd.min.js",
  "./vendor/jspdf.plugin.autotable.min.js",
  "./vendor/firebase-app-compat.js",
  "./vendor/firebase-auth-compat.js",
  "./vendor/firebase-firestore-compat.js",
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
// 0. Excluye peticiones no GET, esquemas no http/https (ej. extensiones de navegador),
//    version.json (siempre directo a red para el control de versión obligatoria) y tráfico
//    de API de Firebase Auth/Firestore para que su propia persistencia offline gestione
//    la sincronización sin recibir index.html.
// 1. Busca primero en caché ignorando parámetros query (ignoreSearch) para garantizar acierto local.
// 2. Si no está en caché, intenta descargarlo de la red.
// 3. Si no hay conexión y falla la red, devuelve index.html únicamente para peticiones de navegación.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  let url;
  try {
    url = new URL(e.request.url);
  } catch (err) {
    return;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return;
  }
  if (/(?:^|\/)version\.json$/i.test(url.pathname)) {
    return;
  }
  const host = url.hostname;
  if (
    host === "googleapis.com" ||
    host.endsWith(".googleapis.com") ||
    host === "firebaseio.com" ||
    host.endsWith(".firebaseio.com") ||
    host === "firebaseapp.com" ||
    host.endsWith(".firebaseapp.com")
  ) {
    return;
  }

  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((res) => {
      if (res) return res;
      return fetch(e.request).catch(() => {
        if (e.request.mode === "navigate") {
          return caches.match("./index.html");
        }
        return Response.error();
      });
    }),
  );
});
