// A screen's one-way call sends what its open microphone heard. Anyone in earshot can be heard by
// it and anyone passing can press Send, so a screen that does not trust everyone sends nothing
// (spec/16 § Who is speaking).

import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { chatFrames, type ChatFrameDeps } from '../src/ws/surface-frames/chat.js';

type Input = Extract<WireEvent, { type: 'chat.input' }>;

function deliver(surfaceKind: string, trusted: string[], extra: Partial<Input>) {
  const enqueue = vi.fn((_surfaceId: string, _event: Input) => true);
  const sendToSurface = vi.fn();
  const deps = {
    serverQueue: { enqueue },
    connections: { sendToSurface },
    voiceTrustedDevices: () => trusted,
  } as unknown as ChatFrameDeps;
  const handler = chatFrames(deps)['chat.input'] as (e: Input, c: unknown, l: unknown) => void;
  const event = { type: 'chat.input', chatId: 'c1', message: 'hi', localId: 'l1', ...extra };
  handler(event as Input, { surfaceId: 's1', surfaceKind, watchedChats: new Set() }, {});
  return { sent: enqueue.mock.calls[0]?.[1], sendToSurface };
}

describe('words heard by an open microphone', () => {
  it('are refused from a screen that does not trust everyone, and the screen is told', () => {
    const { sent, sendToSurface } = deliver('screen', ['another'], { spoken: true });
    expect(sent).toBeUndefined();
    expect(sendToSurface).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ error: expect.objectContaining({ code: 'speaker_not_trusted' }) }),
    );
  });

  it('go from a trusted screen, saying how the speaker was judged', () => {
    const { sent } = deliver('screen', ['s1'], { spoken: true });
    expect(sent?.source).toEqual({
      kind: 'voice-app',
      surfaceKind: 'web',
      speaker: { role: 'owner', by: 'trusted-device' },
    });
    expect(sent).not.toHaveProperty('spoken');
  });

  it('are refused from an untrusted screen that does not say they were spoken', () => {
    const { sent, sendToSurface } = deliver('screen', [], {});
    expect(sent).toBeUndefined();
    expect(sendToSurface).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ error: expect.objectContaining({ code: 'speaker_not_trusted' }) }),
    );
  });

  it('leave a message a person pressed send on as it was', () => {
    const { sent } = deliver('screen', ['s1'], {});
    expect(sent?.source).toBeUndefined();
    expect(sent?.message).toBe('hi');
  });
});
