import { defineConfig, type Plugin, type Rollup } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readBuildInfo, buildInfoDefines } from './build-info';
import { workerFileNames } from './worker-policy';

// Build provenance, from the monorepo's single source of truth
// (scripts/version.mjs). Until this existed, a built bundle's only identity was
// its content hash — so nothing could say WHICH commit the running UI came from,
// and server↔web drift after a deploy was invisible.
const BUILD_INFO = readBuildInfo();

/**
 * Emit `dist/version.json` alongside the bundle. The SERVER reads this to report
 * what SPA it is actually serving (`GET /api/version`) — it must not have to
 * parse minified JS to find out, and the content hash alone can't be mapped back
 * to a commit.
 *
 * A build is named by its app entry, which is what the server reports on
 * `auth.ok`. Every page is told that name, whichever script it runs itself.
 */
const nameTheBuild: Plugin = {
  name: 'patch-name-the-build',
  apply: 'build',
  generateBundle(_options, bundle) {
    this.emitFile({
      type: 'asset',
      fileName: 'version.json',
      source: JSON.stringify({ ...BUILD_INFO, bundle: appEntry(bundle) }, null, 2),
    });
  },
  transformIndexHtml: (_html, { bundle }) => [
    { tag: 'meta', attrs: { name: 'patch-bundle', content: appEntry(bundle!) } },
  ],
};

function appEntry(bundle: Rollup.OutputBundle): string {
  const entry = Object.values(bundle).find(
    (f) => f.type === 'chunk' && f.isEntry && f.name === 'index',
  );
  if (!entry) throw new Error('the build has no app entry to be named by');
  return entry.fileName;
}

// The web SPA is served by Caddy under `/app/` in production, so all asset
// URLs need to be prefixed with `/app/`. The Vite dev server uses the same
// base so the Electron shell + reverse proxy behave identically.
//
// Dev override: the API/WS proxy target defaults to the docker test stack
// (`localhost:13000`) but can be repointed with `PATCH_API_PROXY` so the local
// dev-auth harness (a fresh server on its own port with a writable dataDir)
// can be driven without colliding with the docker stack. Use an explicit
// 127.0.0.1 form when overriding to avoid the localhost→IPv6 ambiguity that
// lets a stray `::1:13000` listener (e.g. docker) silently shadow the dev
// server.
const apiProxy = process.env.PATCH_API_PROXY ?? 'http://localhost:13000';
const wsProxy = apiProxy.replace(/^http/, 'ws');

// DEV-ONLY auth seam for automated e2e: when the dev bring-up exports
// PATCH_DEV_WEB_CREDENTIAL (a minted `web` JWT), seed the surface
// credential straight into localStorage before the app bundle loads, so
// http://localhost:5173/app/ boots AUTHENTICATED with no ?credential= param or
// pairing step. `apply: 'serve'` means this never touches a production build —
// and production is served by the server/Caddy, not this dev server, so the
// seam cannot reach prod. NO FALLBACK: only active when the env var is present.
const devCredential = process.env.PATCH_DEV_WEB_CREDENTIAL;
const devAuthSeed = {
  name: 'patch-dev-auth-seed',
  apply: 'serve' as const,
  transformIndexHtml(html: string) {
    if (!devCredential) return html;
    const tag = `<script>try{localStorage.setItem('patch.credential.v1',${JSON.stringify(devCredential)})}catch(e){}</script>`;
    return html.replace('</head>', `${tag}</head>`);
  },
};

export default defineConfig({
  base: '/app/',
  plugins: [react(), tailwindcss(), devAuthSeed, nameTheBuild],
  // @patch/client has its own install of these; two copies would split every store and hook.
  resolve: { dedupe: ['react', 'react-dom', 'zustand'] },
  define: buildInfoDefines(BUILD_INFO),
  server: {
    port: 5173,
    // NO FALLBACK: the frontend e2e tests target http://localhost:5173/app/,
    // so that contract depends on this server owning 5173. Silently
    // bumping to 5174 when another dev server squats 5173 hides the collision
    // and makes a reviewer test the wrong app on 5173. Fail loudly instead.
    strictPort: true,
    proxy: {
      '/api': apiProxy,
      '/ws': { target: wsProxy, ws: true },
      // Voice sessions go through the server, which relays each to its host (spec/07).
      '/audio': { target: wsProxy, ws: true },
    },
  },
  // Pre-bundled at startup. Left to be discovered when a page first imports it (Smart
  // Turn, loaded lazily), the dev server re-optimizes and reloads every open page
  // mid-run — in CI that resets whatever a test has just set up (CI log:
  // "new dependencies optimized: onnxruntime-web/wasm ... reloading").
  optimizeDeps: { include: ['onnxruntime-web/wasm'] },
  worker: { rollupOptions: { output: { entryFileNames: workerFileNames() } } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The display page (`/app/screen.html`) is its own small entry: a screen
    // loads it with no app shell, and it must not pull the app's bundle in.
    rollupOptions: {
      input: { index: 'index.html', screen: 'screen.html' },
    },
  },
});
