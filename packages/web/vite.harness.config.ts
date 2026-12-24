// The browser tests' build: the app's own pages and the dev harness, which the app's bundle never holds.
import { mergeConfig } from 'vite';
import app from './vite.config';

// A development build, so the tests see what the dev server showed them: `import.meta.env.DEV`
// is true and React reports its warnings.
process.env.NODE_ENV = 'development';

export default mergeConfig(app, {
  mode: 'development',
  build: {
    outDir: 'build/harness',
    minify: false,
    sourcemap: true,
    target: 'esnext',
    rollupOptions: {
      input: { harness: 'dev-harness.html', smartTurnProbe: 'e2e/support/smart-turn-probe.html' },
    },
  },
});
