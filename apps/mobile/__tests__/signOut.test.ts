// Signing out forgets what the phone kept for the account (spec/12 § Device copies).

import { describe, it, expect, vi } from 'vitest';
import { jobsCopy } from '@patch/client';

vi.mock('../src/api/rest', () => ({ api: { revoke: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../src/lib/bootstrap', () => ({ teardown: vi.fn() }));

import { deactivateThisDevice } from '../src/lib/signOut';

describe('deactivateThisDevice', () => {
  it('clears the device copies with the credential', async () => {
    jobsCopy().set({ jobs: [{ id: 'j1' }] } as never);
    await deactivateThisDevice();
    expect(jobsCopy().use.getState().value).toBeUndefined();
  });
});
