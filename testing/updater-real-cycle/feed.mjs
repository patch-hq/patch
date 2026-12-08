// Local stand-in for a Patch server: the desktop feed, healthz, and a page.
// usage: node feed.mjs <feedDir> [port]    status.json in feedDir sets /api/desktop/status
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [dir, port = '8765'] = process.argv.slice(2);
const log = (m) => console.log(new Date().toISOString(), m);
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  log(`${req.method} ${p} ${req.headers.range ?? ''}`);
  if (p === '/api/healthz') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ ok: true, version: process.env.SERVER_VERSION ?? '1.1.9002' }));
  }
  if (p === '/api/desktop/status') {
    const f = join(dir, 'status.json');
    res.setHeader('content-type', 'application/json');
    return res.end(existsSync(f) ? readFileSync(f) : '{"build":"current"}');
  }
  if (p.startsWith('/api/desktop/')) {
    const f = join(dir, p.slice('/api/desktop/'.length));
    if (!existsSync(f)) { res.statusCode = 404; return res.end('no'); }
    const size = statSync(f).size;
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    if (range && !String(req.headers.range).includes(',')) {
      const s = Number(range[1]), e = range[2] ? Number(range[2]) : size - 1;
      res.writeHead(206, { 'content-range': `bytes ${s}-${e}/${size}`, 'content-length': e - s + 1, 'accept-ranges': 'bytes' });
      return createReadStream(f, { start: s, end: e }).pipe(res);
    }
    res.writeHead(200, { 'content-length': size, 'accept-ranges': 'bytes' });
    return createReadStream(f).pipe(res);
  }
  if (p === '/cmd') {
    const f = join(dir, '..', 'cmd.txt');
    const c = existsSync(f) ? readFileSync(f, 'utf8').trim() : '';
    if (c) writeFileSync(f, '');
    return res.end(c);
  }
  if (p === '/report') {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => { console.log(new Date().toISOString(), 'STATE', b); res.end('ok'); });
    return;
  }
  res.setHeader('content-type', 'text/html');
  res.end(`<html><body><div id="root"><p>updater test</p></div><script>
let last = '';
const worker = new Worker(URL.createObjectURL(new Blob([
  "setInterval(async () => { postMessage(await (await fetch('" + location.origin + "/cmd')).text()); }, 500)"
])));
async function report() {
  const s = await window.patch.getUpdaterState();
  const r = JSON.stringify({ v: s.currentVersion, restart: s.restart, downloaded: s.downloaded, available: s.availableVersion, checking: s.checking, last: s.lastResult, err: s.lastError });
  if (r !== last) { last = r; fetch('/report', { method: 'POST', body: r }); }
}
window.patch.onUpdaterState(() => report());
worker.onmessage = async (m) => {
  const c = m.data;
  if (c === 'check') await window.patch.checkForUpdates();
  if (c === 'page-stale') window.patch.pageStale(new Date().toISOString());
  if (c === 'page-fresh') window.patch.pageStale(null);
  if (c === 'install') window.patch.installUpdate();
  await report();
};
report();
</script></body></html>`);

}).listen(Number(port), '127.0.0.1', () => log(`feed on ${port}`));
