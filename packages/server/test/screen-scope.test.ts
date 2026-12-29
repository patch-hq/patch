// What a surface that is no person's app is sent of the account (packages/server/src/caller/sent.ts): a wall screen,
// what its page draws, whichever way an event comes to its socket, and never the account's settings, devices or
// drafts; and a screen, Patch Voice or a terminal, only what is listed for it of a computer's report.

import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import {
  AuthOkEvent,
  HostInfoEvent,
  SettingsChangedEvent,
  WIRE_PROTOCOL_VERSION,
  type WireEvent,
} from '@patch/wire';
import type { MoveService } from '../src/server-move/service.js';
import { callerRig } from './helpers/caller-rig.js';

const SECRET = 'mcp-secret-value';
const MOVE = {
  moveId: 'm1',
  state: 'copying',
  targetHostId: 'd1',
  targetName: 'move-target',
  steps: [],
  cancellable: true,
};
type Seen = { type: string } & Record<string, unknown>;

let rig: Awaited<ReturnType<typeof callerRig>>;
let screen: { authorization: string };
let web: { authorization: string };
const sockets: WebSocket[] = [];

beforeEach(async () => {
  rig = await callerRig({
    moves: { attach() {}, hostConnected() {}, record: () => MOVE } as unknown as MoveService,
  });
  screen = await rig.surface('screen');
  web = await rig.surface('web');
  const kept = await rig.app.inject({
    method: 'PATCH',
    url: '/api/settings/shared',
    headers: web,
    payload: {
      harnessMcpServers: [
        {
          name: 'notes',
          enabled: true,
          voice: false,
          command: 'notes',
          args: [],
          env: { T: SECRET },
        },
      ],
      callSoundVolume: 40,
      voiceTrustedDevices: ['srf-screen'],
    },
  });
  expect(kept.statusCode, kept.body).toBe(200);
  for (const chatId of ['shown', 'other'])
    await rig.hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId, folder: '/work' });
  await rig.app.listen({ port: 0, host: '127.0.0.1' });
});
afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  await rig.close();
});

async function open({ authorization }: { authorization: string }) {
  const { port } = rig.app.server.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  sockets.push(ws);
  const seen: Seen[] = [];
  ws.on('message', (d) => {
    const event = JSON.parse(d.toString()) as Seen;
    seen.push(event);
    if (event.type === 'auth.challenge') ws.send(JSON.stringify({ type: 'auth.proof' }));
  });
  await new Promise<void>((r) => ws.once('open', () => r()));
  const put = (event: object) => ws.send(JSON.stringify(event));
  put({
    type: 'hello',
    clientType: 'surface-web',
    clientVersion: '0',
    auth: authorization.slice('Bearer '.length),
    protocol: WIRE_PROTOCOL_VERSION,
    deviceId: `d-${authorization.slice(-6)}`,
    deviceName: 'Kitchen',
  });
  await expect.poll(() => seen.map((e) => e.type)).toContain('auth.ok');
  return { seen, put, types: () => seen.map((e) => e.type) };
}

it('hears the chat it shows, calls and which chats there are, and none of the rest of the account', async () => {
  const wall = await open(screen);
  const person = await open(web);
  wall.put({ type: 'chat.focus_change', chatId: 'shown' });
  await expect
    .poll(() => rig.hostLink.sent.some((s) => s.event.type === 'chat.focus_change'))
    .toBe(true);

  const words = (chatId: string, content: string, seq: number): WireEvent =>
    ({ type: 'chat.message', chatId, role: 'user', content, seq }) as WireEvent;
  await rig.hostLink.emit(words('shown', 'words on the wall', 1));
  await rig.hostLink.emit(words('other', 'private words', 1));
  rig.connections.sendToAll({
    type: 'composer_draft.list',
    drafts: [{ chatId: 'shown', text: 'secret draft', updatedAt: 1 }],
  });
  rig.connections.sendToAll({ type: 'tasks.state', areas: [], tasks: [] });
  // The last thing sent, so everything before it has come or was not sent.
  rig.connections.sendToAll({ type: 'host.offline', hostId: 'd1' });

  await expect.poll(person.types).toContain('host.offline');
  await expect.poll(wall.types).toContain('host.offline');
  const told = JSON.stringify(wall.seen);
  expect(told).toContain('words on the wall');
  for (const secret of ['private words', 'secret draft', SECRET])
    expect(told).not.toContain(secret);
  expect(wall.types()).not.toContain('tasks.state');
  expect(JSON.stringify(person.seen)).toContain('secret draft');
});

