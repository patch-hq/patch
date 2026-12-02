// lib/callRecord.ts — a call this phone no longer shows is never left live on
// its host. The JS holding a call can die without ending it (an update reloads
// it, Android kills the app); the call bar and notification go with it, so the
// next run ends every session the last one left recorded. The record survives
// the reload (MMKV; the stub keeps its data across `vi.resetModules()`, as the
// real one does across a JS reload).

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { wsSend } = vi.hoisted(() => ({ wsSend: vi.fn() }));
vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: wsSend }) }));

/** A fresh JS context: every module loaded anew, the disk kept. */
async function reload(): Promise<typeof import('../src/lib/callRecord')> {
  vi.resetModules();
  return import('../src/lib/callRecord');
}

beforeEach(async () => {
  wsSend.mockClear();
  const { store } = await import('../src/lib/credential');
  store().delete('patch.callSessions.v1');
});

describe('call sessions left by an earlier run', () => {
  it('a call the last run held is ended by the next, through the server', async () => {
    const first = await reload();
    first.rememberCallSession('c1', 'sess-1');
    // The app reloads mid-call: nothing ended it.
    const next = await reload();
    expect(next.endLeftoverCalls()).toBe(1);
    expect(wsSend).toHaveBeenCalledWith({
      type: 'voice.end_call_request',
      chatId: 'c1',
      sessionId: 'sess-1',
      requestId: 'end-sess-1',
    });
  });

  it('stays recorded until the server answers, so an end the reload cut off is sent again', async () => {
    const first = await reload();
    first.rememberCallSession('c1', 'sess-1');
    const second = await reload();
    second.endLeftoverCalls();
    // Reloaded again before the answer came.
    wsSend.mockClear();
    const third = await reload();
    expect(third.endLeftoverCalls()).toBe(1);
    third.forgetCallSession('sess-1');
    const fourth = await reload();
    expect(fourth.endLeftoverCalls()).toBe(0);
    expect(fourth.recordedCallSessions()).toEqual({});
  });

  it('a call this run places is never taken for a leftover', async () => {
    const run = await reload();
    run.rememberCallSession('c1', 'sess-new');
    expect(run.endLeftoverCalls()).toBe(0);
    expect(wsSend).not.toHaveBeenCalled();
  });

  it('leftovers are ended once per run', async () => {
    (await reload()).rememberCallSession('c1', 'sess-1');
    const run = await reload();
    expect(run.endLeftoverCalls()).toBe(1);
    expect(run.endLeftoverCalls()).toBe(0);
  });

  it('a call moved to another chat is recorded on that chat', async () => {
    const run = await reload();
    run.rememberCallSession('c1', 'sess-1');
    run.rememberCallSession('c2', 'sess-1');
    expect(run.recordedCallSessions()).toEqual({ 'sess-1': 'c2' });
  });

  it('a record that cannot be read is reset and said, not thrown', async () => {
    const { store } = await import('../src/lib/credential');
    store().set('patch.callSessions.v1', '{not json');
    const run = await reload();
    const { useUiStore } = await import('../src/stores/uiStore');
    expect(run.endLeftoverCalls()).toBe(0);
    expect(
      useUiStore
        .getState()
        .errors.map((e) => e.message)
        .join(),
    ).toContain('could not be read');
  });
});
