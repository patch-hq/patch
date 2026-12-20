import { configureClient } from '../src/platform.js';

const values = new Map<string, string>();

export const memory = {
  clear: (): void => values.clear(),
  has: (key: string): boolean => values.has(key),
  get: (key: string): string | undefined => values.get(key),
  set: (key: string, value: string): void => void values.set(key, value),
};

configureClient({
  storage: {
    getString: (key) => values.get(key),
    set: (key, value) => void values.set(key, value),
    remove: (key) => void values.delete(key),
  },
  serverUrl: (path) => `https://patch.test${path}`,
});
