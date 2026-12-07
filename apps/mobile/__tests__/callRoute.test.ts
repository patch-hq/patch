import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoiceStore } from '../src/stores/voiceStore';
import { waitForCallRoute } from '../src/lib/callRoute';

const session = { sessionId: 's', chatId: 'c', audioUrl: '', startedAt: 0 };

describe('waitForCallRoute', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useVoiceStore.getState().setActive(session);
  });
  afterEach(() => vi.useRealTimers());

  it('starts a call unsettled', () => {
    expect(useVoiceStore.getState().callRouteSettled).toBe(false);
  });

  it('waits until the route settles, then resolves', async () => {
    let done = false;
    const p = waitForCallRoute().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2000);
    expect(done).toBe(false);
    useVoiceStore.getState().setCallRouteSettled(true);
    await p;
    expect(done).toBe(true);
  });

  it('resolves at once when already settled', async () => {
    useVoiceStore.getState().setCallRouteSettled(true);
    await expect(waitForCallRoute()).resolves.toBeUndefined();
  });

  it('is an error when Android never reports a route', async () => {
    const p = waitForCallRoute(1000);
    const assertion = expect(p).rejects.toThrow('did not report');
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it('is an error, not a hang, when the call ends first', async () => {
    const p = waitForCallRoute();
    const assertion = expect(p).rejects.toThrow('ended before');
    useVoiceStore.setState({ activeSession: null });
    await assertion;
  });
});
