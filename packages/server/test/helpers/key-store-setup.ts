// Every test file runs with the platform key store replaced by the in-memory one.
// The backends themselves are tested directly, with their commands faked.
import { vi } from 'vitest';

vi.mock('../../src/secrets-key/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/secrets-key/index.js')>();
  const { memoryKeyStore } = await import('./key-store.js');
  return {
    ...actual,
    platformKeyStore: ({ accountDir }: { accountDir: string }) => memoryKeyStore(accountDir),
  };
});
