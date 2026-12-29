// A message that answers a decision card (spec/09 § `patch_decide`) is a person's: the server refuses it from an
// app's words and from anything but a person's own app, before it goes anywhere, and the sender gets its words back.

import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { chatFrames, type ChatFrameDeps } from '../src/ws/surface-frames/chat.js';

type Input = Extract<WireEvent, { type: 'chat.input' }>;

function deliver(surfaceKind: string, extra: Partial<Input>) {
  const enqueue = vi.fn((_surfaceId: string, _event: Input) => true);
  const sendToSurface = vi.fn();
  const deps = {
    serverQueue: { enqueue },
    connections: { sendToSurface },
    voiceTrustedDevices: () => ['s1'],
  } as unknown as ChatFrameDeps;
  const handler = chatFrames(deps)['chat.input'] as (e: Input, c: unknown, l: unknown) => void;
  const event = {
    type: 'chat.input',
    chatId: 'c1',
    message: 'hi',
    localId: 'l1',
    answers: { decisionId: 'k1' },
    ...extra,
  };
  handler(event as Input, { surfaceId: 's1', surfaceKind, watchedChats: new Set() }, {});
  return { sent: enqueue.mock.calls[0]?.[1], sendToSurface };
}

describe('an answer to a card', () => {
  it('goes from a person’s phone or browser with its card named', () => {
    for (const kind of ['web', 'mobile', 'desktop']) {
      expect(deliver(kind, {}).sent?.answers).toEqual({ decisionId: 'k1' });
    }
  });

  it.each([
    ['an app’s words', 'web', { fromApp: { name: 'x' } as never }],
    ['what an open microphone heard', 'web', { spoken: true as const }],
    ['a screen', 'screen', {}],
    ['a CLI', 'terminal', {}],
  ])('is refused as %s, and the sender is told which message', (_name, kind, extra) => {
    const { sent, sendToSurface } = deliver(kind, extra);
    expect(sent).toBeUndefined();
    expect(sendToSurface).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        rejectedLocalId: 'l1',
        error: expect.objectContaining({ code: 'forbidden' }),
      }),
    );
  });

  it('is no concern of a message that answers nothing, which a screen may still send', () => {
    const { sent } = deliver('screen', { answers: undefined });
    expect(sent?.message).toBe('hi');
  });
});
