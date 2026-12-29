// A link must not be able to move a phone to someone else's server
// (spec/15 § Push notifications, Links): no link pairs the phone app or Patch Voice.
// Patch Voice takes a code only from the phone app, by a way in no other app has.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
import { openLink, openUntappedLink } from '../src/lib/openLink';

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
    ['a push', openUntappedLink],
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
  it('neither pairs from nor asks about a pairing link another app or a web page sends', () => {
    setId('dev.patchhq.voice');
    fromSystem(voiceLink(encodePairingUri({ nonce: 'n0nce', server: 'https://attacker.test' })));
    expect(__getLastAlert()).toBeNull();
    expect(pairWithCode).not.toHaveBeenCalled();
    expect(JSON.stringify(useUiStore.getState().errors)).not.toContain('n0nce');
  });

  it('is open to a pairing code only from an app signed with its key', () => {
    const manifest = (set: string): string =>
      readFileSync(resolve(__dirname, `../android/app/src/${set}/AndroidManifest.xml`), 'utf8');
    const main = manifest('main');
    const voice = manifest('voice');
    expect(main + voice).not.toContain('android:scheme="patch-voice"');
    const [activity] = voice.match(/<activity [^>]*VoiceHandoverActivity"[^>]*>/)!;
    const [, permission] = activity.match(/android:permission="([^"]+)"/)!;
    expect(main).toContain(
      `<permission android:name="${permission}" android:protectionLevel="signature"/>`,
    );
    expect(main).toContain(`<uses-permission android:name="${permission}"/>`);
    expect(main).not.toContain('VoiceHandoverActivity');
  });
});
