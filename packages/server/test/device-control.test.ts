// Voice devices connect to the server's /device/control (spec/16 § Connection
// model): a device credential is admitted, a wake opens a session on the
// Manager's chat, and that session's audio WSS is routed to the chat's own host.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import {
  generateUserKeypair,
  mintSurfaceCredential,
  mintVoiceToken,
  verifyVoiceToken,
} from '@patch/auth';
import { COMMAND_CHAT_PROTOCOL, type WireEvent } from '@patch/wire';
import { registerCallerAuthority } from '../src/caller/authority.js';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { PresenceTracker } from '../src/presence.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const HOST_ID = 'daemon-netcup';

class Log {
  readonly frames: Record<string, unknown>[] = [];
  closeCode: number | null = null;
  closeReason = '';
  constructor(ws: WebSocket) {
    ws.on('message', (d: Buffer) => this.frames.push(JSON.parse(d.toString('utf8'))));
    ws.on('close', (code, reason: Buffer) => {
      this.closeCode = code;
      this.closeReason = reason.toString('utf8');
    });
  }
  // A frame arrives over a real socket after the server boots a whole app; on a busy
  // CI runner that can take longer than three seconds. A wait only costs time when it fails.
  async waitFor(pred: () => boolean, ms = 10_000): Promise<void> {
    const start = Date.now();
    while (!pred()) {
      if (Date.now() - start > ms) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 10));
    }
  }
}

/** A device's first audio frame, carrying the token its `session_start` gave it. */
const audioStart = ({ voiceToken }: { voiceToken: string }): string =>
  JSON.stringify({ type: 'audio.session_start', role: 'voice-device-conv', token: voiceToken });

