// Screen control through the real path an agent uses: MCP tool -> control socket -> host ->
// a fake platform driver, with the real permission card in between (spec/06 § Screen tools).

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ScreenMode, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { chatAtRest } from '../src/session/settle.js';
import { buildControl } from '../src/control/app.js';
import { testChatToken, testControlDeps } from './helpers/controlDeps.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { buildPatchToolsServer } from '../src/mcp.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import type { ScreenDriver } from '../src/screen/driver.js';
import { SCREEN_CONTROL_TOOL } from '../src/screen/service.js';

const LOCAL_KEY = 'test-local-key';
const silent = pino({ level: 'silent' });
const tick = () => new Promise((r) => setTimeout(r, 20));

function driver(
  reach: 'full' | 'controls' = 'full',
): ScreenDriver & { pressed: string[]; shown: Array<{ title: string } | null> } {
  const pressed: string[] = [];
  const shown: Array<{ title: string } | null> = [];
  return {
    pressed,
    shown,
    probe: async () => ({
      reach,
      ...(reach === 'controls' ? { reason: 'No display attached' } : {}),
      apps: [{ name: 'Google Chrome', pid: 7, windows: 1, front: true }],
    }),
    open: async () => undefined,
    look: async () => ({
      app: 'Google Chrome',
      elements: [{ ref: 'e1', role: 'AXButton', name: 'Load unpacked', depth: 3 }],
      truncated: false,
    }),
    reachesPatch: async () => false,
    act: async (ref) => {
      pressed.push(ref);
      return { ref, role: 'AXButton', name: 'Load unpacked', depth: 0 };
    },
    screenshot: async () => ({
      png: Buffer.from('PNG'),
      width: 10,
      height: 10,
      screenWidth: 10,
      screenHeight: 10,
    }),
    pointer: async () => undefined,
    keys: async () => undefined,
    type: async () => undefined,
    personLastSeenAt: async () => 0,
    showSession: async (b) => void shown.push(b),
    onPerson: () => undefined,
    openPermissionSettings: async () => undefined,
    requestPermission: async () => undefined,
    forget: () => undefined,
    close: () => undefined,
  };
}

const opened: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const o of opened.splice(0)) await o.close();
});

async function setup(opts: { mode: ScreenMode; reach?: 'full' | 'controls' }) {
  const home = mkdtempSync(join(tmpdir(), 'patch-scr-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-scr-folder-')));
  const events: WireEvent[] = [];
  let mode = opts.mode;
  let id = 0;
  const d = driver(opts.reach);
  const daemon = new Daemon({
    hostId: 'd1',
    hostName: () => 'Studio Mac',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => Date.now(),
    generateChatId: () => `chat-${++id}`,
    permissionModeDefault: 'default',
    screen: { driver: d, mode: () => mode, setMode: (m) => (mode = m), experimental: () => true },
  });
  const chatId = await daemon.spawner.spawn({ folder, prompt: 'hi' });
  await tick();
  const socketPath = join(home, 'host.sock');
  const app = await buildControl(
    testControlDeps({ localKey: LOCAL_KEY, daemon, jobs: new MemoryJobsStore() }),
  );
  await app.listen({ path: socketPath });
  const server = buildPatchToolsServer({
    hostSocketPath: socketPath,
    chatToken: testChatToken(chatId),
  });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverT), client.connect(clientT)]);
  opened.push({
    close: async () => {
      await client.close();
      await app.close();
      daemon.shutdown();
    },
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { type: string; text?: string; data?: string }[];
    };
    return {
      isError: res.isError === true,
      text: res.content.map((c) => c.text ?? '').join(''),
      res,
    };
  };
  // The other screen tools are listed once the entry tool has answered, as for an agent.
  await call('patch_screen_status');
  events.length = 0;
  return { daemon, events, d, call, chatId, home, mode: () => mode };
}

