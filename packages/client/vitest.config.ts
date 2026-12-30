import { defineConfig } from 'vitest/config';
import { builtProtocol } from '../../scripts/vitest/built-packages';

export default defineConfig({
  test: {
    server: { deps: { external: builtProtocol } },
    globalSetup: ['../../scripts/vitest/isolate-run.ts'],
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/vitest.setup.ts'],
  },
});
