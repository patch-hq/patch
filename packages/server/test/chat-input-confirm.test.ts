// A person's message is confirmed to the surface that sent it once the server holds it, and refused by name when it cannot.
import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { chatFrames, type ChatFrameDeps } from '../src/ws/surface-frames/chat.js';

type Input = Extract<WireEvent, { type: 'chat.input' }>;

function send(opts: {
  enqueue?: () => boolean;
  hostSend?: () => boolean;
  extra?: Record<string, unknown>;
  surfaceKind?: string;
}) {
  const ack = vi.fn();
  const hostSend = vi.fn(opts.hostSend ?? (() => true));
  const sendToSurface = vi.fn();
  const deps = {
    hostLink: { send: hostSend, hostId: () => 'h1' },
    onUserInput: vi.fn(async () => {}),
    serverQueue: { enqueue: opts.enqueue ?? (() => false), ack },
    connections: { sendToSurface },
    voiceTrustedDevices: () => [],
  } as unknown as ChatFrameDeps;
  const handler = chatFrames(deps)['chat.input'] as (e: Input, c: unknown, l: unknown) => unknown;
  const event = {
    type: 'chat.input',
    chatId: 'c1',
    message: 'hi',
    localId: 'L1',
    ...opts.extra,
  } as Input;
  const verdict = handler(
    event,
    { surfaceId: 's1', surfaceKind: opts.surfaceKind, watchedChats: new Set<string>() },
    { error: vi.fn() },
  );
  return {
    verdict,
    ack,
    hostSend,
    sendToSurface,
    onUserInput: deps.onUserInput as ReturnType<typeof vi.fn>,
  };
}

describe('confirming a message', () => {
  it('leaves the acknowledgement of one the queue holds to the queue', () => {
    const { ack, hostSend } = send({ enqueue: () => true });
    expect(hostSend).not.toHaveBeenCalled();
    expect(ack).not.toHaveBeenCalled();
  });

  it('acknowledges one that went to the host on the inbox, once it is on disk', () => {
    const { ack, hostSend } = send({});
    expect(hostSend).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledWith('s1', expect.objectContaining({ localId: 'L1' }));
  });

  it('does not acknowledge one the host link did not take', () => {
    const { ack, onUserInput } = send({ hostSend: () => false });
    expect(ack).not.toHaveBeenCalled();
    expect(onUserInput).not.toHaveBeenCalled();
  });

  it('refuses by name one the inbox could not write, and acknowledges nothing', () => {
    const { ack, sendToSurface } = send({
      hostSend: () => {
        throw new Error('disk full');
      },
    });
    expect(ack).not.toHaveBeenCalled();
    expect(sendToSurface).toHaveBeenCalledWith('s1', {
      type: 'chat.error',
      chatId: 'c1',
      error: expect.objectContaining({ code: 'input_not_saved' }),
      rejectedLocalId: 'L1',
    });
  });

  it('refuses by name one the queue could not write, and does not send it on', () => {
    const { ack, hostSend, sendToSurface } = send({
      enqueue: () => {
        throw new Error('the queue file could not be written');
      },
    });
    expect(hostSend).not.toHaveBeenCalled();
    expect(ack).not.toHaveBeenCalled();
    expect(sendToSurface).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        rejectedLocalId: 'L1',
        error: expect.objectContaining({ code: 'input_not_saved' }),
      }),
    );
  });

  it('answers one sent as a change done only when it was taken, so its sender keeps the rest', () => {
    const unwritable = (): never => {
      throw new Error('disk full');
    };
    expect(send({}).verdict).toBeUndefined();
    expect(send({ enqueue: () => true }).verdict).toBeUndefined();
    expect(send({ hostSend: () => false }).verdict).toBe('later');
    expect(send({ hostSend: unwritable }).verdict).toBe('later');
    expect(send({ enqueue: unwritable }).verdict).toBe('later');
  });

  it('refuses by name words overheard by a screen that is not trusted', () => {
    const { ack, hostSend, sendToSurface } = send({
      extra: { spoken: true },
      surfaceKind: 'screen',
    });
    expect(hostSend).not.toHaveBeenCalled();
    expect(ack).not.toHaveBeenCalled();
    expect(sendToSurface).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        rejectedLocalId: 'L1',
        error: expect.objectContaining({ code: 'speaker_not_trusted' }),
      }),
    );
  });
});
