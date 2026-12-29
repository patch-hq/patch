// Who decides about what an agent asks of a call: one of this host and the server, never both.

import { describe, expect, it, vi } from 'vitest';
import type { CallAction } from '../src/calls/callAction.js';
import { createAskOfCall } from '../src/calls/askOfCall.js';

const SAY: CallAction = { kind: 'say', text: 'hello' };
const END: CallAction = { kind: 'end' };

/** `me` started `child`; `stranger` is unrelated. The user's one call is on this host when `open`. */
function setup(open: boolean) {
  const chats = new Map<string, object>([
    ['me', { chatId: 'me' }],
    ['child', { chatId: 'child', spawnedByChatId: 'me' }],
    ['stranger', { chatId: 'stranger' }],
    ['helper', { chatId: 'helper', subagent: { parentChatId: 'me' } }],
  ]);
  const here = { endCall: vi.fn(async () => open), interruptOpenCall: vi.fn(() => open) };
  const viaServer = vi.fn(async (_req: object, _asking: object) => 'no_call');
  const ask = createAskOfCall({
    daemon: { chatState: chats } as never,
    chatVoice: here as never,
    audioServer: () => here as never,
    callActionViaServer: viaServer as never,
  });
  return { ask, here, viaServer };
}

describe('what an agent asks of a call', () => {
  it.each([SAY, END])(
    'goes straight to the server for an unrelated chat, a call here or not: $kind',
    async (action) => {
      const t = setup(true);
      const asking = { approvalId: 'a1' };
      await t.ask('me', 'stranger', action, asking);
      expect(t.viaServer).toHaveBeenCalledOnce();
      expect(t.viaServer).toHaveBeenCalledWith(
        { sourceChatId: 'me', targetChatId: 'stranger', action },
        asking,
      );
      expect(t.here.endCall).not.toHaveBeenCalled();
      expect(t.here.interruptOpenCall).not.toHaveBeenCalled();
    },
  );

  it.each(['me', 'child'])(
    'goes to the server for %s too under a restricted turn',
    async (chat) => {
      const t = setup(true);
      const asking = { restricted: true as const };
      for (const action of [SAY, END]) await t.ask('me', chat, action, asking);
      expect(t.viaServer.mock.calls.map(([, sent]) => sent)).toEqual([asking, asking]);
      expect(t.here.endCall).not.toHaveBeenCalled();
      expect(t.here.interruptOpenCall).not.toHaveBeenCalled();
    },
  );

  it('goes to the server for a subagent and the chat it works for, and is done here the other way', async () => {
    const t = setup(true);
    for (const action of [SAY, END]) await t.ask('helper', 'me', action, {});
    expect(t.viaServer).toHaveBeenCalledTimes(2);
    expect(await t.ask('me', 'helper', END, {})).toBe('ended');
    expect(t.viaServer).toHaveBeenCalledTimes(2);
  });

  it.each(['me', 'child'])('is done here for %s when this host runs the call', async (chat) => {
    const t = setup(true);
    expect(await t.ask('me', chat, SAY, {})).toBe('said');
    expect(await t.ask('me', chat, END, {})).toBe('ended');
    expect(t.viaServer).not.toHaveBeenCalled();
  });

  it('looks further for a related chat’s line to say, and nowhere else to end a call that would be here', async () => {
    const t = setup(false);
    expect(await t.ask('me', 'child', END, {})).toBe('no_call');
    expect(t.viaServer).not.toHaveBeenCalled();
    await t.ask('me', 'child', SAY, {});
    expect(t.viaServer).toHaveBeenCalledOnce();
  });
});
