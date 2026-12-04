// Accounts Manager service worker. It exists so the browser offers "Install app".
// It deliberately caches NOTHING: the books must always come live from the server, never from a stored copy.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {
  // no respondWith: every request goes to the network exactly as without a service worker
});
