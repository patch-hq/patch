import { defineConfig } from 'vitest/config';
import { builtPackages } from '../../scripts/vitest/built-packages';

export default defineConfig({
  test: {
    server: { deps: { external: builtPackages } },
    globalSetup: ['../../scripts/vitest/isolate-run.ts'],
    setupFiles: ['./test-setup/accountTimeZone.ts', './test-setup/serverQueue.ts'],
    include: ['test/**/*.test.ts'],
    // I/O-integration suite (spawns real sidecars, boots UDS/WSS). Transient
    // timing misses under host load retry rather than fail the whole run; a
    // real regression still fails every attempt.
    retry: 2,
    // One fork per core on a CI runner: the whole suite, with its real sidecars,
    // then peaks at 4 GB of the runner's 16. Six were no faster.
    poolOptions: {
      forks: process.env.CI
        ? // A fork that outgrows the heap fails with a V8 out-of-memory error
          // naming the test file, instead of the kernel killing the whole run.
          { minForks: 1, maxForks: 4, execArgv: ['--max-old-space-size=2048'] }
        : {},
    },
  },
});
