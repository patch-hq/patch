// A window that loaded but never painted the app.
//
// The shell IS the SPA, served by the host. The document can load fine and the
// app still never mount: a script request that failed on a network that was
// not quite up (waking from sleep or hibernation is the usual case), a renderer
// too slow to finish while the machine is still paging itself back in, or a
// shell and host that genuinely disagree. The window stays white: no
// `did-fail-load`, no crashed renderer, nothing to see.
//
// Most of these pass on their own, so a blank window is reloaded quietly a few
// times first. Only when that has not worked does the window say so, and the
// page that says so keeps trying: on its own timer, when the network comes
// back, and when the computer wakes.

/** How long after a finished load the app has to put something in #root. */
export const MOUNT_DEADLINE_MS = 12_000;

/** Quiet reloads before the window admits it is stuck, and the wait before each. */
export const BLANK_RETRY_BACKOFF_MS: readonly number[] = [1_000, 3_000, 8_000];

/** How often the error page tries the app again by itself. */
export const BLANK_PAGE_RETRY_MS = 30_000;

/** Run in the page: true when the SPA has rendered. */
export const MOUNT_PROBE = `(() => { const r = document.getElementById('root'); return !!r && r.childElementCount > 0; })()`;

/**
 * The delay before quiet reload `attempt` (1-based), or `null` once they are
 * spent and the error page should show.
 */
export function blankRetryDelay(attempt: number): number | null {
  if (attempt < 1 || attempt > BLANK_RETRY_BACKOFF_MS.length) return null;
  return BLANK_RETRY_BACKOFF_MS[attempt - 1]!;
}

/** A page this module rendered, rather than the app. */
export function isBlankWindowPage(url: string): boolean {
  return url.startsWith('data:');
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The page shown when the app would not paint after the quiet reloads. It
 * reloads the app itself every BLANK_PAGE_RETRY_MS and the moment the browser
 * reports the network is back; the shell also reloads it on wake.
 */
export function blankWindowPage(info: { url: string; shellVersion: string }): string {
  const url = esc(info.url);
  let host = info.url;
  try {
    host = new URL(info.url).host;
  } catch {
    // Not a URL we can parse: show it whole.
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>Patch</title>
<style>
:root{color-scheme:light dark;--bg:#f2f0ea;--ink:#1b1813;--faint:#8a8175;--btn:#1b1813;--btn-ink:#f2f0ea}
@media (prefers-color-scheme:dark){:root{--bg:#191817;--ink:#efede9;--faint:#817c75;--btn:#efede9;--btn-ink:#191817}}
html,body{height:100%;margin:0}
body{background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center}
.drag{position:fixed;top:0;left:0;right:0;height:40px;-webkit-app-region:drag}
main{text-align:center;max-width:360px;padding:24px}
h1{font-size:18px;font-weight:600;margin:0 0 6px}
p{margin:0}
.status{color:var(--faint)}
a.btn{display:inline-block;margin-top:20px;padding:7px 16px;border-radius:8px;background:var(--btn);color:var(--btn-ink);text-decoration:none;font-weight:500}
.meta{position:fixed;bottom:16px;left:0;right:0;text-align:center;color:var(--faint);font-size:12px}
</style></head>
<body>
<div class="drag"></div>
<main>
<h1>Patch couldn’t load</h1>
<p class="status" id="status">Trying again shortly</p>
<a class="btn" href="${url}">Try again</a>
</main>
<div class="meta">Version ${esc(info.shellVersion)} · ${esc(host)}</div>
<script>
(function(){
  var target=${JSON.stringify(info.url).replace(/</g, '\\u003c')};
  var go=function(){location.href=target;};
  var status=document.getElementById('status');
  if(!navigator.onLine)status.textContent='Waiting for a connection';
  addEventListener('offline',function(){status.textContent='Waiting for a connection';});
  addEventListener('online',function(){status.textContent='Reconnecting';setTimeout(go,1000);});
  setInterval(function(){if(navigator.onLine)go();},${BLANK_PAGE_RETRY_MS});
})();
</script>
</body></html>`;
}
