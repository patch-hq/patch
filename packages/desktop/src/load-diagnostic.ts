// The window never shows nothing. Every way the shell can fail to put the app
// on screen — the document did not load, the server answered with an error,
// the document loaded but the app never mounted, the renderer died — ends in
// the same page: a plain-language line, when the next attempt happens, and the
// technical detail collapsed underneath (spec/12 § Connection diagnostics screen).
//
// The shell IS the SPA, so nothing inside it can heal a failure to load it.
// This page is the shell's own: it counts down and loads the app again itself,
// on a ladder that widens to a steady interval and never gives up, because a
// server that is down for minutes (a deploy, a protocol update) comes back
// without anyone touching the window.

/** Wait before each re-load, in order; the last step then repeats. */
export const RETRY_LADDER_MS: readonly number[] = [1_000, 3_000, 8_000, 15_000, 30_000];

/** How long after a finished load the app has to put something in #root. */
export const MOUNT_DEADLINE_MS = 12_000;

/**
 * Chromium's `ERR_ABORTED`: a navigation superseded or cancelled. Nothing
 * failed, so nothing is shown.
 */
export const ERR_ABORTED = -3;

/**
 * Run in the page: true when the SPA has rendered. The document ships its own
 * boot markup in #root (`data-boot`) so the window is never empty; that markup
 * is not the app.
 */
export const MOUNT_PROBE = `(() => { const r = document.getElementById('root'); return !!r && r.childElementCount > 0 && !r.querySelector(':scope > [data-boot]'); })()`;

export type LoadFailure =
  | { kind: 'load'; errorCode: number; errorDescription: string }
  | { kind: 'http'; status: number }
  | { kind: 'unmounted' }
  | { kind: 'crashed'; reason: string };

/** The delay before attempt `attempt` (1-based). */
export function retryDelay(attempt: number): number {
  const i = Math.min(Math.max(attempt, 1), RETRY_LADDER_MS.length) - 1;
  return RETRY_LADDER_MS[i]!;
}

/** Whether a `did-fail-load` is a failure worth showing. A failed subframe is a broken image inside a page that loaded. */
export function shouldRetryLoad(errorCode: number, isMainFrame: boolean): boolean {
  if (!isMainFrame) return false;
  return errorCode !== ERR_ABORTED;
}

/** Whether a main-frame response means the server is not serving the app. */
export function isServerError(status: number): boolean {
  return status >= 400;
}

/** A page this module rendered, rather than the app. */
export function isDiagnosticPage(url: string): boolean {
  return url.startsWith('data:');
}

/** The sentence a person reads first. */
export function plainLine(f: LoadFailure): string {
  switch (f.kind) {
    case 'http':
      // The screens are this app's own: its listener answers 500 only when they are gone from disk.
      if (f.status === 500)
        return 'Patch’s own screens are missing from this app or were changed. Install Patch again.';
      return f.status === 503 || f.status === 502 || f.status === 504
        ? 'The Patch server is starting up or updating.'
        : 'The Patch server answered with an error.';
    case 'load':
      return 'Patch can’t reach its server.';
    case 'unmounted':
      return 'Patch loaded but the app did not start.';
    case 'crashed':
      return 'The Patch window stopped working.';
  }
}

function failureDetail(f: LoadFailure): string {
  switch (f.kind) {
    case 'http':
      return `HTTP ${f.status}`;
    case 'load':
      return `${f.errorDescription} (${f.errorCode})`;
    case 'unmounted':
      return `The page loaded but nothing appeared within ${MOUNT_DEADLINE_MS / 1000}s`;
    case 'crashed':
      return `The renderer exited: ${f.reason}`;
  }
}

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface DiagnosticInfo {
  url: string;
  shellVersion: string;
  failure: LoadFailure;
  attempt: number;
  /** ms-epoch the page loads the app again. */
  retryAt: number;
  now: number;
}

export function diagnosticPage(info: DiagnosticInfo): string {
  const detailRows: [string, string][] = [
    ['What failed', failureDetail(info.failure)],
    ['Address', info.url],
    ['This app’s version', info.shellVersion],
    ['Attempt', String(info.attempt)],
    ['Last tried', new Date(info.now).toISOString()],
  ];
  const rows = detailRows
    .map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`)
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Patch</title>
<style>
:root{color-scheme:light dark;--bg:#f2f0ea;--ink:#1b1813;--faint:#8a8175;--btn:#1b1813;--btn-ink:#f2f0ea}
@media (prefers-color-scheme:dark){:root{--bg:#191817;--ink:#efede9;--faint:#817c75;--btn:#efede9;--btn-ink:#191817}}
html,body{height:100%;margin:0}
body{background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center}
.drag{position:fixed;top:0;left:0;right:0;height:40px;-webkit-app-region:drag}
main{max-width:420px;padding:24px;text-align:center}
h1{font-size:18px;font-weight:600;margin:0 0 6px}
p{margin:0}
.status{color:var(--faint)}
button{margin-top:20px;padding:7px 16px;border:0;border-radius:8px;background:var(--btn);color:var(--btn-ink);font:inherit;font-weight:500;cursor:pointer}
details{margin-top:24px;text-align:left;color:var(--faint);font-size:12px}
summary{cursor:pointer;text-align:center}
dl{margin:10px 0 0}
dl div{display:flex;gap:12px;padding:2px 0}
dt{flex:0 0 120px}
dd{margin:0;color:var(--ink);word-break:break-all;user-select:text}
</style></head>
<body>
<div class="drag"></div>
<main>
<h1>${esc(plainLine(info.failure))}</h1>
<p class="status" id="status"></p>
<button id="retry" type="button">Try now</button>
<details><summary>Details</summary><dl>${rows}</dl></details>
</main>
<script>
(function(){
  var target=${JSON.stringify(info.url).replace(/</g, '\\u003c')};
  var retryAt=${info.retryAt};
  var status=document.getElementById('status');
  var go=function(){status.textContent='Trying now…';location.href=target;};
  var tick=function(){
    if(!navigator.onLine){status.textContent='Waiting for a connection';return;}
    var s=Math.ceil((retryAt-Date.now())/1000);
    if(s<=0){go();return;}
    status.textContent='Trying again in '+s+'s';
  };
  document.getElementById('retry').addEventListener('click',go);
  addEventListener('online',function(){retryAt=Date.now()+1000;tick();});
  tick();
  setInterval(tick,500);
})();
</script>
</body></html>`;
}
