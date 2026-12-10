import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apply = vi.fn();
vi.mock('../src/selfUpdate.js', async (orig) => ({
  ...(await orig<typeof import('../src/selfUpdate.js')>()),
  checkForUpdate: async () => ({ available: true, version: '1.2.9' }),
  requestUpdate: async () => apply(),
}));

import { AUTO_UPDATE_RETRY_MS, SelfUpdateService } from '../src/selfUpdateService.js';

function service(state: { lastAutoUpdateAttempt?: string; lastAutoUpdateAttemptAt?: number }) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const svc = new SelfUpdateService({
    serverUrl: 'http://s',
    internalToken: 't',
    patchHome: '/nonexistent',
    version: '1.2.0',
    target: undefined,
    hostState: { get: () => state, update: vi.fn() },
    autoUpdateHosts: () => true,
    activeCalls: () => 0,
    announce: vi.fn(),
    send: vi.fn(),
    isLinkOnline: () => false,
    logger: logger as never,
    lifecycle: { own: vi.fn() } as never,
  });
  return { svc, logger };
}

const refresh = (svc: SelfUpdateService) =>
  (svc as unknown as { refresh(f: () => Promise<unknown>): Promise<void> }).refresh(() =>
    (svc as unknown as { update(): Promise<unknown> }).update(),
  );

describe('scheduled self-update after a failed install', () => {
  beforeEach(() => {
    apply.mockReset().mockResolvedValue({ applied: false, message: 'installer exited 69' });
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('leaves a version alone while its last attempt is recent', async () => {
    const { svc } = service({
      lastAutoUpdateAttempt: '1.2.9',
      lastAutoUpdateAttemptAt: Date.now(),
    });
    await refresh(svc);
    expect(apply).not.toHaveBeenCalled();
  });

  it('tries the same version again once the retry window has passed', async () => {
    const { svc } = service({
      lastAutoUpdateAttempt: '1.2.9',
      lastAutoUpdateAttemptAt: Date.now() - AUTO_UPDATE_RETRY_MS - 1,
    });
    await refresh(svc);
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
