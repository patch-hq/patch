// Who may answer a request the host holds, and what needs the device's check: an agent's own tool may be allowed once
// from a terminal, everything else is a person's app's, and what widens a setting is checked whatever the request is.

import { describe, expect, it, vi } from 'vitest';
import type { ChatPermissionResponseEvent } from '@patch/wire';
import type { Level, RequestId } from '@patch/wire/access';
import { sensitiveAnswers } from '../../src/permissions/answers.js';

const HOST_REQUEST = 'host-own-1';

const rig = (required: boolean, shown?: RequestId) => {
  const verify = vi.fn(async () => 'ok' as const);
  const answers = sensitiveAnswers({
    approvals: { has: () => false } as never,
    levels: {} as never,
    effects: {} as never,
    personsApp: (surfaceId) => (surfaceId === 'phone' ? ({ surfaceId } as never) : undefined),
    hostCards: { requestOf: () => shown, knows: () => shown !== undefined },
    gate: { required: () => required, verify } as never,
    log: { info: vi.fn() },
  });
  const answer = (
    over: Partial<ChatPermissionResponseEvent>,
    unproved = false,
    surfaceId = 'phone',
  ) =>
    answers(
      {
        type: 'chat.permission_response',
        chatId: 'c1',
        requestId: HOST_REQUEST,
        approve: true,
        decision: 'approve',
        ...over,
      } as ChatPermissionResponseEvent,
      { surfaceId, unproved },
    );
  return { answer, verify };
};

describe("an answer to a host's own request", () => {
  it.each(['all-agents', 'job'] as const)(
    'at level %s is checked, and bound to that level',
    async (level) => {
      const { answer, verify } = rig(true, 'command.run');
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
      const { answer, verify } = rig(true, 'command.run');
      verify.mockResolvedValueOnce({ error: 'check_required' } as never);
      expect(await answer({ level })).toMatchObject({ refused: expect.any(String) });
    },
  );

  it('at level all-agents is refused from an app that has not proved its device', async () => {
    const { answer, verify } = rig(true, 'command.run');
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
    const { answer, verify } = rig(true, 'command.run');
    expect(await answer(over)).toBe('pass');
    expect(verify).not.toHaveBeenCalled();
  });

  it('is not checked when no device check is set up', async () => {
    const { answer, verify } = rig(false, 'command.run');
    expect(await answer({ level: 'job' })).toBe('pass');
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('who may answer a request the host holds', () => {
  it.each<RequestId>(['command.run', 'edit.file', 'web.open', 'tool.use', 'plan.start'])(
    'a terminal may allow %s once, and deny it',
    async (kind) => {
      const { answer } = rig(true, kind);
      expect(await answer({}, false, 'terminal')).toBe('pass');
      expect(await answer({ approve: false, decision: 'deny' }, false, 'terminal')).toBe('pass');
    },
  );

  it.each<[string, RequestId | undefined, Partial<ChatPermissionResponseEvent>]>([
    ['trusting a folder', 'folder.trust', {}],
    ['using the screen', 'screen.use', {}],
    ['a request the server has not been shown', undefined, {}],
    ['a tool at the chat level', 'command.run', { level: 'chat' as Level }],
  ])('a terminal may not allow %s', async (_, kind, over) => {
    const { answer, verify } = rig(true, kind);
    expect(await answer(over, false, 'terminal')).toMatchObject({ refused: expect.any(String) });
    expect(verify).not.toHaveBeenCalled();
  });

  it.each<RequestId>(['folder.trust', 'screen.use'])(
    'a person’s app allows %s once, with the check while it is required',
    async (kind) => {
      const { answer, verify } = rig(true, kind);
      expect(await answer({})).toBe('pass');
      expect(verify).toHaveBeenCalled();
    },
  );

  it('a person’s app that has not proved itself may not allow trusting a folder', async () => {
    const { answer } = rig(false, 'folder.trust');
    expect(await answer({}, true)).toMatchObject({ refused: expect.any(String) });
  });
});
