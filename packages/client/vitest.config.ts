import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['../../scripts/vitest/isolate-run.ts'],
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/vitest.setup.ts'],
  },
});
