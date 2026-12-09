// Keeps the count screens usable with no signal (walk-ins). It stores ONLY:
//   - the count list and count sheets (/sites/<id>/count and /sites/<id>/count/<area>), and
//   - the app's own script and style files.
// Everything else always goes to the server. The stored pages are wiped on the sign-in page.
const CACHE = "counts-v1";
const COUNT_PAGE = /^\/sites\/[0-9a-f-]{36}\/count(\/[0-9a-f-]{36})?$/i;
const ASSET = /\/_next\/static\/[^"'\\\s)<>]+/g;
const keepable = (res) => res.ok && !res.redirected && res.type === "basic";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

async function staticFile(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request.url);
  if (hit) return hit;
  const res = await fetch(request);
  if (keepable(res)) cache.put(request.url, res.clone());
  return res;
}

// The freshest page when there is signal; the stored one when there is not.
async function countPage(request, path, warm) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(request);
    if (keepable(res)) {
      const copy = res.clone();
      await cache.put(path, res.clone());
      if (warm) {
        // Also store the scripts this page needs, so it opens later with no signal.
        const files = [...new Set((await copy.text()).match(ASSET) ?? [])];
        await Promise.all(
          files.map(async (file) => {
            if (await cache.match(new URL(file, self.location.origin).href)) return;
            const asset = await fetch(file).catch(() => null);
            if (asset && keepable(asset)) await cache.put(new URL(file, self.location.origin).href, asset);
          }),
        );
      }
    }
    return res;
  } catch (err) {
    const stored = await cache.match(path);
    if (stored) return stored;
    throw err;
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(staticFile(request));
    return;
  }
  const warm = request.headers.get("x-keep-offline") === "1";
  if (COUNT_PAGE.test(url.pathname) && (request.mode === "navigate" || warm)) {
    event.respondWith(countPage(request, url.pathname, warm));
  }
});