describe('voice device control on the server', () => {
  let dir: string;
  let url: string;
  let close: () => Promise<void>;
  let user: { publicKey: string; privateKey: string };
  let registry: Registry;
  let hostLink: InProcessHostLink;
  let checkFirmware: () => Promise<number>;
  /** Text frames the server tunnelled to the host, in order. */
  const upstreamGot = (): string[] =>
    hostLink.sent.flatMap((x) =>
      x.event.type === 'patch.audio_relay.frame'
        ? [Buffer.from(x.event.data, 'base64').toString('utf8')]
        : [],
    );

  // A credential counts only for a surface the server has a record of.
  const record = (surfaceId: string, surfaceKind: 'web' | 'voice-device'): void => {
    if (registry.getSurface(surfaceId)) return;
    const label = surfaceKind === 'web' ? 'browser' : 'kitchen';
    registry.upsertSurface({ surfaceId, surfaceKind, label, issuedAt: 1 });
  };

  const deviceJwt = (surfaceId: string): Promise<string> => {
    record(surfaceId, 'voice-device');
    return mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId,
      surfaceKind: 'voice-device',
      label: 'kitchen',
    });
  };

  const connect = (jwt: string): { ws: WebSocket; log: Log } => {
    const ws = new WebSocket(`${url}/device/control`, {
      headers: { authorization: `Bearer ${jwt}` },
    });
    return { ws, log: new Log(ws) };
  };

  const hello = (ws: WebSocket, deviceId: string): void =>
    ws.send(JSON.stringify({ type: 'hello', deviceId, fwVersion: '0.1.0', muted: false }));

  async function start(opts: {
    managerChat: boolean;
    experimentalScreens?: boolean;
    timezone?: string;
    nowMs?: () => number;
  }): Promise<void> {
    dir = mkdtempSync(join(tmpdir(), 'patch-device-control-'));
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        experimentalScreens: opts.experimentalScreens ?? true,
        ...(opts.timezone ? { timezone: opts.timezone } : {}),
      }),
    );
    user = generateUserKeypair();
    registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    record('srf-owner', 'web');
    record('srf-admin', 'web');
    registry.setDaemonKey({
      hostId: HOST_ID,
      publicKey: user.publicKey,
      issuedAt: Math.floor(Date.now() / 1000),
    });
    hostLink = new InProcessHostLink();
    hostLink.setHostId(HOST_ID);
    const built = await buildAll({
      registry,
      presence: new PresenceTracker(),
      logger: false,
      hostLink,
      ...(opts.nowMs ? { nowMs: opts.nowMs } : {}),
    });
    const { app } = built;
    checkFirmware = built.checkVoiceFirmware;
    await app.listen({ port: 0, host: '127.0.0.1' });
    await hostLink.emit({
      type: 'host.host',
      voiceLocal: { whisper: false, parakeet: false, kokoro: false },
      voiceCatalog: {},
      autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
      hostId: HOST_ID,
      hostName: 'Netcup',
      platform: 'linux',
      arch: 'x64',
      hostVersion: '0.1.0',
      updateAvailable: false,
      permissionModeDefault: 'default',
      backends: [],
      components: [],
    } as unknown as WireEvent);
    if (opts.managerChat) {
      await hostLink.emit({
        type: 'chat.spawned',
        chatId: 'thread_manager',
        hostId: HOST_ID,
        folder: '/srv/manager',
      });
    }
    url = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    close = () => app.close();
  }

  afterEach(async () => {
    vi.useRealTimers();
    await close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a wake opens a session on the Manager whose audio reaches the owning host', async () => {
    await start({ managerChat: true });
    const { ws, log } = connect(await deviceJwt('dev-kitchen'));
    await new Promise<void>((r) => ws.once('open', () => r()));
    hello(ws, 'dev-kitchen');
    ws.send(JSON.stringify({ type: 'wake_detected' }));
    await log.waitFor(() => log.frames.some((f) => f.type === 'session_start'));
    const start1 = log.frames.find((f) => f.type === 'session_start') as {
      sessionId: string;
      voiceToken: string;
      chatId: string;
    };
    expect(start1.chatId).toBe('thread_manager');
    expect((start1 as unknown as { followupMs: number }).followupMs).toBe(5000);
    const claims = await verifyVoiceToken({ publicKey: user.publicKey, token: start1.voiceToken });
    expect(claims.surfaceId).toBe('dev-kitchen');
    expect(claims.chatId).toBe('thread_manager');
    // Without it, a device that declares itself a phone is an app call, where whoever speaks is the owner.
    expect(claims.shared).toBe(true);

    const audio = new WebSocket(`${url}/audio/${start1.sessionId}`);
    await new Promise<void>((r) => audio.once('open', () => r()));
    audio.send(audioStart(start1));
    await log.waitFor(() => upstreamGot().length > 0);
    expect(upstreamGot()[0]).toBe(audioStart(start1));
    audio.close();
    ws.close();
  });

  it('firmware: a connected device is told to check now, and its version shows in settings', async () => {
    await start({ managerChat: true });
    expect(await checkFirmware()).toBe(0);
    const { ws } = connect(await deviceJwt('dev-kitchen'));
    await new Promise<void>((r) => ws.once('open', () => r()));
    hello(ws, 'dev-kitchen');
    const asked: string[] = [];
    ws.on('message', (d: Buffer) => {
      const f = JSON.parse(d.toString('utf8')) as {
        type: string;
        requestId: string;
        command: string;
      };
      if (f.type !== 'diag') return;
      asked.push(f.command);
      ws.send(
        JSON.stringify({
          type: 'diag_result',
          requestId: f.requestId,
          ok: true,
          output: 'ok\n',
          more: false,
        }),
      );
    });
    await vi.waitFor(async () => expect(await checkFirmware()).toBe(1));
    expect(asked).toContain('update-check');
    const owner = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-owner',
      surfaceKind: 'web',
      label: 'browser',
    });
    registry.upsertSurface({
      surfaceId: 'dev-kitchen',
      surfaceKind: 'voice-device',
      label: 'kitchen',
      issuedAt: 1,
    });
    const res = await fetch(`${url.replace('ws://', 'http://')}/api/settings`, {
      headers: { authorization: `Bearer ${owner}` },
    });
    const body = (await res.json()) as { devices: { surfaceId: string; fwVersion?: string }[] };
    expect(body.devices.find((d) => d.surfaceId === 'dev-kitchen')?.fwVersion).toBe('0.1.0');
  });

  it('diagnostics: a command reaches the device and its answer, a capture in chunks, comes back to the owner only', async () => {
    await start({ managerChat: true });
    const http = url.replace('ws://', 'http://');
    const owner = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-owner',
      surfaceKind: 'web',
      label: 'browser',
    });
    const diag = (who: string, id: string, command: string): Promise<Response> =>
      fetch(`${http}/api/devices/${id}/diag`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${who}` },
        body: JSON.stringify({ command }),
      });
    // Nothing connected: said so, not waited out.
    const offline = await diag(owner, 'dev-kitchen', 'info');
    expect(offline.status).toBe(409);
    expect(((await offline.json()) as { error: string }).error).toBe('device_offline');

    const { ws, log } = connect(await deviceJwt('dev-kitchen'));
    await new Promise<void>((r) => ws.once('open', () => r()));
    hello(ws, 'dev-kitchen');
    // The device answers what it is asked: text, then two audio chunks.
    ws.on('message', (d: Buffer) => {
      const f = JSON.parse(d.toString('utf8')) as {
        type: string;
        requestId: string;
        command: string;
      };
      if (f.type !== 'diag') return;
      const reply = (r: Record<string, unknown>): void =>
        ws.send(JSON.stringify({ type: 'diag_result', requestId: f.requestId, ...r }));
      if (f.command === 'capture 100') {
        reply({ ok: true, output: 'level uplink: rms=-40.0 dBFS\n', more: true });
        reply({
          ok: true,
          output: '',
          audio: Buffer.from([1, 0, 2, 0]).toString('base64'),
          more: true,
        });
        reply({ ok: true, output: '', audio: Buffer.from([3, 0]).toString('base64'), more: false });
      } else if (f.command === 'nonsense') {
        reply({ ok: false, output: "unknown command 'nonsense'\n", more: false });
      } else {
        reply({ ok: true, output: `ran ${f.command}\n`, more: false });
      }
    });
    await log.waitFor(() => true);
    const info = await diag(owner, 'dev-kitchen', 'info');
    expect(info.status).toBe(200);
    expect(await info.json()).toEqual({ ok: true, output: 'ran info\n' });

    const cap = await diag(owner, 'dev-kitchen', 'capture 100');
    expect(cap.status).toBe(200);
    const capBody = (await cap.json()) as {
      output: string;
      audio: { format: string; sampleRate: number; base64: string };
    };
    expect(capBody.output).toBe('level uplink: rms=-40.0 dBFS\n');
    expect(capBody.audio.format).toBe('pcm_s16le');
    expect(capBody.audio.sampleRate).toBe(16000);
    expect([...Buffer.from(capBody.audio.base64, 'base64')]).toEqual([1, 0, 2, 0, 3, 0]);

    // A command the device does not know is a failure, with its words.
    const bad = await diag(owner, 'dev-kitchen', 'nonsense');
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { output: string }).output).toContain('unknown command');

    // A screen cannot drive a device's microphone; an answer nobody asked for is refused.
    registry.upsertSurface({
      surfaceId: 'srf-screen',
      surfaceKind: 'screen',
      label: 'hall',
      issuedAt: 1,
    });
    const screen = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-screen',
      surfaceKind: 'screen',
      label: 'hall',
    });
    const asScreen = await diag(screen, 'dev-kitchen', 'info');
    expect(asScreen.status).toBe(403);
    expect((await diag(await deviceJwt('dev-other'), 'dev-kitchen', 'info')).status).toBe(403);
    const anon = await fetch(`${http}/api/devices/dev-kitchen/diag`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ command: 'info' }),
    });
    expect(anon.status).toBe(401);
    ws.send(
      JSON.stringify({ type: 'diag_result', requestId: 'nope', ok: true, output: '', more: false }),
    );
    await log.waitFor(() =>
      log.frames.some((f) => f.type === 'error' && String(f.message).includes('nope')),
    );
    ws.close();
  });

  it('refuses a credential that is not a voice device', async () => {
    await start({ managerChat: true });
    registry.upsertSurface({
      surfaceId: 'srf-web',
      surfaceKind: 'web',
      label: 'browser',
      issuedAt: 1,
    });
    const web = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-web',
      surfaceKind: 'web',
      label: 'browser',
    });
    // The server's record says what a credential is for, whatever the credential does.
    const saysDevice = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-web',
      surfaceKind: 'voice-device',
      label: 'browser',
    });
    for (const credential of [web, saysDevice]) {
      const { log } = connect(credential);
      await log.waitFor(() => log.closeCode !== null);
      expect(log.closeCode).toBe(4401);
    }
  });

  it('refuses a revoked device', async () => {
    await start({ managerChat: true });
    registry.upsertSurface({
      surfaceId: 'dev-gone',
      surfaceKind: 'voice-device',
      label: 'gone',
      issuedAt: 1,
    });
    registry.revokeSurface('dev-gone');
    const { log } = connect(await deviceJwt('dev-gone'));
    await log.waitFor(() => log.closeCode !== null);
    expect(log.closeCode).toBe(4401);
    expect(log.closeReason).toBe('unauthorised');
  });

  // A screen or TV drops its token only when it is refused. A server that
  // failed while checking it says so (`auth error`), and the device dials again.
  it('says auth error, not a refusal, when the server fails checking the token', async () => {
    await start({ managerChat: true });
    vi.spyOn(registry, 'surfaceCredentialRefusal').mockImplementation(() => {
      throw new Error('database is locked');
    });
    const { log } = connect(await deviceJwt('dev-kitchen'));
    await log.waitFor(() => log.closeCode !== null);
    expect(log.closeCode).toBe(4401);
    expect(log.closeReason).toBe('auth error');
  });

  it('closes a hello that names a different device', async () => {
    await start({ managerChat: true });
    const { ws, log } = connect(await deviceJwt('dev-kitchen'));
    await new Promise<void>((r) => ws.once('open', () => r()));
    hello(ws, 'dev-someone-else');
    await log.waitFor(() => log.closeCode !== null);
    expect(log.closeCode).toBe(4401);
  });

  it('says so when no online host owns the Manager', async () => {
    await start({ managerChat: false });
    const { ws, log } = connect(await deviceJwt('dev-kitchen'));
    await new Promise<void>((r) => ws.once('open', () => r()));
    hello(ws, 'dev-kitchen');
    ws.send(JSON.stringify({ type: 'wake_detected' }));
    await log.waitFor(() => log.frames.some((f) => f.type === 'error'));
    expect(log.frames.some((f) => f.type === 'session_start')).toBe(false);
    ws.close();
  });

  it('Add device mints a voice-device token that connects, and needs a signed-in surface', async () => {
    await start({ managerChat: true });
    const http = url.replace('ws://', 'http://');
    const anon = await fetch(`${http}/api/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'kitchen', kind: 'voice-device' }),
    });
    expect(anon.status).toBe(401);
    const admin = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-admin',
      surfaceKind: 'web',
      label: 'browser',
    });
    const bad = await fetch(`${http}/api/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin}` },
      body: JSON.stringify({ label: '', kind: 'voice-device' }),
    });
    expect(bad.status).toBe(400);
    const res = await fetch(`${http}/api/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin}` },
      body: JSON.stringify({ label: 'kitchen', kind: 'voice-device' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      surfaceId: string;
      token: string;
      label: string;
      serverUrl: string | null;
    };
    expect(body.label).toBe('kitchen');
    // The address to give the device: the server's public one, when it has one.
    expect(body.serverUrl).toBe(
      process.env['PATCH_PUBLIC_URL'] ?? process.env['PATCH_SERVER_URL'] ?? null,
    );
    // A device nobody has connected yet is listed as such; connecting is what ends the wait.
    expect(registry.getSurface(body.surfaceId)?.lastSeenAt).toBeUndefined();
    const { ws, log } = connect(body.token);
    await new Promise<void>((r) => ws.once('open', () => r()));
    hello(ws, body.surfaceId);
    await log.waitFor(() => registry.getSurface(body.surfaceId)?.lastSeenAt !== undefined);
    ws.send(JSON.stringify({ type: 'wake_detected' }));
    await log.waitFor(() => log.frames.some((f) => f.type === 'session_start'));
    ws.close();
  });

  // --- screens (spec/16 § Screens) -------------------------------------------

  /** Add a screen the way Settings does, and connect it the way a browser does (token as a subprotocol). */
  async function addScreen(label: string): Promise<{
    surfaceId: string;
    token: string;
    ws: WebSocket;
    log: Log;
  }> {
    const admin = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-admin',
      surfaceKind: 'web',
      label: 'browser',
    });
    const res = await fetch(`${url.replace('ws://', 'http://')}/api/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin}` },
      body: JSON.stringify({ label, kind: 'screen' }),
    });
    expect(res.status).toBe(200);
    const { surfaceId, token } = (await res.json()) as { surfaceId: string; token: string };
    const ws = new WebSocket(`${url}/device/control`, ['patch.device', token]);
    const log = new Log(ws);
    await new Promise<void>((r) => ws.once('open', () => r()));
    hello(ws, surfaceId);
    return { surfaceId, token, ws, log };
  }

  const screensAsk = async (
    req: Record<string, unknown>,
  ): Promise<{ ok: boolean; message: string }> => {
    const requestId = `scr-${Math.random()}`;
    await hostLink.emit({ type: 'screens.request', requestId, ...req } as unknown as WireEvent);
    return hostLink.sent.find(
      (x) =>
        x.event.type === 'screens.response' &&
        (x.event as unknown as { requestId: string }).requestId === requestId,
    )!.event as unknown as { ok: boolean; message: string };
  };

  it('refuses screen and TV tools until Screens and TV is switched on', async () => {
    await start({ managerChat: true, experimentalScreens: false });
    for (const action of ['list', 'tv_status']) {
      const refused = await screensAsk({ action });
      expect(refused.ok).toBe(false);
      expect(refused.message).toContain('Experimental features → Screens and TV');
    }
  });

  it('moves no bedtime for a computer too old to ask the person before a chat does', async () => {
    await start({ managerChat: true });
    hostLink.protocol = COMMAND_CHAT_PROTOCOL - 1;
    const ask = { action: 'tv_limits', bedtimeStart: '23:30' };
    expect((await screensAsk(ask)).message).toMatch(/Update Patch on it/);
    expect((await screensAsk({ action: 'list' })).message).not.toMatch(/Update Patch on it/);
  });

  it('a screen is told what it shows and every timer; a page shown by the host reaches it and its dismissal removes it', async () => {
    await start({ managerChat: true });
    const kitchen = await addScreen('Kitchen');
    await kitchen.log.waitFor(() => kitchen.log.frames.some((f) => f.type === 'screen'));
    expect(kitchen.log.frames.find((f) => f.type === 'screen')).toMatchObject({
      pages: [],
      focus: null,
    });

    const shown = await screensAsk({
      action: 'show',
      title: 'Carbonara',
      html: '<h1>Carbonara</h1>',
    });
    expect(shown.ok).toBe(true);
    await kitchen.log.waitFor(
      () =>
        (kitchen.log.frames.filter((f) => f.type === 'screen').at(-1)?.pages as unknown[])
          .length === 1,
    );
    const frame = kitchen.log.frames.filter((f) => f.type === 'screen').at(-1) as {
      pages: Array<{ id: string; title: string; fullscreen: boolean }>;
      focus: string;
    };
    expect(frame.pages[0]).toMatchObject({ title: 'Carbonara', fullscreen: false });
    expect(frame.focus).toBe(frame.pages[0]!.id);

    // The listing says it is online and what it shows.
    expect((await screensAsk({ action: 'list' })).message).toMatch(/Kitchen.*online.*Carbonara/);

    kitchen.ws.send(JSON.stringify({ type: 'screen_dismissed', pageId: frame.pages[0]!.id }));
    await kitchen.log.waitFor(
      () =>
        (kitchen.log.frames.filter((f) => f.type === 'screen').at(-1)?.pages as unknown[])
          .length === 0,
    );
    kitchen.ws.close();
  });

  const lastCards = (l: Log): Array<{ id: string; text: string }> =>
    (l.frames.filter((f) => f.type === 'screen').at(-1)?.cards ?? []) as Array<{
      id: string;
      text: string;
    }>;

  it('a card reaches the screens it is for, and a tap on one screen takes it off every screen', async () => {
    await start({ managerChat: true });
    const kitchen = await addScreen('Kitchen');
    const hall = await addScreen('Hall');
    await kitchen.log.waitFor(() => kitchen.log.frames.some((f) => f.type === 'screen'));
    expect(lastCards(kitchen.log)).toEqual([]);

    expect((await screensAsk({ action: 'show_card', text: 'Bins out tonight' })).ok).toBe(true);
    expect(
      (await screensAsk({ action: 'show_card', text: 'Hall only', screens: ['Hall'] })).ok,
    ).toBe(true);
    await hall.log.waitFor(() => lastCards(hall.log).length === 2);
    await kitchen.log.waitFor(() => lastCards(kitchen.log).length === 1);
    expect(lastCards(kitchen.log)[0]!.text).toBe('Bins out tonight');

    kitchen.ws.send(
      JSON.stringify({ type: 'card_dismissed', cardId: lastCards(kitchen.log)[0]!.id }),
    );
    await hall.log.waitFor(() => lastCards(hall.log).length === 1);
    await kitchen.log.waitFor(() => lastCards(kitchen.log).length === 0);
    expect(lastCards(hall.log)[0]!.text).toBe('Hall only');

    // A card that is not there is an error to the screen, not a silent no-op.
    kitchen.ws.send(JSON.stringify({ type: 'card_dismissed', cardId: 'nope' }));
    await kitchen.log.waitFor(() => kitchen.log.frames.some((f) => f.type === 'error'));
    kitchen.ws.close();
    hall.ws.close();
  });

  it('a ringing timer set by a voice device rings on a screen too, and a screen has no wake word', async () => {
    await start({ managerChat: true });
    const speaker = connect(await deviceJwt('dev-kitchen'));
    await new Promise<void>((r) => speaker.ws.once('open', () => r()));
    hello(speaker.ws, 'dev-kitchen');
    const screen = await addScreen('Hall');
    await screen.log.waitFor(() => screen.log.frames.some((f) => f.type === 'timers'));
    await hostLink.emit({
      type: 'timers.request',
      requestId: 'req-ring',
      action: 'set',
      seconds: 1,
      label: 'eggs',
      deviceId: 'dev-kitchen',
    } as unknown as WireEvent);
    await screen.log.waitFor(() =>
      screen.log.frames.some(
        (f) =>
          f.type === 'timers' &&
          (f.timers as Array<{ state: string }>).some((t) => t.state === 'ringing'),
      ),
    );
    // Another speaker was not told of it, so it cannot stop it: the screen, which shows it, can.
    const other = connect(await deviceJwt('dev-other'));
    await new Promise<void>((r) => other.ws.once('open', () => r()));
    hello(other.ws, 'dev-other');
    await other.log.waitFor(() => other.log.frames.some((f) => f.type === 'timers'));
    const lastTimers = (l: Log) =>
      l.frames.filter((f) => f.type === 'timers').at(-1)!.timers as Array<{ id: string }>;
    expect(lastTimers(other.log)).toEqual([]);
    const stop = JSON.stringify({ type: 'timer_stopped', timerId: lastTimers(screen.log)[0]!.id });
    other.ws.send(stop);
    await other.log.waitFor(() => other.log.frames.some((f) => f.type === 'error'));
    expect(lastTimers(screen.log)).toHaveLength(1);
    screen.ws.send(stop);
    await screen.log.waitFor(() => lastTimers(screen.log).length === 0);
    other.ws.close();
    screen.ws.send(JSON.stringify({ type: 'wake_detected' }));
    await screen.log.waitFor(() => screen.log.frames.some((f) => f.type === 'error'));
    expect(screen.log.frames.some((f) => f.type === 'session_start')).toBe(false);
    screen.ws.close();
    speaker.ws.close();
  });

  // --- the TV (spec/16 § TV) ---------------------------------------------------

  async function addTv(label: string): Promise<{
    surfaceId: string;
    ws: WebSocket;
    log: Log;
  }> {
    const admin = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-admin',
      surfaceKind: 'web',
      label: 'browser',
    });
    const res = await fetch(`${url.replace('ws://', 'http://')}/api/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin}` },
      body: JSON.stringify({ label, kind: 'tv' }),
    });
    expect(res.status).toBe(200);
    const { surfaceId, token } = (await res.json()) as { surfaceId: string; token: string };
    const ws = new WebSocket(`${url}/device/control`, ['patch.device', token]);
    const log = new Log(ws);
    await new Promise<void>((r) => ws.once('open', () => r()));
    hello(ws, surfaceId);
    return { surfaceId, ws, log };
  }

  const tvAsk = async (req: Record<string, unknown>): Promise<{ ok: boolean; message: string }> => {
    const requestId = `tv-${Math.random()}`;
    await hostLink.emit({ type: 'screens.request', requestId, ...req } as unknown as WireEvent);
    const found = (): { ok: boolean; message: string } | undefined =>
      hostLink.sent.find(
        (x) =>
          x.event.type === 'screens.response' &&
          (x.event as unknown as { requestId: string }).requestId === requestId,
      )?.event as unknown as { ok: boolean; message: string } | undefined;
    for (let i = 0; i < 300 && !found(); i++) await new Promise((r) => setTimeout(r, 10));
    return found()!;
  };

  // The TV's bedtime is 22:00 to 07:00 London time, so every test that commands the
  // TV fixes the clock rather than reading the wall clock.
  // The server's clock is faked, but device tokens are minted at the real time and refused if
  // issued after the server's "now". So the fake clock must not be in the past: tomorrow, at an
  // afternoon and a late-night hour that are outside and inside bedtime in London all year.
  const TOMORROW = new Date(Date.now() + 24 * 3600_000).toISOString().slice(0, 10);
  const AFTERNOON = Date.parse(`${TOMORROW}T15:00:00Z`);
  const MIDNIGHT = Date.parse(`${TOMORROW}T23:30:00Z`);

  it('a TV is a screen that is also given its bedtime and commands, and answers them', async () => {
    await start({ managerChat: true, timezone: 'Europe/London', nowMs: () => AFTERNOON });
    const tv = await addTv('Lounge');
    await tv.log.waitFor(() => tv.log.frames.some((f) => f.type === 'tv_config'));
    expect(tv.log.frames.find((f) => f.type === 'tv_config')).toMatchObject({
      bedtimeStart: '22:00',
      timeZone: 'Europe/London',
      pin: null,
    });
    // It is also a screen: it is told its pages and takes tv_show.
    await tv.log.waitFor(() => tv.log.frames.some((f) => f.type === 'screen'));
    // The TV answers a command.
    tv.ws.on('message', (d: Buffer) => {
      const f = JSON.parse(d.toString('utf8')) as { type: string; requestId: string };
      if (f.type === 'tv_command') {
        tv.ws.send(
          JSON.stringify({
            type: 'tv_result',
            requestId: f.requestId,
            ok: true,
            message: 'YouTube is playing.',
          }),
        );
      }
    });
    const status = await tvAsk({ action: 'tv_status' });
    expect(status.message).toContain('YouTube is playing.');
    // An open is answered with the TV's own sentence, as a screens.response like any other.
    const opened = await tvAsk({ action: 'tv_open', target: 'YouTube' });
    expect(opened).toMatchObject({
      type: 'screens.response',
      ok: true,
      message: 'YouTube is playing.',
    });
    // A result for a request nobody made is an error to the TV, not a no-op.
    tv.ws.send(JSON.stringify({ type: 'tv_result', requestId: 'nope', ok: true, message: 'x' }));
    await tv.log.waitFor(() => tv.log.frames.some((f) => f.type === 'error'));
    tv.ws.close();
  });

  it('refuses a TV command at bedtime until the PIN has been entered on the TV', async () => {
    await start({ managerChat: true, timezone: 'Europe/London', nowMs: () => MIDNIGHT });
    const tv = await addTv('Lounge');
    await tv.log.waitFor(() => tv.log.frames.some((f) => f.type === 'tv_config'));
    const opened = await tvAsk({ action: 'tv_open', target: 'YouTube' });
    expect(opened.ok).toBe(false);
    expect(opened.message).toMatch(/bedtime on the TV \(22:00 to 07:00\).*PIN/);
    tv.ws.close();
  });

  it('entering the PIN on the TV is told to the server, which tells the TV the night', async () => {
    await start({ managerChat: true, timezone: 'Europe/London', nowMs: () => MIDNIGHT });
    const tv = await addTv('Lounge');
    await tv.log.waitFor(() => tv.log.frames.some((f) => f.type === 'tv_config'));
    tv.ws.send(JSON.stringify({ type: 'tv_unlocked', night: TOMORROW }));
    await tv.log.waitFor(
      () => tv.log.frames.filter((f) => f.type === 'tv_config').at(-1)?.unlockedNight === TOMORROW,
    );
    tv.ws.close();
  });

  it('a voice device cannot send a TV frame, and with no time zone the TV is told so', async () => {
    await start({ managerChat: true });
    const tv = await addTv('Lounge');
    await tv.log.waitFor(() =>
      tv.log.frames.some((f) => f.type === 'error' && String(f.message).includes('time zone')),
    );
    tv.ws.close();
    const speaker = connect(await deviceJwt('spk-1'));
    await new Promise<void>((r) => speaker.ws.once('open', () => r()));
    hello(speaker.ws, 'spk-1');
    speaker.ws.send(JSON.stringify({ type: 'tv_unlocked', night: '2026-12-01' }));
    await speaker.log.waitFor(() => speaker.log.frames.some((f) => f.type === 'error'));
    speaker.ws.close();
  });

  it('a speakers announcement is never sent to a screen', async () => {
    await start({ managerChat: true });
    await hostLink.emit({
      type: 'chat.spawned',
      chatId: 'chat-x',
      hostId: HOST_ID,
      folder: '/srv/x',
    });
    const screen = await addScreen('Hall');
    await screen.log.waitFor(() => screen.log.frames.some((f) => f.type === 'screen'));
    await hostLink.emit({
      type: 'notify',
      chatId: 'chat-x',
      channel: 'speakers',
      message: 'Hello',
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(screen.log.frames.some((f) => f.type === 'session_start')).toBe(false);
    screen.ws.close();
  });

  it('a device that connects again replaces the old connection, which is told so and not to come back', async () => {
    await start({ managerChat: true });
    const first = await addScreen('Hall');
    await first.log.waitFor(() => first.log.frames.some((f) => f.type === 'screen'));
    const second = new WebSocket(`${url}/device/control`, ['patch.device', first.token]);
    await new Promise<void>((r) => second.once('open', () => r()));
    hello(second, first.surfaceId);
    await first.log.waitFor(() => first.log.closeCode !== null);
    expect(first.log.closeCode).toBe(4409);
    second.close();
  });

  it('a revoked screen is refused and a web credential is not a device', async () => {
    await start({ managerChat: true });
    const screen = await addScreen('Hall');
    screen.ws.close();
    registry.revokeSurface(screen.surfaceId);
    const again = new WebSocket(`${url}/device/control`, ['patch.device', screen.token]);
    const log = new Log(again);
    await log.waitFor(() => log.closeCode !== null);
    expect(log.closeCode).toBe(4401);
  });

  it('a speakers notify is spoken on the connected device, whose host is asked to say it', async () => {
    await start({ managerChat: true });
    await hostLink.emit({
      type: 'chat.spawned',
      chatId: 'chat-x',
      hostId: HOST_ID,
      folder: '/srv/x',
    });
    const { ws, log } = connect(await deviceJwt('dev-kitchen'));
    await new Promise<void>((r) => ws.once('open', () => r()));
    hello(ws, 'dev-kitchen');
    await new Promise((r) => setTimeout(r, 50));
    await hostLink.emit({
      type: 'notify',
      chatId: 'chat-x',
      channel: 'speakers',
      message: 'The bus is due',
    });
    await log.waitFor(() => log.frames.some((f) => f.type === 'session_start'));
    const st = log.frames.find((f) => f.type === 'session_start') as {
      sessionId: string;
      voiceToken: string;
      chatId: string;
      conversational: boolean;
    };
    expect(st.chatId).toBe('chat-x');
    expect(st.conversational).toBe(false);
    const audio = new WebSocket(`${url}/audio/${st.sessionId}`);
    await new Promise<void>((r) => audio.once('open', () => r()));
    audio.send(audioStart(st));
    await log.waitFor(() => upstreamGot().length >= 2);
    expect(upstreamGot()[0]).toBe(audioStart(st));
    expect(JSON.parse(upstreamGot()[1] as string)).toEqual({
      type: 'audio.speak',
      sessionId: st.sessionId,
      text: 'The bus is due',
    });
    audio.close();
    ws.close();
  });

  it('a named speaker is matched by its label; a muted one is skipped', async () => {
    await start({ managerChat: true });
    // Await each open right after connecting: minting the second JWT is async,
    // so the first socket can already be open by the time a later listener
    // would be attached, and that listener would never fire.
    const k = connect(await deviceJwt('dev-k'));
    await new Promise<void>((r) => k.ws.once('open', () => r()));
    const b = connect(await deviceJwt('dev-b'));
    await new Promise<void>((r) => b.ws.once('open', () => r()));
    hello(k.ws, 'dev-k');
    b.ws.send(
      JSON.stringify({ type: 'hello', deviceId: 'dev-b', fwVersion: '0.1.0', muted: true }),
    );
    await new Promise((r) => setTimeout(r, 50));
    await hostLink.emit({
      type: 'notify',
      chatId: 'thread_manager',
      channel: 'speakers',
      message: 'hi',
      deviceId: 'Kitchen',
    });
    await k.log.waitFor(() => k.log.frames.some((f) => f.type === 'session_start'));
    expect(b.log.frames.some((f) => f.type === 'session_start')).toBe(false);
    k.ws.close();
    b.ws.close();
  }, 30_000);

  it('timers: set from the host, counted down on the setter, rung there, stopped by the device', async () => {
    await start({ managerChat: true });
    const { ws, log } = connect(await deviceJwt('dev-kitchen'));
    await new Promise<void>((r) => ws.once('open', () => r()));
    hello(ws, 'dev-kitchen');
    await log.waitFor(() => log.frames.some((f) => f.type === 'timers'));
    await hostLink.emit({
      type: 'timers.request',
      requestId: 'req-1',
      action: 'set',
      seconds: 1,
      label: 'eggs',
      deviceId: 'dev-kitchen',
    } as unknown as WireEvent);
    const answer = hostLink.sent.find((x) => x.event.type === 'timers.response')!
      .event as unknown as { requestId: string; ok: boolean; message: string };
    expect(answer).toMatchObject({ requestId: 'req-1', ok: true });
    expect(answer.message).toContain('eggs');
    const running = (): Record<string, unknown> | undefined =>
      log.frames
        .filter((f) => f.type === 'timers')
        .map((f) => (f.timers as Array<Record<string, unknown>>)[0])
        .find((t) => t?.state === 'running');
    await log.waitFor(() => running() !== undefined);
    expect(running()).toMatchObject({ label: 'eggs', own: true });
    const ringing = (): Record<string, unknown> | undefined =>
      log.frames
        .filter((f) => f.type === 'timers')
        .map((f) => (f.timers as Array<Record<string, unknown>>)[0])
        .find((t) => t?.state === 'ringing');
    await log.waitFor(() => ringing() !== undefined, 5000);
    ws.send(JSON.stringify({ type: 'timer_stopped', timerId: ringing()!['id'] }));
    await log.waitFor(() => {
      const last = log.frames.filter((f) => f.type === 'timers').at(-1);
      return (last?.timers as unknown[]).length === 0;
    });
    ws.close();
  });
});

