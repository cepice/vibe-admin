// Minimální service worker pro PWA (bez cacheování – admin musí být vždy čerstvý).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
