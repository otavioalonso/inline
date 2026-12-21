// Inline's service worker (filled in by vite.config.ts for the web build):
// the app starts offline and installs as an app. Same-origin files only;
// arXiv, INSPIRE and Firebase go straight to the network.
const VERSION = "__VERSION__";
const PRECACHE = __PRECACHE__;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("inline-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Other sites, and Firebase Hosting's own /__/ files (init.json): network.
  if (url.origin !== self.location.origin || url.pathname.startsWith("/__/")) return;
  if (req.mode === "navigate") {
    // Pages: the latest when online, the cached app when not.
    event.respondWith(
      fetch(req).catch(async () => (await caches.match(req, { ignoreSearch: true })) ?? (await caches.match("./"))),
    );
    return;
  }
  // Files: from the cache, else fetched and kept (build files never change
  // under the same name; a new build has a new cache).
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(
      (hit) =>
        hit ??
        fetch(req).then((res) => {
          if (res.ok && res.type === "basic") {
            const copy = res.clone();
            void caches.open(VERSION).then((cache) => cache.put(req, copy));
          }
          return res;
        }),
    ),
  );
});
