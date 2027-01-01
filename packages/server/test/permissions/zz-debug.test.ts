import { expect, it } from 'vitest';
import { AGENT_ACCESS_PROTOCOL, type WireEvent } from '@patch/wire';
import { callerRig } from '../helpers/caller-rig.js';
it('x', async () => {
  const rig = await callerRig({ hostAnswerWaitMs: 10 });
  rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL;
  await rig.host('host-a');
  rig.hostLink.addOnlineHost('host-a');
  await rig.hostLink.emit({ type: 'chat.spawned', hostId: 'host-a', chatId: 'chat-a', folder: '/work' } as WireEvent, 'host-a');
  const res = await Promise.race([
    rig.bridge('host-a', 'GET', '/api/folders/browse?hostId=host-a&dir=%2Fwork&unheardOf=yes', undefined, 'chat-a').catch((e) => 'ERR ' + e.message),
    new Promise((r) => setTimeout(() => r('TIMEOUT'), 4000)),
  ]);
  console.log('RES', JSON.stringify(rig.hostLink.sent.map((s) => s.event))); console.log('RES', JSON.stringify(res), JSON.stringify(rig.hostLink.sent.map((s) => s.event.type)));
  expect(1).toBe(1);
});
