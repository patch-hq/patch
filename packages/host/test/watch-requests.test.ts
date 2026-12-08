// `patch.watch_checkin.request` / `patch.watch_output.request` — thin wrappers; the
// interesting behaviour is the wire shape and the chat_not_found gate every RPC in this
// family shares.

import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import {
  handleWatchCheckInRequest,
  handleWatchOutputRequest,
  type WatchRequestsDeps,
} from '../src/watchRequests.js';

const silent = pino({ level: 'silent' });

function deps(overrides: Partial<WatchRequestsDeps> = {}): WatchRequestsDeps {
  return {
    hasChat: () => true,
    setWatchCheckIn: () => true,
    watchOutput: () => '',
    ...overrides,
  };
}

describe('handleWatchCheckInRequest', () => {
  const request = {
    type: 'patch.watch_checkin.request' as const,
    requestId: 'r3',
    chatId: 'c1',
    taskId: 't1',
    checkInSec: 1800,
  };

  it('applies the interval and reports whether the task was running', () => {
    const calls: unknown[][] = [];
    const sent: WireEvent[] = [];
    handleWatchCheckInRequest(
      request,
      deps({ setWatchCheckIn: (...a) => (calls.push(a), false) }),
      (e) => sent.push(e),
      silent,
    );
    expect(calls).toEqual([['c1', 't1', 1800]]);
    expect(sent).toEqual([
      { type: 'patch.watch_checkin.response', requestId: 'r3', ok: true, updated: false },
    ]);
  });

  it('refuses an unknown chat', () => {
    const sent: WireEvent[] = [];
    handleWatchCheckInRequest(request, deps({ hasChat: () => false }), (e) => sent.push(e), silent);
    expect(sent[0]).toMatchObject({ ok: false, error: { code: 'chat_not_found' } });
  });
});

describe('handleWatchOutputRequest', () => {
  const request = {
    type: 'patch.watch_output.request' as const,
    requestId: 'r4',
    chatId: 'c1',
    taskId: 't1',
    tail: 50,
  };

  it('answers with the tail of the task output', () => {
    const sent: WireEvent[] = [];
    const watchOutput = vi.fn(() => 'a\nb');
    handleWatchOutputRequest(request, deps({ watchOutput }), (e) => sent.push(e), silent);
    expect(watchOutput).toHaveBeenCalledWith('c1', 't1', 50);
    expect(sent).toEqual([
      { type: 'patch.watch_output.response', requestId: 'r4', ok: true, output: 'a\nb' },
    ]);
  });

  it('answers task_not_found for an unknown task', () => {
    const sent: WireEvent[] = [];
    const watchOutput = (): string => {
      throw new Error('patch_watch_output: no such task t1');
    };
    handleWatchOutputRequest(request, deps({ watchOutput }), (e) => sent.push(e), silent);
    expect(sent[0]).toMatchObject({ ok: false, error: { code: 'task_not_found' } });
  });

  it('refuses a chat this host does not have', () => {
    const sent: WireEvent[] = [];
    handleWatchOutputRequest(request, deps({ hasChat: () => false }), (e) => sent.push(e), silent);
    expect(sent[0]).toMatchObject({ ok: false, error: { code: 'chat_not_found' } });
  });
});
