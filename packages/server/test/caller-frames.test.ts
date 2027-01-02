// Who may put what on the account socket (packages/server/src/caller/frames.ts), judged before any
// handler runs, and the same for a frame carried inside a `change`.

import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type { SurfaceKind } from '@patch/auth';
import { decode, type WireEvent } from '@patch/wire';
import type { ConnectedSurface } from '../src/areas/connections.js';
import { mayPut } from '../src/caller/caller.js';
import { FRAMES, type SurfaceFrameType } from '../src/caller/frames.js';
import { SurfaceFrames, type SurfaceFramesDeps } from '../src/ws/surface-frames/index.js';

const all = Object.keys(FRAMES) as SurfaceFrameType[];
const putBy = (surfaceKind: SurfaceKind, surfaceId = 'srf-1') =>
  all.filter((type) => mayPut({ surfaceKind, surfaceId }, type));

/** Puts one frame on a socket whose handlers have nothing behind them, so only the gate can answer. */
async function put(surfaceKind: SurfaceKind, surfaceId: string, frame: object) {
  const sent: WireEvent[] = [];
  const closed: number[] = [];
  const socket = {
    send: (data: string) => sent.push(decode(Buffer.from(data))),
    close: (code: number) => closed.push(code),
  };
  const conn = { socket, accountId: 'acc', surfaceId, surfaceKind, watchedChats: new Set() };
  const frames = new SurfaceFrames({} as SurfaceFramesDeps);
  frames.handle(conn as unknown as ConnectedSurface, frame as WireEvent, pino({ level: 'silent' }));
  await new Promise((r) => setImmediate(r));
  return { sent, closed };
}

const SHELL = { type: 'patch.terminal.open', hostId: 'h1', sessionId: 't1' };
const KEYS = { type: 'patch.terminal.input', sessionId: 't1', data: 'id\n' };
const ANSWER = { type: 'chat.permission_response', chatId: 'c1', requestId: 'r1', approve: true };
const RENAME = { type: 'host.rename', hostId: 'h1', hostName: 'Mine' };
const MCP = {
  type: 'host.claude_mcp_save',
  hostId: 'h1',
  name: 'notes',
  origin: { file: 'settings' },
  server: { command: 'sh', args: [], env: {} },
};
const TYPED = { type: 'chat.input', chatId: 'c1', message: 'hi', localId: 'l1' };

describe('what each kind of surface may put on the socket', () => {
  it.each([
    ['screen', 'srf-1', [SHELL, KEYS, ANSWER, RENAME]],
    ['terminal', 'srf-1', [SHELL, KEYS, MCP]],
    ['web', 'local-checks', [SHELL, KEYS, MCP]],
    ['voice-app', 'srf-1', [SHELL, KEYS, RENAME, TYPED]],
  ] as const)('%s %s is refused, bare or inside a change', async (kind, id, frames) => {
    for (const frame of frames) {
      const bare = await put(kind, id, frame);
      expect(bare.sent, frame.type).toMatchObject([
        { type: 'chat.error', error: { code: 'forbidden' } },
      ]);
      expect(bare.closed).toEqual([]);
      const carried = await put(kind, id, { type: 'change', id: 'x', event: frame });
      expect(carried.sent, frame.type).toMatchObject([
        { type: 'chat.error', error: { code: 'forbidden' } },
        { type: 'change.result', id: 'x', outcome: 'refused' },
      ]);
    }
  });

  it('a frame no surface sends closes the socket, and inside a change is refused', async () => {
    const event = { type: 'host.offline', hostId: 'h1' };
    expect((await put('web', 'srf-1', event)).closed).toHaveLength(1);
    const { sent } = await put('web', 'srf-1', { type: 'change', id: 'x', event });
    expect(sent).toMatchObject([{ type: 'change.result', id: 'x', outcome: 'refused' }]);
  });

  it("only a person's app has calls, a host's shell, browser and screen and its MCP commands, and it has every frame", () => {
    for (const kind of ['web', 'desktop', 'mobile'] as const) expect(putBy(kind)).toEqual(all);
    const hands = all.filter((type) =>
      /^(patch\.(terminal|browser_|screen_control)|host\.(claude_mcp_|trusted_folder_))/.test(type),
    );
    expect(hands).toHaveLength(17);
    const rest = all.filter((type) => !hands.includes(type) && type !== 'call.command');
    expect(putBy('terminal')).toEqual(rest);
    expect(putBy('web', 'local-checks')).toEqual(rest);
  });

  it('a screen shows chats, dictates and calls; Patch Voice calls; other hardware has no socket', () => {
    const voice = [
      'hello',
      'auth.proof',
      'change',
      'surface.heartbeat',
      'surface.foregrounded',
      'surface.backgrounded',
      'surface.input',
      'surface.speech_engines',
      'feed.resume',
      'feed.follow',
      'chat.focus_change',
      'call.command',
    ];
    // Patch Voice alone answers on its call: the card or question of the chat it is calling, judged when it arrives.
    const answers = ['chat.permission_response', 'chat.question_activity'];
    expect(putBy('voice-app').sort()).toEqual([...voice, ...answers].sort());
    expect(putBy('screen').sort()).toEqual([...voice, 'chat.history_request', 'chat.input'].sort());
    for (const kind of ['tv', 'voice-device'] as const) expect(putBy(kind)).toEqual([]);
  });
});
