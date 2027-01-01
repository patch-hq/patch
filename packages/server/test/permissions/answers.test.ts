// An answer that widens a setting needs the device's check whatever the request is, a host's own request included.

import { describe, expect, it, vi } from 'vitest';
import type { ChatPermissionResponseEvent } from '@patch/wire';
import type { Level } from '@patch/wire/access';
import { sensitiveAnswers } from '../../src/permissions/answers.js';

const HOST_REQUEST = 'host-own-1';

const rig = (required: boolean) => {
  const verify = vi.fn(async () => 'ok' as const);
  const answers = sensitiveAnswers({
    approvals: { has: () => false } as never,
    levels: {} as never,
    effects: {} as never,
    personsApp: (surfaceId) => ({ surfaceId }) as never,
    gate: { required: () => required, verify } as never,
    log: { info: vi.fn() },
  });
  const answer = (over: Partial<ChatPermissionResponseEvent>, unproved = false) =>
    answers(
      {
        type: 'chat.permission_response',
        chatId: 'c1',
        requestId: HOST_REQUEST,
        approve: true,
        decision: 'approve',
        ...over,
      } as ChatPermissionResponseEvent,
      { surfaceId: 'phone', unproved },
    );
  return { answer, verify };
};

describe("an answer to a host's own request", () => {
  it.each(['all-agents', 'job'] as const)(
    'at level %s is checked, and bound to that level',
    async (level) => {
      const { answer, verify } = rig(true);
      expect(await answer({ level })).toBe('pass');
      expect(verify).toHaveBeenCalledWith(
        'phone',
        { for: 'answer', value: expect.objectContaining({ approvalId: HOST_REQUEST, level }) },
        undefined,
      );
    },
  );

  it.each(['all-agents', 'job'] as const)(
    'at level %s is refused when the check fails',
    async (level) => {
      const { answer, verify } = rig(true);
      verify.mockResolvedValueOnce({ error: 'check_required' } as never);
      expect(await answer({ level })).toMatchObject({ refused: expect.any(String) });
    },
  );

  it('at level all-agents is refused from an app that has not proved its device', async () => {
    const { answer, verify } = rig(true);
    expect(await answer({ level: 'all-agents' }, true)).toMatchObject({
      refused: expect.any(String),
    });
    expect(verify).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<ChatPermissionResponseEvent>]>([
    ['once', {}],
    ['for the chat', { level: 'chat' as Level }],
    ['denied, whatever the level', { approve: false, decision: 'deny', level: 'all-agents' }],
  ])('%s needs no check', async (_, over) => {
    const { answer, verify } = rig(true);
    expect(await answer(over)).toBe('pass');
    expect(verify).not.toHaveBeenCalled();
  });

  it('is not checked when no device check is set up', async () => {
    const { answer, verify } = rig(false);
    expect(await answer({ level: 'job' })).toBe('pass');
    expect(verify).not.toHaveBeenCalled();
  });
});
