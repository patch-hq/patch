import { defineConfig } from 'vitest/config';

// The real-stack checklist (test/realstack): real server and host processes, one
// check at a time, no retries. Kept out of the normal suite (vitest.config.ts
// excludes it) because these checks are a standing acceptance list, expected to
// fail until the work they describe lands.
export default defineConfig({
  test: {
    globalSetup: ['../../scripts/vitest/isolate-run.ts'],
    include: ['test/realstack/**/*.realstack.test.ts'],
    testTimeout: 480_000,
    hookTimeout: 60_000,
    retry: 0,
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
