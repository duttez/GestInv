const CACHE_NAME = "gestinv-cache-v6";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./catalog.js",
  "./conway.js",
  "./app.js",
  "./manifest.json",
  "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});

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

self.addEventListener("fetch", (e) => {
  e.respondWith(
      caches.match(e.request, { ignoreSearch: true }).then((res) => {
        return res || fetch(e.request).catch(() => caches.match("./index.html"));
      })
  );
});