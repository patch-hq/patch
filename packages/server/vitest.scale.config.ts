import { defineConfig } from 'vitest/config';

// The scale run (test/scale): the same reads at growing account sizes. SCALE=1000 adds the 1000x tier.
export default defineConfig({
  test: {
    globalSetup: ['../../scripts/vitest/isolate-run.ts'],
    env: { PATCH_DB_READERS: '1' },
    include: ['test/scale/**/*.test.ts'],
    testTimeout: 1_800_000,
    retry: 0,
    fileParallelism: false,
  },
});
