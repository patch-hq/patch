// Keeps the editor of every Pad the device has opened, and the Pad's state, readable offline.
// One worker for all Pads (scope /api/padx/), one cache per Pad. Reads go to the network first
// and the last good copy answers only when the network does not; any answer the server gives,
// an error included, is passed on untouched. A design's own files (f/) are never kept: the
// design runs in a sandboxed frame, which no worker serves.
'use strict';

const PAD = /^\/api\/padx\/([^/]+)\/[^/]+\/(?!f\/)(.*)$/;
const MAX_PADS = 30;
const OPENED = '/__opened';
const OFFLINE_PAGE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pad</title><body style="font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0;color:#666">
<p>Opens when you're back online</p>`;

const cacheName = (id) => `pad:${id}`;
// The link is not part of the key, so a Pad's copy survives a new one.
const keyOf = (id, rest) => `${self.location.origin}/api/padx/${id}/${rest}`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method === 'GET' && PAD.test(new URL(e.request.url).pathname)) {
    e.respondWith(answer(e));
  }
});
async function answer(e) {
  const url = new URL(e.request.url);
  const [, id, rest] = url.pathname.match(PAD);
  let res;
  try {
    res = await fetch(e.request);
  } catch {
    const copy = await (await caches.open(cacheName(id))).match(keyOf(id, rest));
    if (copy) return copy;
    return e.request.mode === 'navigate'
      ? new Response(OFFLINE_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      : Response.error();
  }
  if (res.status === 200 && !res.headers.has('pad-view')) {
    const copy = res.clone();
    e.waitUntil(
      (rest === '' ? stampOpened(id) : Promise.resolve())
        .then(() => keep(id, rest, copy))
        .catch(console.error),
    );
  } else if (rest === '' && (res.status === 404 || res.status === 401)) {
    e.waitUntil(caches.delete(cacheName(id)));
  }
  return res;
}

// The design's files changed when the server's pad-rev did: drop the old copy whole.
async function keep(id, rest, res) {
  let cache = await caches.open(cacheName(id));
  if (rest === 'api') {
    const old = await cache.match(keyOf(id, rest));
    if (old && old.headers.get('pad-rev') !== res.headers.get('pad-rev')) {
      await caches.delete(cacheName(id));
      cache = await caches.open(cacheName(id));
    }
  }
  await cache.put(keyOf(id, rest), res);
}

// Opening a Pad stamps its cache; a Pad past MAX_PADS costs the one opened longest ago.
async function stampOpened(id) {
  const others = (await caches.keys()).filter((n) => n.startsWith('pad:') && n !== cacheName(id));
  if (others.length >= MAX_PADS) {
    const stamps = await Promise.all(
      others.map(async (n) => {
        const hit = await (await caches.open(n)).match(OPENED);
        return [n, hit ? Number(await hit.text()) : 0];
      }),
    );
    stamps.sort((a, b) => a[1] - b[1]);
    await caches.delete(stamps[0][0]);
  }
  await (await caches.open(cacheName(id))).put(OPENED, new Response(String(Date.now())));
}
