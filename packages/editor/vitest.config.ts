import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['../../scripts/vitest/isolate-run.ts'],
    environment: 'jsdom',
    include: ['test/**/*.test.ts'],
  },
});
