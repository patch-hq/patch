// What a `voice-app` credential is shown and may do beyond the allowlist
// (spec/07 § Voice-only app → What its credential can do): it follows only the
// chat of a call it holds, its direct-call routes work only inside its own call,
// its socket carries only the events it needs, and its reads are trimmed.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { VOICE_APP_FORBIDDEN, WIRE_PROTOCOL_VERSION, type CallRecord } from '@patch/wire';
import { buildAll, type BuiltApp } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { SurfaceCalls } from '../src/voice/surface-calls.js';
import { feedFrames, refollowVoiceApp } from '../src/ws/surface-frames/feed.js';
import { surfaceFrames } from '../src/ws/surface-frames/surface.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const account = generateUserKeypair(() => new Uint8Array(32).fill(71));
const device = generateUserKeypair(() => new Uint8Array(32).fill(72));

const record = (over: Partial<CallRecord> = {}): CallRecord => ({
  callId: 'call-1',
  kind: 'direct',
  chatId: 'called',
  state: 'live',
  surfaceId: 'voice-1',
  surfaceKind: 'voice-app',
  sessionId: null,
  startedAt: 5,
  rev: 1,
  ...over,
});

describe('voice-app scope', () => {
  let dir: string;
  let registry: Registry;
  let hostLink: InProcessHostLink;
  let built: BuiltApp;
  let voice: string;
  let phone: string;
  let listening: AddressInfo | null = null;

  const mint = (surfaceId: string, surfaceKind: 'voice-app' | 'mobile'): Promise<string> =>
    mintSurfaceCredential({
      userPrivateKey: account.privateKey,
      surfaceId,
      surfaceKind,
      label: surfaceId,
      surfacePubkey: device.publicKey,
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-voice-scope-'));
    registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: account });
    registry.upsertSurface({
      surfaceId: 'voice-1',
      surfaceKind: 'voice-app',
      label: 'v',
      issuedAt: 1,
    });
    registry.upsertSurface({
      surfaceId: 'phone-1',
      surfaceKind: 'mobile',
      label: 'p',
      issuedAt: 1,
    });
    hostLink = new InProcessHostLink();
    built = await buildAll({
      logger: false,
      registry,
      hostLink,
      internalToken: 'voice-scope-secret-0123456789',
    });
    listening = null;
    voice = await mint('voice-1', 'voice-app');
    phone = await mint('phone-1', 'mobile');
    for (const chatId of ['called', 'other']) {
      await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId, folder: '/work/proj' });
      await hostLink.emit({
        type: 'chat.state',
        chatId,
        hostId: 'd1',
        folder: '/work/proj',
        name: `Name of ${chatId}`,
        status: 'active',
        permissionMode: 'auto',
        lastUpdated: 100,
        lastMessagePreview: `secret preview of ${chatId}`,
        preview: `first words of ${chatId}`,
        statusSummary: `private summary of ${chatId}`,
        reminder: 'private reminder',
        chatStatus: { state: 'idle', since: 1, message: 'private status message' },
      });
    }
  });
  afterEach(async () => {
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = (token: string, method: 'GET' | 'POST', url: string, payload?: object) =>
    built.app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload ? { payload } : {}),
    });

  describe('direct-call routes', () => {
    const inputs = () => hostLink.sent.filter((f) => f.event.type === 'chat.input');
    const forbidden = (res: { statusCode: number; json(): unknown }) => {
      expect(res.statusCode, JSON.stringify(res.json())).toBe(403);
      expect(res.json()).toEqual(VOICE_APP_FORBIDDEN);
    };
    const end = {
      chatId: 'called',
      callId: 'call-1',
      startedAt: 1,
      usage: {
        stt: { engine: 'groq', model: 'm', utteranceSeconds: [] },
        tts: { engine: 'openai', model: 'm', requests: 0, characters: 0 },
      },
    };

    it('refuses a turn, reading, timing, end, transcribe and speak without a started call', async () => {
      forbidden(
        await call(voice, 'POST', '/api/voice/direct/turn', { chatId: 'called', text: 'hi' }),
      );
      forbidden(
        await call(voice, 'POST', '/api/voice/direct/reading', {
          chatId: 'called',
          callId: 'call-1',
          seq: 0,
          offset: 0,
        }),
      );
      forbidden(
        await call(voice, 'POST', '/api/voice/direct/timing', {
          chatId: 'called',
          callId: 'call-1',
          lines: [{ at: 1, line: 'x' }],
        }),
      );
      forbidden(await call(voice, 'POST', '/api/voice/direct/end', end));
      forbidden(
        await call(voice, 'POST', '/api/voice/direct/transcribe', {
          chatId: 'called',
          engine: 'groq',
          audioBase64: 'AAAA',
        }),
      );
      forbidden(
        await call(voice, 'POST', '/api/voice/direct/speak', {
          chatId: 'called',
          engine: 'openai',
          model: 'm',
          voice: 'v',
          sound: {},
          text: 'hi',
        }),
      );
      expect(inputs()).toEqual([]);
    });

    it('works inside a started call, for that chat and callId only', async () => {
      expect(
        (
          await call(voice, 'POST', '/api/voice/direct/start', {
            chatId: 'called',
            callId: 'call-1',
          })
        ).statusCode,
      ).toBe(200);
      const turn = await call(voice, 'POST', '/api/voice/direct/turn', {
        chatId: 'called',
        text: 'hello',
      });
      expect(turn.statusCode).toBe(200);
      // Tagged as the phone's, since a new value would need a protocol bump.
      expect(inputs().at(-1)!.event).toMatchObject({
        chatId: 'called',
        message: 'hello',
        source: { kind: 'voice-app', surfaceKind: 'mobile' },
      });
      expect(
        (
          await call(voice, 'POST', '/api/voice/direct/reading', {
            chatId: 'called',
            callId: 'call-1',
            seq: 0,
            offset: 0,
          })
        ).statusCode,
      ).toBe(200);
      // Another chat, and another call's id, are not this call.
      forbidden(
        await call(voice, 'POST', '/api/voice/direct/turn', { chatId: 'other', text: 'hello' }),
      );
      forbidden(
        await call(voice, 'POST', '/api/voice/direct/reading', {
          chatId: 'called',
          callId: 'call-2',
          seq: 0,
          offset: 0,
        }),
      );
      expect((await call(voice, 'POST', '/api/voice/direct/end', end)).statusCode).toBe(200);
      // Ended: no more.
      forbidden(
        await call(voice, 'POST', '/api/voice/direct/turn', { chatId: 'called', text: 'again' }),
      );
      forbidden(await call(voice, 'POST', '/api/voice/direct/end', end));
    });

    it('does not hold the phone, or accept another surface as the caller', async () => {
      expect(
        (await call(phone, 'POST', '/api/voice/direct/turn', { chatId: 'called', text: 'hi' }))
          .statusCode,
      ).toBe(200);
      expect(
        (await call(phone, 'POST', '/api/voice/direct/start', { chatId: 'called', callId: 'c' }))
          .statusCode,
      ).toBe(200);
      // The phone's start is not the voice app's call.
      forbidden(
        await call(voice, 'POST', '/api/voice/direct/turn', { chatId: 'called', text: 'hi' }),
      );
    });

    it('takes a call the host holds on the surface, which also follows a move to another chat', async () => {
      await hostLink.emit({ type: 'call.record', record: record({ chatId: 'other' }) });
      expect(
        (await call(voice, 'POST', '/api/voice/direct/turn', { chatId: 'other', text: 'moved' }))
          .statusCode,
      ).toBe(200);
      await hostLink.emit({
        type: 'call.record',
        record: record({ chatId: 'other', state: 'ended', rev: 2 }),
      });
      forbidden(
        await call(voice, 'POST', '/api/voice/direct/turn', { chatId: 'other', text: 'late' }),
      );
    });

    it('takes what was sent before the app heard its call had moved, and then its end', async () => {
      await call(voice, 'POST', '/api/voice/direct/start', { chatId: 'called', callId: 'call-1' });
      const moved = { callId: 'call-1', kind: 'direct' as const, chatId: 'other' };
      await hostLink.emit({ type: 'call.record', record: record(moved) });
      const turn = { chatId: 'called', text: 'said as it moved' };
      expect((await call(voice, 'POST', '/api/voice/direct/turn', turn)).statusCode).toBe(200);
      expect(inputs().at(-1)!.event).toMatchObject({ message: 'said as it moved' });
      await hostLink.emit({
        type: 'call.record',
        record: record({ ...moved, state: 'ended', rev: 9 }),
      });
      expect((await call(voice, 'POST', '/api/voice/direct/end', end)).statusCode).toBe(200);
      expect(
        hostLink.sent.filter((f) => f.event.type === 'patch.voice.direct_call_end'),
      ).toHaveLength(1);
      // Ended: it holds neither chat.
      for (const chatId of ['called', 'other']) {
        forbidden(await call(voice, 'POST', '/api/voice/direct/turn', { chatId, text: 'late' }));
      }
    });

    it('lets a call go once it has been quiet for a day', () => {
      let now = 1000;
      const calls = new SurfaceCalls({ now: () => now });
      calls.startDirect('s', 'c', 'x');
      now += 23 * 3600_000;
      expect(calls.holdsDirect('s', 'c', 'x')).toBe(true);
      now += 23 * 3600_000; // renewed by the request above
      expect(calls.holdsDirect('s', 'c', 'x')).toBe(true);
      now += 25 * 3600_000;
      expect(calls.holdsDirect('s', 'c', 'x')).toBe(false);
    });
  });

  describe('following', () => {
    const fakeConn = (kind: 'voice-app' | 'mobile') =>
      ({
        surfaceId: 'voice-1',
        surfaceKind: kind,
        watchedChats: new Set<string>(),
        socket: { send: vi.fn() },
      }) as never as import('../src/areas/connections.js').ConnectedSurface;
    const log = { warn: vi.fn() } as never;

    function setup(held: string[]) {
      const follow = vi.fn();
      const deps = {
        roster: {
          feedPosition: async () => 1,
          changedSince: async () => [],
        },
        chatState: { open: async () => undefined, stateEventFor: () => undefined },
        history: { watch: vi.fn(), follow },
        surfaceCalls: { chatsHeldBy: () => new Set(held) },
      };
      return { deps, follow, table: feedFrames(deps as never) };
    }
    const ask = (...ids: string[]) => ({
      type: 'feed.follow' as const,
      follow: ids.map((chatId) => ({ chatId, after: -1 })),
    });

    it('keeps only the chat of a call it holds, for follow and resume, and logs the rest', async () => {
      const { table, follow } = setup(['called']);
      const conn = fakeConn('voice-app');
      table['feed.follow']!(ask('other', 'called'), conn, log);
      expect([...conn.followedChats!]).toEqual(['called']);
      expect(follow).toHaveBeenLastCalledWith(conn, [{ chatId: 'called', after: -1 }]);
      expect((log as unknown as { warn: ReturnType<typeof vi.fn> }).warn).toHaveBeenCalledWith(
        expect.objectContaining({ chatIds: ['other'] }),
        expect.stringContaining('voice-only app refused'),
      );
      const conn2 = fakeConn('voice-app');
      await table['feed.resume']!({ type: 'feed.resume', follow: ask('other').follow }, conn2, log);
      expect([...conn2.followedChats!]).toEqual([]);
    });

    it('follows nothing for a chat with no call, and takes it up when the call appears', () => {
      let held: string[] = [];
      const { deps, follow, table } = setup([]);
      (deps.surfaceCalls as { chatsHeldBy: () => Set<string> }).chatsHeldBy = () => new Set(held);
      const conn = fakeConn('voice-app');
      table['feed.follow']!(ask('called'), conn, log);
      expect([...conn.followedChats!]).toEqual([]);
      held = ['called'];
      refollowVoiceApp(deps as never, conn);
      expect([...conn.followedChats!]).toEqual(['called']);
      expect(follow).toHaveBeenLastCalledWith(conn, [{ chatId: 'called', after: -1 }]);
    });

    it('stops following a chat once its call there is over', () => {
      let held = ['called'];
      const { deps, table } = setup([]);
      (deps.surfaceCalls as { chatsHeldBy: () => Set<string> }).chatsHeldBy = () => new Set(held);
      const conn = fakeConn('voice-app');
      table['feed.follow']!(ask('called'), conn, log);
      held = [];
      refollowVoiceApp(deps as never, conn);
      expect([...conn.followedChats!]).toEqual([]);
    });

    it('holds no chat for a voice token alone', async () => {
      const held = built.connections.surfaceCalls;
      const token = await call(voice, 'POST', '/api/voice/token', {
        chatId: 'other',
        role: 'voice-call',
        surfaceKind: 'mobile',
      });
      expect(token.statusCode, token.body).toBe(200);
      expect([...held.chatsHeldBy('voice-1')]).toEqual([]);
    });

    it('leaves every other surface following what it asks', () => {
      const { table } = setup([]);
      const conn = fakeConn('mobile');
      table['feed.follow']!(ask('a', 'b'), conn, log);
      expect([...conn.followedChats!]).toEqual(['a', 'b']);
    });
  });

  describe('surface.input', () => {
    it('takes host-sleep reporting and away only from an app a person drives', () => {
      const onHostSleep = vi.fn();
      const input = vi.fn();
      const table = surfaceFrames({
        logger: {} as never,
        registry: {} as never,
        presence: { heartbeat: vi.fn(), input },
        onHostSleep,
      } as never);
      const frame = {
        type: 'surface.input' as const,
        idleMs: 5,
        scope: 'device' as const,
        machineHostId: 'h1',
        away: 'asleep' as const,
      };
      const conn = (surfaceKind: string) =>
        ({ accountId: 'a', surfaceId: 's', surfaceKind }) as never;
      for (const kind of ['voice-app', 'screen', 'terminal']) {
        table['surface.input']!(frame as never, conn(kind), {} as never);
        expect(onHostSleep, kind).not.toHaveBeenCalled();
        expect(input.mock.lastCall![4], kind).not.toHaveProperty('away');
      }
      table['surface.input']!(frame as never, conn('mobile'), {} as never);
      expect(onHostSleep).toHaveBeenCalledWith('h1', true);
      expect(input.mock.lastCall![4]).toMatchObject({ away: 'asleep' });
    });
  });

  describe('socket', () => {
    async function open(token: string) {
      if (!listening) {
        await built.app.listen({ port: 0, host: '127.0.0.1' });
        listening = built.app.server.address() as AddressInfo;
      }
      const ws = new WebSocket(`ws://127.0.0.1:${listening.port}/ws`);
      const seen: Record<string, unknown>[] = [];
      ws.on('message', (d) => {
        const event = JSON.parse(d.toString()) as Record<string, unknown>;
        seen.push(event);
        if (event['type'] === 'auth.challenge') ws.send(JSON.stringify({ type: 'auth.proof' }));
      });
      await new Promise<void>((r) => ws.once('open', () => r()));
      ws.send(
        JSON.stringify({
          type: 'hello',
          clientType: 'surface-mobile',
          clientVersion: '0',
          auth: token,
          protocol: WIRE_PROTOCOL_VERSION,
          deviceId: `d-${token.slice(-6)}`,
          deviceName: 'Pixel',
        }),
      );
      const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 80));
      await settle();
      return { ws, seen, settle, types: () => seen.map((e) => e['type']) };
    }

    it('is told chat state and call events, and not composer drafts, tasks or delegate entries', async () => {
      const v = await open(voice);
      const p = await open(phone);
      try {
        // The greeting: a phone gets the stores; Patch Voice does not.
        expect(v.types()).toContain('auth.ok');
        expect(v.types()).toContain('call.set');
        expect(p.types()).toContain('tasks.state');
        for (const type of [
          'tasks.state',
          'composer_draft.attachments_list',
          'new_chat_draft.list',
          'timers.changed',
          'cards.changed',
          'settings.changed',
        ]) {
          expect(v.types(), type).not.toContain(type);
        }
        v.seen.length = 0;
        p.seen.length = 0;

        built.connections.sendToAll({
          type: 'composer_draft.list',
          drafts: [{ chatId: 'other', text: 'secret draft', updatedAt: 1 }],
        });
        built.connections.sendToAll({ type: 'tasks.state', areas: [], tasks: [] });
        await hostLink.emit({
          type: 'chat.message',
          chatId: 'other',
          role: 'user',
          content: 'private words',
          seq: 1,
        });
        await hostLink.emit({
          type: 'call.record',
          record: record({ message: 'private reason to call' } as never),
        });
        built.connections.sendToAll({ type: 'host.online', hostId: 'd1' });
        await v.settle();
        expect(v.types()).not.toContain('composer_draft.list');
        expect(v.types()).not.toContain('tasks.state');
        expect(JSON.stringify(v.seen)).not.toContain('private words');
        expect(JSON.stringify(v.seen)).not.toContain('secret draft');
        expect(v.types()).toContain('call.record');
        expect(v.types()).toContain('host.online');
        // The phone still gets them all.
        expect(p.types()).toContain('composer_draft.list');
        expect(p.types()).toContain('tasks.state');
      } finally {
        v.ws.close();
        p.ws.close();
      }
    });

    it("sends chat state trimmed to the chat list, and the called chat's words once followed", async () => {
      const v = await open(voice);
      try {
        v.seen.length = 0;
        await hostLink.emit({
          type: 'chat.state',
          chatId: 'other',
          hostId: 'd1',
          folder: '/work/proj',
          status: 'active',
          permissionMode: 'auto',
          lastUpdated: 200,
          lastMessagePreview: 'secret preview',
          goalSet: null,
          chatStatus: { state: 'running', since: 2, message: 'private status message' },
        });
        await v.settle();
        const state = v.seen.find((e) => e['type'] === 'chat.state')!;
        expect(state).toMatchObject({ chatId: 'other', lastUpdated: 200 });
        expect(Object.keys((state as { chatStatus: object }).chatStatus).sort()).toEqual([
          'since',
          'state',
        ]);
        expect(JSON.stringify(state)).not.toContain('secret preview');
        expect(JSON.stringify(state)).not.toContain('private status message');

        // A call on `called`, then the follow, which is taken up.
        await hostLink.emit({ type: 'call.record', record: record() });
        v.ws.send(
          JSON.stringify({
            type: 'feed.follow',
            follow: [
              { chatId: 'called', after: -1 },
              { chatId: 'other', after: -1 },
            ],
          }),
        );
        await v.settle();
        v.seen.length = 0;
        await hostLink.emit({
          type: 'chat.message',
          chatId: 'called',
          role: 'assistant',
          content: 'called words',
          seq: 5,
        });
        await hostLink.emit({
          type: 'chat.message',
          chatId: 'other',
          role: 'assistant',
          content: 'other words',
          seq: 6,
        });
        await v.settle();
        const text = JSON.stringify(v.seen);
        expect(text).toContain('called words');
        expect(text).not.toContain('other words');
      } finally {
        v.ws.close();
      }
    });
  });

  describe('reads', () => {
    const showsNoText = (body: unknown) => {
      const text = JSON.stringify(body);
      for (const secret of [
        'secret preview',
        'first words',
        'private summary',
        'private reminder',
        'private status message',
      ]) {
        expect(text).not.toContain(secret);
      }
    };

    it('lists chats trimmed to the chat list, and a phone gets the whole row', async () => {
      const list = await call(voice, 'GET', '/api/chats?snoozed=include');
      expect(list.statusCode).toBe(200);
      const chats = (list.json() as { chats: Record<string, unknown>[] }).chats;
      expect(chats.length).toBe(2);
      for (const c of chats) {
        expect(c).toMatchObject({
          hostId: 'd1',
          folder: '/work/proj',
          status: 'active',
          lastUpdated: 100,
        });
        expect(c).toHaveProperty('name');
        expect(c).not.toHaveProperty('lastMessagePreview');
        expect(c).not.toHaveProperty('statusSummary');
      }
      showsNoText(chats);
      const one = await call(voice, 'GET', '/api/chats/called');
      expect(one.json()).toMatchObject({ chatId: 'called', name: 'Name of called' });
      showsNoText(one.json());

      const phoneList = await call(phone, 'GET', '/api/chats?snoozed=include');
      expect(JSON.stringify(phoneList.json())).toContain('secret preview');
    });

    it('lists hosts with what a call needs, and a phone gets the whole row', async () => {
      await hostLink.emit({
        type: 'host.host',
        hostId: 'd1',
        hostName: 'Mac',
        hostVersion: '1',
        defaultModel: 'opus',
        updateAvailable: true,
      } as never);
      const hosts = async (token: string) =>
        (await call(token, 'GET', '/api/hosts')).json().hosts[0] as object;
      expect(await hosts(phone)).toMatchObject({ defaultModel: 'opus', updateAvailable: true });
      expect(await hosts(voice)).toMatchObject({ hostName: 'Mac', updateAvailable: false });
      expect(await hosts(voice)).not.toHaveProperty('defaultModel');
    });

    it('answers settings with the keys a call reads and no account state', async () => {
      const settings = await call(voice, 'GET', '/api/settings');
      expect(settings.statusCode).toBe(200);
      const body = settings.json() as {
        preferences: Record<string, unknown>;
        devices: unknown[];
        shared?: unknown;
      };
      expect(body.preferences).toHaveProperty('callMode');
      expect(body.preferences).toHaveProperty('voiceAgent');
      expect(body.preferences).not.toHaveProperty('promptOverrides');
      expect(body.preferences).not.toHaveProperty('goalModel');
      expect(body.devices).toEqual([]);
      // Which provider keys are set, so a direct call can pick its cloud engines;
      // nothing else of the account's secrets (no last four, no accounts, no checks).
      const sharedBlock = body.shared as {
        version: number;
        secrets: Record<string, unknown> & { providerKeys: Record<string, unknown>[] };
      };
      expect(typeof sharedBlock.version).toBe('number');
      expect(Object.keys(sharedBlock).sort()).toEqual(['secrets', 'version']);
      expect(Object.keys(sharedBlock.secrets)).toEqual(['providerKeys']);
      expect(sharedBlock.secrets.providerKeys.length).toBeGreaterThan(0);
      for (const k of sharedBlock.secrets.providerKeys) {
        expect(Object.keys(k).sort()).toEqual(['id', 'set']);
      }
      expect(body).not.toHaveProperty('account');
      expect(body).not.toHaveProperty('projectFolders');

      const shared = (await call(voice, 'GET', '/api/settings/shared')).json() as {
        settings: Record<string, unknown>;
        secrets?: unknown;
        hosts?: unknown;
      };
      expect(shared.settings).toHaveProperty('callMode');
      expect(shared.settings).toHaveProperty('voiceAppAddress');
      expect(shared.settings).not.toHaveProperty('promptOverrides');
      expect(shared.secrets).toBeUndefined();
      expect(shared.hosts).toBeUndefined();

      const phoneShared = (await call(phone, 'GET', '/api/settings/shared')).json() as {
        settings: Record<string, unknown>;
      };
      expect(phoneShared.settings).toHaveProperty('promptOverrides');
    });
  });
});
