// The TV's bedtime changed on a call with the Manager: asked about as its tool asks.

import pino from 'pino';
import { expect, it, vi } from 'vitest';
import { MANAGER_CHAT_ID } from '../src/audio/chatLookup.js';
import { createChatVoiceWiring, type ChatVoiceWiringDeps } from '../src/chatVoiceWiring.js';
import { testGate } from './helpers/gate.js';

it('asks a person to move the TV’s bedtime, and nobody to read it', async () => {
  const screens = vi.fn(async () => 'ok');
  const wiring = createChatVoiceWiring({
    settings: {},
    serverAsk: { screens },
    logger: pino({ level: 'silent' }),
  } as unknown as ChatVoiceWiringDeps);
  const gate = testGate('deny');
  wiring.attach({} as never, gate as never);
  await wiring.managerVoice.quick('tv_limits', {});
  expect(gate.asked).toEqual([]);
  await wiring.managerVoice.quick('tv_limits', { start: '23:30' }).catch(() => undefined);
  const uses = [
    {
      request: 'device.show',
      subject: { screen: 'TV', shows: expect.stringContaining('Bedtime from 23:30') },
    },
  ];
  expect(gate.asked).toEqual([{ chatId: MANAGER_CHAT_ID, uses }]);
  expect(screens).toHaveBeenCalledTimes(1);
});