it('is given the settings its page uses, and the default for every other, by socket and by request', async () => {
  const wall = await open(screen);
  const patched = await rig.app.inject({
    method: 'PATCH',
    url: '/api/settings/shared',
    headers: web,
    payload: { callSoundVolume: 70 },
  });
  expect(patched.statusCode).toBe(200);
  await expect
    .poll(() => wall.seen.filter((e) => e.type === 'settings.changed').at(-1))
    .toMatchObject({ settings: { callSoundVolume: 70, voiceTrustedDevices: ['srf-screen'] } });
  // The page's own store takes the event only whole.
  const event = wall.seen.filter((e) => e.type === 'settings.changed').at(-1);
  expect(SettingsChangedEvent.safeParse(event).error).toBeUndefined();

  for (const url of ['/api/settings', '/api/settings/shared']) {
    const mine = await rig.app.inject({ method: 'GET', url, headers: web });
    expect(mine.statusCode, url).toBe(200);
    const theirs = await rig.app.inject({ method: 'GET', url, headers: screen });
    expect(theirs.body, url).not.toContain(SECRET);
  }
  const read = await rig.app.inject({ method: 'GET', url: '/api/settings', headers: screen });
  expect(read.json()).toMatchObject({ preferences: { callSoundVolume: 70 }, devices: [] });
  expect(JSON.stringify(wall.seen)).not.toContain(SECRET);
});

it('gives a terminal, whose credential an agent can read, no secret in the settings, and lets it change them without losing one', async () => {
  const terminal = await rig.surface('terminal');
  const cli = await open(terminal);
  type Headers = typeof web;
  const patch = (headers: Headers, payload: object) =>
    rig.app.inject({ method: 'PATCH', url: '/api/settings/shared', headers, payload });
  const read = async (headers: Headers) =>
    (await rig.app.inject({ url: '/api/settings/shared', headers })).json().settings;
  const claude = { env: { K: 'claude-env-value' }, cleanupPeriodDays: 7 };
  expect((await patch(web, { claudeSettingsJson: JSON.stringify(claude) })).statusCode).toBe(200);
  await expect.poll(() => JSON.stringify(cli.seen)).toContain('cleanupPeriodDays');
  for (const url of ['/api/settings', '/api/settings/shared']) {
    const theirs = await rig.app.inject({ url, headers: terminal });
    expect(theirs.body, url).toContain('cleanupPeriodDays');
    for (const secret of [SECRET, 'claude-env-value']) {
      expect(theirs.body, url).not.toContain(secret);
      expect(JSON.stringify(cli.seen)).not.toContain(secret);
    }
  }

  // What it was given, written back with one thing changed in each.
  const { harnessMcpServers: servers } = await read(terminal);
  const wrote = await patch(terminal, {
    harnessMcpServers: [{ ...servers[0], enabled: false }],
    claudeSettingsJson: '{"cleanupPeriodDays":9}',
  });
  expect(wrote.statusCode, wrote.body).toBe(200);
  const kept = await read(web);
  expect(kept.harnessMcpServers).toMatchObject([
    { name: 'notes', enabled: false, command: 'notes', env: { T: SECRET } },
  ]);
  expect(JSON.parse(kept.claudeSettingsJson)).toEqual({ ...claude, cleanupPeriodDays: 9 });
  const renamed = await patch(terminal, { harnessMcpServers: [{ ...servers[0], name: 'other' }] });
  expect(renamed.statusCode).toBe(400);
  // A person at an app is shown the env, so leaving it out takes it away.
  await patch(web, { claudeSettingsJson: '{}' });
  expect((await read(web)).claudeSettingsJson).toBe('{}');
});

/** A computer's report, with a field that no list of what a surface is given knows. */
const REPORT = {
  type: 'host.host',
  hostId: 'd1',
  hostName: 'Studio',
  platform: 'darwin',
  arch: 'arm64',
  hostVersion: '1.2.3',
  updateAvailable: false,
  permissionModeDefault: 'auto',
  backends: [],
  components: [],
  voiceLocal: { whisper: true, parakeet: false, kokoro: false },
  voiceCatalog: {},
  voiceUsage: {
    monthUsd: 0,
    monthCalls: 0,
    allUsd: 0,
    allCalls: 0,
    monthTokens: 0,
    allTokens: 0,
    monthSubscriptionTokens: 0,
    allSubscriptionTokens: 0,
    monthCredits: 0,
    allCredits: 0,
  },
  autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
  questionExpiry: false,
  questionExpirySeconds: 60,
  harnessMemoryEnabled: true,
  claudeMcp: [
    {
      name: 'crm',
      origin: { file: 'settings' },
      server: { command: 'crm-command', args: ['--key', 'in-args'], env: { K: 'in-env' } },
      remoteUrl: 'https://mcp.test/?key=in-url',
      on: true,
    },
  ],
  mcpTools: {},
  awsProfiles: [{ name: 'aws-profile' }],
  chatFolders: { manager: '/home/private-folder' },
  keepAwakeOnAc: false,
  addedLater: 'a-new-field',
} as unknown as WireEvent;
const ACCOUNT = {
  type: 'host.account',
  hostId: 'd1',
  backendId: 'codex',
  connected: false,
  accountEmail: 'owner@example.com',
  login: { requestId: 'l1', status: 'pending', url: 'https://sign.in/', code: 'login-code' },
} as WireEvent;
const MCP_TARGET = ['crm-command', 'in-args', 'in-env', 'in-url'];
const PRIVATE = [
  ...MCP_TARGET,
  'aws-profile',
  'private-folder',
  'a-new-field',
  'owner@example.com',
  'login-code',
  'move-target',
];

