// Keeps every Pad the device has opened readable offline. One worker for all
// Pads (scope /api/padx/), one cache per Pad. Reads go to the network first and
// the last good copy answers only when the network does not; any answer the
// server gives, an error included, is passed on untouched.
'use strict';

const PAD = /^\/api\/padx\/([^/]+)\/[^/]+\/(.*)$/;
const MAX_PADS = 30;
const WARM_PARALLEL = 4;
const REF = /(?:\b(?:src|href)\s*=\s*|url\()\s*["']?([^"')\s>#]+)/gi;
const OPENED = '/__opened';
const OFFLINE_PAGE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pad</title><body style="font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0;color:#666">
<p>Opens when you're back online</p>`;

const cacheName = (id) => `pad:${id}`;
// The signature is not part of the key, so a Pad's copy survives a new link.
const keyOf = (id, rest) => `${self.location.origin}/api/padx/${id}/${rest}`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method === 'GET' && PAD.test(new URL(e.request.url).pathname)) {
    e.respondWith(answer(e));
  }
});
self.addEventListener('message', (e) => {
  if (e.data && Array.isArray(e.data.warm)) {
    e.waitUntil(warm(e.data.warm).catch((err) => console.warn('pad: warming stopped', err)));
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
  if (res.status === 200) e.waitUntil(keep(id, rest, res.clone()).catch(console.error));
  else if (rest === '' && (res.status === 404 || res.status === 401)) {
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

// Fetch the given pages of a Pad, and whatever those pages and their
// stylesheets reference within the same Pad, so the whole design opens offline.
async function warm(pages) {
  const id = new URL(pages[0]).pathname.match(PAD)[1];
  await stampOpened(id);
  const seen = new Set(pages);
  const todo = [...pages];
  const worker = async () => {
    for (let u = todo.pop(); u; u = todo.pop()) {
      for (const ref of await refsOf(id, u)) {
        if (!seen.has(ref)) {
          seen.add(ref);
          todo.push(ref);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: WARM_PARALLEL }, worker));
}

async function refsOf(id, href) {
  const rest = new URL(href).pathname.match(PAD)[2];
  const cache = await caches.open(cacheName(id));
  let res = await cache.match(keyOf(id, rest));
  if (!res) {
    res = await fetch(href);
    if (res.status !== 200) return [];
    await cache.put(keyOf(id, rest), res.clone());
  }
  if (!/html|css/.test(res.headers.get('content-type') || '')) return [];
  const text = await res.text();
  const refs = [];
  for (const m of text.matchAll(REF)) {
    let u;
    try {
      u = new URL(m[1], href);
    } catch {
      continue;
    }
    const p = u.origin === self.location.origin && u.pathname.match(PAD);
    if (p && p[1] === id) refs.push(u.origin + u.pathname);
  }
  return refs;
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