describe('screen control tools', () => {
  it('status reports reach and apps without asking anyone', async () => {
    const { call, events } = await setup({ mode: 'ask' });
    const r = await call('patch_screen_status');
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.text)).toMatchObject({
      reach: 'full',
      mode: 'ask',
      frontApp: 'Google Chrome',
    });
    expect(events.some((e) => e.type === 'chat.permission_request')).toBe(false);
  });

  it('look and act run straight through when Fully enabled', async () => {
    const { call, d } = await setup({ mode: 'enabled' });
    const look = await call('patch_screen_look');
    expect(JSON.parse(look.text).elements[0]).toMatchObject({ ref: 'e1', name: 'Load unpacked' });
    const act = await call('patch_screen_act', { ref: 'e1', action: 'press' });
    expect(act.isError).toBe(false);
    expect(d.pressed).toEqual(['e1']);
  });

  it('Always ask raises a Screen control card naming the host, and Always allow enables the host', async () => {
    const { call, events, daemon, mode } = await setup({ mode: 'ask' });
    const pending = call('patch_screen_look');
    await tick();
    await tick();
    const req = events.filter((e) => e.type === 'chat.permission_request').at(-1) as unknown as {
      requestId: string;
      request: { tool: string; description?: string };
    };
    expect(req.request.tool).toBe(SCREEN_CONTROL_TOOL);
    expect(req.request.description).toBe('Use the apps, screen, mouse and keyboard on Studio Mac.');
    daemon.permissions.respond({
      requestId: req.requestId,
      decision: 'approve_with_session_allow',
      fromApp: true,
    });
    expect((await pending).isError).toBe(false);
    expect(mode()).toBe('enabled');
  });

  it('Disabled refuses with screen_disabled', async () => {
    const { call } = await setup({ mode: 'disabled' });
    const r = await call('patch_screen_look');
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/screen_disabled|Disabled on this computer/);
  });

  it('a screenshot comes back as an image; without a display it says why', async () => {
    const full = await setup({ mode: 'enabled' });
    const shot = await full.call('patch_screen_screenshot');
    expect(shot.res.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    const noDisplay = await setup({ mode: 'enabled', reach: 'controls' });
    const r = await noDisplay.call('patch_screen_screenshot');
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/No display attached/);
  });

  it('Settings status and Stop come from the same service', async () => {
    const { daemon } = await setup({ mode: 'ask-when-in-use' });
    expect(await daemon.screen.status()).toMatchObject({
      mode: 'ask-when-in-use',
      reach: 'full',
      active: false,
      platform: process.platform,
    });
    expect(daemon.screen.stop()).toBe(false);
  });

  it('chat.state carries the session while the chat has it, and null once it ends', async () => {
    const { call, daemon, events, chatId } = await setup({ mode: 'enabled' });
    await call('patch_screen_look');
    const states = () =>
      events.filter(
        (e) => e.type === 'chat.state' && (e as unknown as { chatId: string }).chatId === chatId,
      ) as unknown as Array<{ screen?: { driver: string; action?: string } | null }>;
    expect(states().at(-1)?.screen).toMatchObject({
      driver: 'agent',
      action: 'Reading the front app',
    });
    daemon.screen.session.drive(chatId, 'stop');
    expect(states().at(-1)?.screen).toBeNull();
    // A state built afresh, as on a host reconnect, says the same.
    expect(daemon.stateEvent.build(chatId)).toMatchObject({ screen: null });
  });

  it('a Stop holds against an agent’s or a wake’s message and is lifted by a person’s', async () => {
    const { call, daemon, chatId, home } = await setup({ mode: 'enabled' });
    await call('patch_screen_look');
    daemon.screen.session.drive(chatId, 'stop');
    const stopped = await call('patch_screen_look');
    expect(stopped.isError).toBe(true);
    expect(stopped.text).toMatch(/screen_stopped|pressed Stop/);

    await daemon.intake.sendInput({
      chatId,
      message: 'wake up',
      localId: 'L-wake',
      origin: 'machine',
    });
    await tick();
    expect((await call('patch_screen_look')).isError).toBe(true);

    // The Stop is on the chat's own record, so a host that restarts still holds it.
    expect(createMetaStore(home).read(chatId)?.screenStopped).toBe(true);
    await daemon.intake.sendInput({
      chatId,
      message: 'carry on',
      localId: 'L-carry',
      fromUser: true,
    });
    await tick();
    expect((await call('patch_screen_look')).isError).toBe(false);
    expect(createMetaStore(home).read(chatId)?.screenStopped).toBe(false);
  });

  it('a subagent’s chat holds the session like any chat: shown, stoppable, ended at rest', async () => {
    const { daemon, events, chatId } = await setup({ mode: 'enabled' });
    const folder = daemon.chatState.require(chatId).folder;
    const sub = await daemon.spawner.spawn({
      folder,
      prompt: 'hi',
      subagent: { parentChatId: chatId, label: 'worker' },
    });
    await tick();
    await daemon.screen.look(sub, {});
    const last = () =>
      (
        events.filter(
          (e) => e.type === 'chat.state' && (e as unknown as { chatId: string }).chatId === sub,
        ) as unknown as Array<{ screen?: unknown }>
      ).at(-1)?.screen;
    expect(last()).toMatchObject({ driver: 'agent' });
    // Its parent does not have it.
    expect(daemon.screen.session.viewOf(chatId)).toBeUndefined();
    daemon.screen.session.drive(sub, 'stop');
    expect(last()).toBeNull();
    await expect(daemon.screen.look(sub, {})).rejects.toThrow(/Stop/);
    await daemon.intake.sendInput({
      chatId: sub,
      message: 'go on',
      localId: 'L-go',
      fromUser: true,
    });
    await tick();
    await daemon.screen.look(sub, {});
    // The turn above came to rest before this call began its session; it ends when the chat next rests.
    chatAtRest(daemon, sub);
    expect(daemon.screen.session.viewOf(sub)).toBeUndefined();
  });

  it('an unnamed chat’s banner reads "New chat"', async () => {
    const { daemon, d, chatId } = await setup({ mode: 'enabled' });
    const folder = daemon.chatState.require(chatId).folder;
    const fresh = await daemon.spawner.spawn({ folder });
    expect(daemon.chatState.get(fresh)?.name).toBeNull();
    await daemon.screen.look(fresh, {});
    expect(d.shown).toEqual([{ driver: 'agent', title: 'New chat' }]);
  });

  it('archiving a chat ends its screen session', async () => {
    const { call, daemon, chatId } = await setup({ mode: 'enabled' });
    await call('patch_screen_look');
    expect(daemon.screen.session.viewOf(chatId)).toBeDefined();
    await daemon.lifecycle.setArchived(chatId, true);
    expect(daemon.screen.session.viewOf(chatId)).toBeUndefined();
  });
});
