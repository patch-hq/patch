import { Replays } from '../../src/control/caller.js';
import { chatToken } from '../../src/control/caller.js';
import type { ControlDeps } from '../../src/control/deps.js';
import { testGate } from './gate.js';
import { loopbackServer } from './loopbackServer.js';

const notWired = (name: string): never => {
  throw new Error(`${name} not wired in this test`);
};

/** A function dep that fails loudly when a test reaches it without supplying it. */
const fn = (name: string) => () => notWired(name);

/** An object dep (the daemon, the jobs store...) that fails on the first property a test did not supply. */
const obj = <T>(name: string): T =>
  new Proxy(
    {},
    { get: (_t, prop) => (typeof prop === 'symbol' ? undefined : notWired(`${name}.${prop}`)) },
  ) as T;

const CHAT_TOKEN_SECRET = Buffer.alloc(32, 7);

/** The token the test host gives `chatId`: what its tools server and its in-chat CLI present. */
export const testChatToken = (chatId: string, epoch = 0, restricted = false): string =>
  chatToken(CHAT_TOKEN_SECRET, chatId, epoch, restricted);

/** The headers of a control call made as `chatId`. */
export const chatAuth = (chatId: string) => ({
  authorization: `Bearer ${testChatToken(chatId)}`,
});

const stubs: Omit<ControlDeps, 'logger' | 'rateLimiter'> = {
  localKey: 'test-local-key',
  chatTokenFor: (chatId, restricted) => testChatToken(chatId, 0, restricted),
  replays: new Replays(),
  daemon: obj('daemon'),
  // The devices and the signed-in browser start on Allow, so a call to them goes through here as it does there.
  gate: testGate('deny', [], { devices: 'allow', browser: 'allow' }),
  // Sinks and settings whose neutral value is what a test always meant by leaving them out.
  emitWire: () => undefined,
  spawnViaServer: fn('spawnViaServer'),
  heldAccounts: fn('heldAccounts'),
  sendToViaServer: fn('sendToViaServer'),
  stopViaServer: fn('stopViaServer'),
  snoozeViaServer: fn('snoozeViaServer'),
  peekFromServer: fn('peekFromServer'),
  historyFromServer: fn('historyFromServer'),
  listAccountChats: fn('listAccountChats'),
  searchAccountChats: fn('searchAccountChats'),
  getActivity: fn('getActivity'),
  getHostLog: fn('getHostLog'),
  serverApi: fn('serverApi'),
  jobs: obj('jobs'),
  webhooks: obj('webhooks'),
  timers: fn('timers'),
  publishArtifact: fn('publishArtifact'),
  artifactData: obj('artifactData'),
  padRequest: fn('padRequest'),
  meetingAgentEdit: fn('meetingAgentEdit'),
  host: obj('host'),
  onShutdown: fn('onShutdown'),
  accountsRpc: fn('accountsRpc'),
  serverEvents: obj('serverEvents'),
  toolPromptOverrides: fn('toolPromptOverrides'),
  screens: fn('screens'),
  experimentalPhoneControl: () => false,
  agentsCanCall: () => true,
  serverOrigin: () => 'https://patch.test',
  interruptOpenCall: async () => false,
  endOpenCall: fn('endOpenCall'),
  playCallClip: fn('playCallClip'),
  callChatNamed: fn('callChatNamed'),
  switchOpenCall: fn('switchOpenCall'),
  serverLink: obj('serverLink'),
  deviceLogs: obj('deviceLogs'),
};

/**
 * Full control deps for a test: what it supplies, and a stub that throws "not wired in this test" for the rest.
 * Given a daemon, send, stop and spawn go through a server that hands them back to it.
 */
export function testControlDeps(overrides: Partial<ControlDeps> = {}): ControlDeps {
  const { daemon, heldAccounts } = overrides;
  const server = daemon
    ? loopbackServer(daemon, (model) => heldAccounts?.(model).map((a) => a.id) ?? [])
    : {};
  return { ...stubs, ...server, ...overrides };
}