it("tells a computer's private report to a person's app alone, in the greeting and as it changes", async () => {
  rig.hostLink.addOnlineHost('d1');
  await rig.host('d1');
  await rig.hostLink.emit(REPORT, 'd1');
  await rig.hostLink.emit(ACCOUNT, 'd1');
  const told = {
    web: await open(web),
    screen: await open(screen),
    voice: await open(await rig.surface('voice-app')),
    terminal: await open(await rig.surface('terminal')),
  };
  rig.connections.sendToAll(REPORT);
  rig.connections.sendToAll(ACCOUNT);
  rig.connections.sendToAll({ type: 'signin.requested', request: { id: 'q1' } } as never);
  rig.connections.sendToAll({ type: 'signin.resolved', id: 'q1', outcome: 'denied' } as never);
  rig.connections.sendToAll({ type: 'host.offline', hostId: 'd1' });
  for (const { types } of Object.values(told)) await expect.poll(types).toContain('host.offline');
  const heard = (who: keyof typeof told, type?: string) =>
    JSON.stringify(told[who].seen.filter((e) => type === undefined || e.type === type));

  for (const type of ['auth.ok', 'host.host']) {
    for (const word of MCP_TARGET) expect(heard('web', type), `${type} ${word}`).toContain(word);
  }
  for (const word of PRIVATE) {
    expect(heard('web'), word).toContain(word);
    expect(heard('screen'), word).not.toContain(word);
    expect(heard('voice'), word).not.toContain(word);
  }
  // A terminal works the account, so it has the rest, with Claude Code's servers by name.
  for (const word of MCP_TARGET) expect(heard('terminal'), word).not.toContain(word);
  expect(heard('terminal')).toContain('aws-profile');
  expect(heard('web')).toContain('signin.requested');
  for (const who of ['screen', 'voice', 'terminal'] as const) {
    expect(heard(who), who).not.toContain('"signin.');
  }
  // What is left is still an event an app reads, with what a call and the page draw.
  for (const who of ['screen', 'voice'] as const) {
    const of = (type: string) => told[who].seen.find((e) => e.type === type);
    expect(HostInfoEvent.safeParse(of('host.host')).error, who).toBeUndefined();
    expect(AuthOkEvent.safeParse(of('auth.ok')).error, who).toBeUndefined();
    expect(of('host.host')).toMatchObject({ hostName: 'Studio', voiceLocal: { whisper: true } });
  }
});

it('is sent no event, and no field of a chat, that nobody listed for it', async () => {
  const wall = await open(screen);
  wall.put({ type: 'chat.focus_change', chatId: 'shown' });
  await expect
    .poll(() => rig.hostLink.sent.some((s) => s.event.type === 'chat.focus_change'))
    .toBe(true);
  const row = { type: 'chat.state', chatId: 'shown', name: 'Shown' };
  rig.connections.sendToAll({ type: 'chat.added_later', chatId: 'shown' } as never);
  rig.connections.sendToAll({ ...row, reminder: 'private', addedLater: 1 } as never);
  rig.connections.sendToAll({ type: 'host.offline', hostId: 'd1' });
  await expect.poll(wall.types).toContain('host.offline');
  expect(wall.types()).not.toContain('chat.added_later');
  expect(wall.seen.filter((e) => e.type === 'chat.state').at(-1)).toEqual(row);

  await rig.chatState.settled();
  const rowFor = async (headers: { authorization: string }) =>
    (await rig.app.inject({ method: 'GET', url: '/api/chats', headers })).json().chats[0];
  expect(await rowFor(web)).toHaveProperty('reminder');
  expect(await rowFor(screen)).not.toHaveProperty('reminder');
  expect(await rowFor(screen)).toHaveProperty('folder', '/work');
});

it("a start put on a person's socket cannot say an agent or another chat made it", async () => {
  rig.hostLink.addOnlineHost('d1');
  await rig.host('d1');
  const person = await open(web);
  const start = { type: 'chat.spawn_request', hostId: 'd1', folder: '/work', prompt: 'go' };
  person.put({
    ...start,
    source: { kind: 'chat', chatId: 'other', title: null },
    parentChatId: 'other',
    nextSeq: 90,
    disabledTools: ['Bash'],
  });
  const sent = () => rig.hostLink.sent.find((s) => s.event.type === 'chat.spawn_request')?.event;
  await expect.poll(sent).toBeDefined();
  expect(sent()).toEqual({ ...start, chatId: expect.any(String) });
});