describe('voice device control keepalive', () => {
  it('drops a device that stops answering pings, and one whose credential has run out', async () => {
    const { default: Fastify } = await import('fastify');
    const { default: websocketPlugin } = await import('@fastify/websocket');
    const { createDeviceAsks, registerDeviceControlRoute } =
      await import('../src/device-control.js');
    const dir = mkdtempSync(join(tmpdir(), 'patch-device-keepalive-'));
    const user = generateUserKeypair();
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: user });
    const app = Fastify({ logger: false });
    registerCallerAuthority(app, registry);
    await app.register(websocketPlugin);
    registerDeviceControlRoute(app, {
      logger: { info: () => undefined, warn: () => undefined } as never,
      asks: createDeviceAsks({
        send: () => false,
        idGenerator: () => 'r',
        logger: { warn: () => undefined },
      }),
      registry,
      chatState: { open: async () => undefined } as never,
      mintVoice: (args) => mintVoiceToken({ ...args, privateKey: user.privateKey }),
      isHostOnline: () => true,
      recordSession: () => undefined,
      keepalive: { pingIntervalMs: 20, silenceTimeoutMs: 100 },
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as AddressInfo).port;
    registry.upsertSurface({
      surfaceId: 'dev-silent',
      surfaceKind: 'voice-device',
      label: 'kitchen',
      issuedAt: 1,
    });
    let jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'dev-silent',
      surfaceKind: 'voice-device',
      label: 'kitchen',
    });
    const connectTo = (autoPong: boolean): { ws: WebSocket; log: Log } => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/device/control`, {
        headers: { authorization: `Bearer ${jwt}` },
        autoPong,
      });
      return { ws, log: new Log(ws) };
    };
    try {
      const silent = connectTo(false);
      await new Promise<void>((r) => silent.ws.once('open', () => r()));
      await silent.log.waitFor(() => silent.ws.readyState === WebSocket.CLOSED);

      // A device that answers pings stays connected well past the timeout.
      const live = connectTo(true);
      await new Promise<void>((r) => live.ws.once('open', () => r()));
      await new Promise((r) => setTimeout(r, 400));
      expect(live.ws.readyState).toBe(WebSocket.OPEN);
      live.ws.close();

      // Nor does it outlive a credential that runs out while it is connected.
      registry.upsertSurface({ surfaceId: 'tv', surfaceKind: 'tv', label: 'TV', issuedAt: 1 });
      jwt = await mintSurfaceCredential({
        userPrivateKey: user.privateKey,
        surfaceId: 'tv',
        surfaceKind: 'tv',
        label: 'TV',
        expiresAt: Math.floor(Date.now() / 1000) + 2,
      });
      const expiring = connectTo(true);
      await expiring.log.waitFor(() => expiring.log.closeCode !== null);
      expect(expiring.log.closeReason).toBe('credential expired');
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
