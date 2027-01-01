import { expect, it } from 'vitest';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { leftByRecovery } from '../src/left-by-recovery.js';

it('names every setting that runs a program, sends what is said elsewhere, or lets an agent act unasked', () => {
  const left = (settings: object, chats: { chatId: string; groups: string[] }[] = []) =>
    leftByRecovery({
      hooks: { list: () => [] },
      jobs: { list: () => [], listAddresses: () => [] },
      settings: { current: () => ({ ...DEFAULT_SHARED_SETTINGS, ...settings }) },
      levels: { list: () => chats },
    } as never);
  const theirs = left(
    {
      acpAgents: [{ id: 'x', label: 'Helper', command: '/tmp/x', args: ['--go'] }],
      modelEndpoints: [{ id: 'm', label: 'Mine', baseUrl: 'https://models.example' }],
      voiceAppAddress: 'https://voice.example',
      voiceTrustedDevices: ['speaker'],
      agentAccess: { patch: 'allow', accounts: 'ask', browser: 'ask', devices: 'ask' },
    },
    [{ chatId: 'c1', groups: ['patch', 'browser'] }],
  );
  expect(theirs).toMatchObject({
    'Agents that run a command': ['Helper: /tmp/x --go'],
    'Model endpoints': ['Mine: https://models.example'],
    'Patch Voice address': ['https://voice.example'],
    'Voice devices taken for you': ['speaker'],
    'Agent access set to Allow': ['Control Patch'],
    'Chats allowed more than once': ['c1: Control Patch, Use my signed-in browser'],
  });
  expect(Object.values(left({})).flat()).toEqual([]);
});
