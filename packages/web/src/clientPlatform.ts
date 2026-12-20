import { configureClient } from '@patch/client';
import { serverUrl } from './lib/serverOrigin.js';

configureClient({
  storage: {
    getString: (key) => window.localStorage.getItem(key) ?? undefined,
    set: (key, value) => window.localStorage.setItem(key, value),
    remove: (key) => window.localStorage.removeItem(key),
  },
  serverUrl,
});
