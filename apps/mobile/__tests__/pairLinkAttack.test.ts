// A link must not be able to move a phone to someone else's server
// (spec/15 § Push notifications, Links). No link pairs the phone app. For
// `patch-voice://pair` on Patch Voice the question shows only a parsed address,
// a paired phone is never offered another server, and what would be lost is said.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Application from 'expo-application';
import { encodePairingUri } from '@patch/wire';
import { __clearAllMmkv } from './stubs/mmkv';
import { __getLastAlert, __clearLastAlert } from './stubs/react-native';
import { FakeWebSocket, installFakeWebSocket, restoreWebSocket } from './testUtils/fakeWebSocket';
import { clearRoute, getRoute, setRoute } from '../src/config';
import { loadCredential, saveCredential } from '../src/lib/credential';
import { useUiStore } from '../src/stores/uiStore';

vi.mock('../src/lib/bootstrap', () => ({
  bootstrap: vi.fn(async () => undefined),
  teardown: vi.fn(),
}));
const pairWithCode = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../src/lib/pairing', () => ({ pairWithCode }));

import { redirectSystemPath } from '../app/+native-intent';
import { openLink, openPushLink } from '../src/lib/openLink';

const setId = (id: string): void =>
  (Application as unknown as { __setApplicationId(id: string): void }).__setApplicationId(id);
const credentialLink = (server: string): string =>
  `patch://pair?credential=a.b.c&server=${encodeURIComponent(server)}`;
const voiceLink = (code: string): string => `patch-voice://pair?code=${encodeURIComponent(code)}`;
const fromSystem = (path: string): unknown => redirectSystemPath({ path, initial: false });
const errors = (): string[] => useUiStore.getState().errors.map((e) => e.message);

/** The phone is paired with its own server. */
function paired(): void {
  saveCredential('working.cred.x');
  setRoute({ kind: 'direct', url: 'https://home.test' });
}

/** The attack left no trace: nothing asked, nothing dialled, the pairing as it was. */
function expectNothingHappened(): void {
  expect(__getLastAlert()).toBeNull();
  expect(FakeWebSocket.instances).toHaveLength(0);
  expect(pairWithCode).not.toHaveBeenCalled();
  expect(loadCredential()).toBe('working.cred.x');
  expect(getRoute()).toEqual({ kind: 'direct', url: 'https://home.test' });
}

beforeEach(() => {
  __clearAllMmkv();
  clearRoute();
  __clearLastAlert();
  pairWithCode.mockClear();
  installFakeWebSocket();
  useUiStore.setState({ errors: [], conditions: [] });
  setId('dev.patchhq.app');
});

afterEach(() => {
  restoreWebSocket();
  FakeWebSocket.reset();
});

describe('the phone app', () => {
  it.each([
    ['the system', fromSystem],
    ['a chat', openLink],
    ['a push', openPushLink],
  ])('refuses patch://pair from %s, without asking or repeating its credential', (_from, open) => {
    paired();
    open(credentialLink('https://attacker.test'));
    expect(errors()).toEqual(['Couldn’t open page']);
    expect(JSON.stringify(useUiStore.getState().errors)).not.toContain('a.b.c');
    expectNothingHappened();
  });

  it('does not take Patch Voice’s link, or repeat its code', () => {
    paired();
    fromSystem(voiceLink('patch-pair://home.test?nonce=n0nce'));
    expect(JSON.stringify(useUiStore.getState().errors)).not.toContain('n0nce');
    expectNothingHappened();
  });
});

describe('Patch Voice', () => {
  beforeEach(() => setId('dev.patchhq.voice'));
  const relay = { url: 'wss://relay.test', channel: 'c', serverKey: 'k' };

  it.each([
    ['another server', encodePairingUri({ nonce: 'n', server: 'https://attacker.test' })],
    [
      'its own server over plain http',
      encodePairingUri({ nonce: 'n', server: 'http://home.test' }),
    ],
    ['a relayed server', encodePairingUri({ nonce: 'n', relay })],
    ['a spoofed address', 'patch-pair://home.test@attacker.test?nonce=n'],
    ['a spoofed relay', 'patch-pair://?nonce=n&relay=wss://home.test@attacker.test&ch=c&pk=k'],
  ])('refuses a link to %s while paired', (_what, code) => {
    paired();
    fromSystem(voiceLink(code));
    expect(errors()).toEqual(['Pairing link refused']);
    expectNothingHappened();
  });

  it.each([
    'home.test@attacker.test',
    'home.test:x@attacker.test',
    'attacker.test\\@home.test',
    'attacker.test/home.test',
    'attacker.test#home.test',
    'attacker.test home.test',
  ])('refuses %s, which is not a plain address, without asking', (host) => {
    fromSystem(voiceLink(`patch-pair://${host}?nonce=n`));
    expect(errors()).toEqual(['Pairing link refused']);
    expect(__getLastAlert()).toBeNull();
  });

  it('does not pair when the phone was paired elsewhere while the question was up', () => {
    fromSystem(voiceLink(encodePairingUri({ nonce: 'n', server: 'https://attacker.test' })));
    const pair = __getLastAlert()!.buttons!.find((b) => b.text === 'Pair')!;
    paired();
    pair.onPress?.();
    expect(pairWithCode).not.toHaveBeenCalled();
    expect(errors()).toEqual(['Pairing link refused']);
  });

  it('says what a different account would lose, on a phone that holds one', () => {
    const link = voiceLink('patch-pair://HOME.test:443?nonce=n');
    fromSystem(link);
    expect(__getLastAlert()!.message).toBe(
      'A link wants to pair this phone with https://home.test.',
    );
    paired();
    fromSystem(link);
    expect(__getLastAlert()!.message).toMatch(
      /^A link wants to pair this phone with https:\/\/home\.test\. .*removed, including messages and recordings not sent yet\.$/,
    );
  });

  it.each([
    ['directly', { kind: 'direct', url: 'https://home.test' }, { server: 'https://home.test' }],
    ['through the same relay', { kind: 'relay', relay }, { relay }],
  ] as const)('still pairs again with the server it reaches %s', (_how, route, to) => {
    saveCredential('working.cred.x');
    setRoute(route);
    const code = encodePairingUri({ nonce: 'n', ...to });
    fromSystem(voiceLink(code));
    __getLastAlert()!
      .buttons!.find((b) => b.text === 'Pair')!
      .onPress?.();
    expect(pairWithCode).toHaveBeenCalledWith(code);
  });
});
