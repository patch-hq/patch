// lib/callDecline.ts — a ring declined with no JS running is sent over REST
// by a background task (spec/15 § Incoming call).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const registered = vi.hoisted(
  () => new Map<string, () => (data: { callId?: string }) => Promise<void>>(),
);
vi.mock('react-native', () => ({
  AppRegistry: {
    registerHeadlessTask: (
      key: string,
      provider: () => (data: { callId?: string }) => Promise<void>,
    ) => registered.set(key, provider),
  },
}));

const callCommand = vi.fn(async () => ({ type: 'call.ack', requestId: 'r' }));
vi.mock('../src/api/rest', () => ({ api: { callCommand } }));

beforeEach(() => vi.clearAllMocks());

describe('callDecline', () => {
  it('sends an end for the ringing call', async () => {
    const { sendDecline } = await import('../src/lib/callDecline');
    await sendDecline('c1');
    expect(callCommand).toHaveBeenCalledWith(
      expect.objectContaining({ op: 'end', callId: 'c1', requestId: expect.any(String) }),
    );
  });

  it('a task with no call is an error', async () => {
    const { sendDecline } = await import('../src/lib/callDecline');
    await expect(sendDecline(undefined)).rejects.toThrow(/callId/);
    expect(callCommand).not.toHaveBeenCalled();
  });

  it('registers the background task under the name the native side starts, sending the decline', async () => {
    const { defineCallDeclineTask, CALL_DECLINE_TASK } = await import('../src/lib/callDecline');
    defineCallDeclineTask();
    expect(CALL_DECLINE_TASK).toBe('PatchCallDecline');
    await registered.get('PatchCallDecline')!()({ callId: 'c2' });
    expect(callCommand).toHaveBeenCalledWith(expect.objectContaining({ op: 'end', callId: 'c2' }));
  });
});
