// A host that is a release AHEAD of the server (spec/03 § Forward
// compatibility). On 2026-12-06 the Mac host updated before the server it talks
// to, and for 77 seconds the server threw away every `chat.state` it sent — 199
// frames — over one field it did not know yet (`turnStopped`). The server now
// reads like every other reader that can be older than its sender.

import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import type WebSocket from 'ws';
import type { WireEvent } from '@patch/wire';
import { EPOCH, newLink } from './host-link-fixture.js';
import { IngressReader } from '../src/wire-ingress.js';

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: unknown[] = [];
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(): void {
    this.emit('close');
  }
}

const CHAT_STATE = {
  type: 'chat.state',
  chatId: 'c1',
  permissionMode: 'bypassPermissions',
  lastUpdated: 1700000000,
};

/** The link takes each frame in turn, so what it did with one is seen a moment later. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe('a host newer than the server', () => {
  it('has its chat.state taken, with the field the server does not know ignored', async () => {
    const refused: string[] = [];
    const link = newLink({ onRefused: (r) => void refused.push(r.message) });
    const fs = new FakeSocket();
    link.attach(fs as unknown as WebSocket, 'd1', EPOCH);
    const received: WireEvent[] = [];
    link.onEvent((e) => void received.push(e));

    for (let i = 0; i < 3; i++) {
      fs.emit('message', Buffer.from(JSON.stringify({ ...CHAT_STATE, turnStoppedLater: true })));
      await flush();
    }

    expect(received.map((e) => e.type)).toEqual(['chat.state', 'chat.state', 'chat.state']);
    expect(received[0]).not.toHaveProperty('turnStoppedLater');
    expect(refused).toEqual([]);
    void link.close();
  });

  it('skips an event type the server does not know, without a refusal', async () => {
    const refused: string[] = [];
    const link = newLink({ onRefused: (r) => void refused.push(r.message) });
    const fs = new FakeSocket();
    link.attach(fs as unknown as WebSocket, 'd1', EPOCH);
    const received: WireEvent[] = [];
    link.onEvent((e) => void received.push(e));

    fs.emit('message', Buffer.from(JSON.stringify({ type: 'chat.from_the_future', chatId: 'c1' })));

    await flush();

    expect(received).toEqual([]);
    expect(refused).toEqual([]);
    void link.close();
  });

  it('still refuses a frame that is actually wrong, and tells the user once, not per frame', async () => {
    const refused: string[] = [];
    const link = newLink({ onRefused: (r) => void refused.push(r.message) });
    const fs = new FakeSocket();
    link.attach(fs as unknown as WebSocket, 'd1', EPOCH);
    const received: WireEvent[] = [];
    link.onEvent((e) => void received.push(e));

    const broken = JSON.stringify({ ...CHAT_STATE, permissionMode: 42 });
    for (let i = 0; i < 5; i++) fs.emit('message', Buffer.from(broken));
    await flush();

    expect(received).toEqual([]);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatch(/could not be read/);
    void link.close();
  });
});

describe('IngressReader', () => {
  const logs = () => {
    const lines: Array<{ level: string; obj: Record<string, unknown>; msg: string }> = [];
    const at =
      (level: string) =>
      (obj: Record<string, unknown>, msg: string): void => {
        lines.push({ level, obj, msg });
      };
    return { lines, logger: { info: at('info'), warn: at('warn') } as never };
  };

  it('says each kind of drift once per sender, however many frames carry it', () => {
    const { lines, logger } = logs();
    const reader = new IngressReader(logger, { hostId: 'd1' });
    for (let i = 0; i < 4; i++) {
      expect(reader.read(JSON.stringify({ ...CHAT_STATE, extra: 1 }))?.type).toBe('chat.state');
      expect(reader.read(JSON.stringify({ type: 'nope.new', x: 1 }))).toBeNull();
    }
    expect(lines.map((l) => [l.level, l.obj.field ?? l.obj.type])).toEqual([
      ['info', 'chat.state.extra'],
      ['warn', 'nope.new'],
    ]);
  });

  it('says an unknown open-list value once', () => {
    const { lines, logger } = logs();
    const reader = new IngressReader(logger, { surfaceId: 's1' });
    const frame = JSON.stringify({
      type: 'surface.speech_engines',
      stt: [],
      tts: [{ engine: 'future-voice', where: 'cloud', models: ['m'], voices: ['v'] }],
    });
    reader.read(frame);
    reader.read(frame);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.obj.value).toBe('surface.speech_engines.tts.0.engine=future-voice');
  });
});
