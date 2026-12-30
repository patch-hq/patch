import { defineConfig } from 'vitest/config';
import { builtPackages } from '../../scripts/vitest/built-packages';

export default defineConfig({
  test: {
    server: { deps: { external: builtPackages } },
    globalSetup: ['../../scripts/vitest/isolate-run.ts'],
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/vitest.setup.ts'],
  },
});
