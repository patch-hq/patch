import { configDefaults, defineConfig } from 'vitest/config';
import { builtPackages } from '../../scripts/vitest/built-packages';

export default defineConfig({
  test: {
    server: { deps: { external: builtPackages } },
    env: { PATCH_DB_READERS: '1' },
    globalSetup: [
      '../../scripts/vitest/isolate-run.ts',
      '../../scripts/vitest/compile-server-workers.ts',
    ],
    setupFiles: ['test/helpers/key-store-setup.ts'],
    include: ['test/**/*.test.ts'],
    // The real-stack checklist is its own run (`pnpm test:realstack`), and so is the scale run (`pnpm test:scale`).
    exclude: [...configDefaults.exclude, 'test/realstack/**', 'test/scale/**'],
    // The tests mostly wait (sockets, file watchers), so a four-core CI runner takes six files
    // at once.
    ...(process.env.CI ? { minWorkers: 1, maxWorkers: 6 } : {}),
    testTimeout: 10_000,
    // Same load as above: the e2e harness start/close hooks (real server + host
    // + WebSocket) blow the 10s default on a loaded CI runner, in a different
    // test each run.
    hookTimeout: 30_000,
    // I/O-integration suite: some tests wait on real OS filesystem-watch
    // (chokidar) events, whose latency spikes under host load and can miss an
    // 8s poll deadline. Retry absorbs those transient misses; a real regression
    // still fails all attempts.
    retry: 2,
  },
});
