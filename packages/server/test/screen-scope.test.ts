// What a wall screen is sent of the account (packages/server/src/caller/sent.ts): what its page draws, whichever way
// an event comes to its socket, and never the account's settings, devices or drafts.

import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { SettingsChangedEvent, WIRE_PROTOCOL_VERSION, type WireEvent } from '@patch/wire';
import { callerRig } from './helpers/caller-rig.js';

const SECRET = 'mcp-secret-value';
type Seen = { type: string } & Record<string, unknown>;

let rig: Awaited<ReturnType<typeof callerRig>>;
let screen: { authorization: string };
let web: { authorization: string };
const sockets: WebSocket[] = [];

beforeEach(async () => {
  rig = await callerRig();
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
