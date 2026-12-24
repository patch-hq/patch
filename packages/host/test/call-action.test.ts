import { describe, expect, it, vi } from 'vitest';
import { clipToBase64, runCallAction } from '../src/calls/callAction.js';
import type { AudioServerHandle } from '../src/audio/server.js';

const deps = (audio: Partial<AudioServerHandle> | undefined, ended = true) => ({
  chatVoice: { endCall: vi.fn(async () => ended) },
  audioServer: () => audio as AudioServerHandle | undefined,
});

describe('acting on the call this host runs', () => {
  it('a clip arrives sample for sample as it was sent', async () => {
    const playClip = vi.fn(async (_chatId: string, _pcm: Int16Array) => 'played' as const);
    const pcm = new Int16Array([0, 1, -1, 32767, -32768]).subarray(1);
    const action = { kind: 'play' as const, pcm24: clipToBase64(pcm) };
    expect(await runCallAction({ targetChatId: 'c1', action }, deps({ playClip }))).toBe('played');
    expect([...playClip.mock.calls[0]![1]]).toEqual([...pcm]);
  });

  it('says there is no call when this host runs none', async () => {
    const none = deps(undefined, false);
    for (const action of [
      { kind: 'play' as const, pcm24: '' },
      { kind: 'say' as const, text: 'hi' },
      { kind: 'end' as const },
    ]) {
      expect(await runCallAction({ targetChatId: 'c1', action }, none)).toBe('no_call');
    }
  });

  it('ends with the goodbye, and speaks a line into the open call', async () => {
    const d = deps({ interruptOpenCall: () => true });
    const end = { kind: 'end' as const, goodbye: 'Bye' };
    expect(await runCallAction({ targetChatId: 'c1', action: end }, d)).toBe('ended');
    expect(d.chatVoice.endCall).toHaveBeenCalledWith('c1', 'Bye');
    const say = { kind: 'say' as const, text: 'hi' };
    expect(await runCallAction({ targetChatId: 'c1', action: say }, d)).toBe('said');
  });
});
