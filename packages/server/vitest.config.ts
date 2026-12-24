import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: { PATCH_DB_READERS: '1' },
    globalSetup: [
      '../../scripts/vitest/isolate-run.ts',
      '../../scripts/vitest/compile-server-workers.ts',
    ],
    setupFiles: ['test/helpers/key-store-setup.ts'],
    include: ['test/**/*.test.ts'],
    // The real-stack checklist is its own run (`pnpm test:realstack`), and so is the scale run (`pnpm test:scale`).
    exclude: [...configDefaults.exclude, 'test/realstack/**', 'test/scale/**'],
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
    coverage: {
      provider: 'v8',
      all: true,
      include: ['src/**/*.ts'],
      exclude: [
        '**/*.d.ts',
        'dist/**',
        'src/scripts/**' /* one-shot operator CLIs, not runtime */,
        'src/index.ts' /* process bootstrap: real listeners/signal handlers, not unit-testable */,
        'src/db/*-worker.ts' /* one-line wiring that runs in a worker thread; the logic is in writer.ts and reader.ts */,
      ],
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
    },
  },
});
