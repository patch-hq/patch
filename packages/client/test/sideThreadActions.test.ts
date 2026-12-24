import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  startSideThread,
  sendToBranch,
  stopBranch,
  sendBackToChat,
  ownThreadEvents,
} from '../src/lib/sideThreadActions.js';
import { usePresenceStore } from '../src/index.js';
import { toasts, wire } from './memory.js';

const calls: string[] = [];
const store = {
  expectNewTab: (id: string) => void calls.push(`expect ${id}`),
  cancelNewTab: (id: string) => void calls.push(`cancel ${id}`),
};

beforeEach(() => {
  usePresenceStore.setState({ connection: 'connected' });
  wire.reset();
  toasts.reset();
  calls.length = 0;
});

describe('startSideThread', () => {
  it('expects the new tab and sends the request', () => {
    startSideThread(store, 'c1', 3, 'why?', 'b1');
    expect(calls).toEqual(['expect c1']);
    expect(wire.sent[0]).toMatchObject({ type: 'chat.side_request', seq: 3, branchId: 'b1' });
  });

  it('a send that fails says so and stops expecting a tab', () => {
    wire.down = true;
    startSideThread(store, 'c1', 3, 'why?');
    expect(calls).toEqual(['expect c1', 'cancel c1']);
    expect(toasts.errors).toHaveLength(1);
  });
});

describe('branch frames', () => {
  it('send, stop and send back', async () => {
    sendToBranch('c1', 'b1', 'hi');
    stopBranch('c1', 'b1');
    sendBackToChat('c1', 'b1');
    await vi.waitFor(() => expect(wire.sent).toHaveLength(3));
    expect(wire.sent.map((e) => e.type)).toEqual([
      'chat.input',
      'chat.send_back_request',
      'chat.stop_request',
    ]);
  });
});

describe('ownThreadEvents', () => {
  const events = [{ seq: 1 }, { seq: 2 }, { seq: 3 }];
  it('keeps everything without a fork point', () => {
    expect(ownThreadEvents(events, null)).toEqual(events);
  });
  it('keeps what follows the fork point', () => {
    expect(ownThreadEvents(events, 2)).toEqual([{ seq: 3 }]);
  });
});
