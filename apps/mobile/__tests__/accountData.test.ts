// Whose data is on this phone (spec/12 § Device copies). A refused or expired session loses the
// credential and nothing else; the account is left only by signing out or by pairing as a different
// account, and then everything of the first is gone before the second can read or send.

import * as FileSystem from 'expo-file-system/legacy';
import {
  outbox,
  signOutWarning,
  unsentWork,
  usePresenceStore,
  useGoalDraftStore,
} from '@patch/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/api/rest', () => ({ api: { revoke: vi.fn().mockResolvedValue(undefined) } }));

import { loadCredential, store } from '../src/lib/credential';
import { pairCredential, signOutQuestion } from '../src/lib/accountData';
import { recordingStore } from '../src/lib/recordingStore';
import { deactivateThisDevice } from '../src/lib/signOut';
import { mobileCredentialPlatform } from '../src/lib/restPlatform';
import { resumeOutbox } from '../src/lib/hookGate';
import { useUiStore } from '../src/stores/uiStore';
import { useComposerDraftStore } from '@patch/client';
import { captureSends, resetOutbox } from './testUtils/outbox';
import { __fileNames } from './stubs/expo-file-system';
import { accountId, credentialFor } from './helpers/accountCredential';

const A = accountId('A');
const ROUTE = { kind: 'direct', url: 'https://patch.example' } as const;

const turn = () => ({ chatId: 'c1', text: 'unsent words', files: [], disabledTools: [] });

beforeEach(async () => {
  usePresenceStore.setState({ connection: 'offline' });
  await pairCredential(credentialFor('A'), ROUTE);
});
afterEach(() => resetOutbox());

async function leaveSomethingUnsent(): Promise<void> {
  await outbox.enqueue(turn());
  useComposerDraftStore.getState().setDraft('c1', 'a draft');
  useGoalDraftStore.setState({ drafts: { c1: { base: [], lines: [] } } });
  store().set('patch.goalDraft:c1', '{"base":[],"lines":[]}');
}

const outboxKeys = (): string[] =>
  store()
    .getAllKeys()
    .filter((k) => k.startsWith('outbox/'));

describe('a session the server refuses', () => {
  it('forgets the credential and keeps what the person made', async () => {
    await leaveSomethingUnsent();
    mobileCredentialPlatform.refused('expired', { neverLinked: false });
    expect(loadCredential()).toBeNull();
    expect(outbox.list()).toHaveLength(1);
    expect(outboxKeys()).toHaveLength(1);
    expect(useComposerDraftStore.getState().drafts['c1']).toBe('a draft');
    expect(useGoalDraftStore.getState().drafts['c1']).toBeDefined();
    expect(store().getString('patch.goalDraft:c1')).toBeDefined();
  });

  it('sends the unsent message when the same account signs in again', async () => {
    await leaveSomethingUnsent();
    mobileCredentialPlatform.refused('expired', { neverLinked: false });
    await pairCredential(credentialFor('A'), ROUTE);
    const sent = captureSends();
    usePresenceStore.setState({ connection: 'connected' });
    await resumeOutbox();
    outbox.reconnected();
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0]![1]).toBe('unsent words');
    sent.mockRestore();
  });

  it('is not resumed by a server that only writes the account’s name in its credential', async () => {
    await leaveSomethingUnsent();
    mobileCredentialPlatform.refused('expired', { neverLinked: false });
    await expect(pairCredential(credentialFor('A', 'attacker'), ROUTE)).rejects.toThrow(
      /not signed by/,
    );
    await expect(pairCredential('not.a.credential', ROUTE)).rejects.toThrow(/not signed by/);
    expect(loadCredential()).toBeNull();
    expect(outbox.list()).toHaveLength(1);
  });

  it('is not resumed with a credential the account signed for another device', async () => {
    await leaveSomethingUnsent();
    mobileCredentialPlatform.refused('expired', { neverLinked: false });
    await expect(pairCredential(credentialFor('A', 'A', 'a-wall-screen'), ROUTE)).rejects.toThrow(
      /not made for this phone/,
    );
    expect(loadCredential()).toBeNull();
    expect(outbox.list()).toHaveLength(1);
  });

  it('gives a different account nothing of the first, and sends nothing of it', async () => {
    await leaveSomethingUnsent();
    mobileCredentialPlatform.refused('expired', { neverLinked: false });
    await pairCredential(credentialFor('B'), ROUTE);
    expect(outbox.list()).toHaveLength(0);
    expect(outboxKeys()).toHaveLength(0);
    expect(useComposerDraftStore.getState().drafts).toEqual({});
    expect(useGoalDraftStore.getState().drafts).toEqual({});
    const sent = captureSends();
    usePresenceStore.setState({ connection: 'connected' });
    await resumeOutbox();
    outbox.reconnected();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).not.toHaveBeenCalled();
    sent.mockRestore();
  });
});

describe('files on the phone', () => {
  it('go with the account, except the update the phone fetched for itself', async () => {
    const write = (name: string) =>
      FileSystem.writeAsStringAsync(`${FileSystem.cacheDirectory}${name}`, 'x');
    await Promise.all([
      write('served-1-photo.png'),
      write('read-aloud-1.wav'),
      write('patch-1.2.apk'),
    ]);
    await pairCredential(credentialFor('A'), ROUTE);
    expect(__fileNames()).toHaveLength(3);
    await pairCredential(credentialFor('B'), ROUTE);
    expect(__fileNames()).toEqual([`${FileSystem.cacheDirectory}patch-1.2.apk`]);
  });
});

describe('leaving by hand', () => {
  it('says how much unsent work will be lost, and nothing when there is none', async () => {
    expect(unsentWork()).toBe(0);
    expect(signOutWarning('It is removed.')).toBe('It is removed.');
    await outbox.enqueue(turn());
    expect(unsentWork()).toBe(1);
    expect(signOutWarning('It is removed.')).toBe(
      'It is removed. 1 unsent message or change will be lost.',
    );
    await outbox.enqueue({ ...turn(), text: 'second' });
    expect(signOutWarning('It is removed.')).toBe(
      'It is removed. 2 unsent messages or changes will be lost.',
    );
  });

  it('sweeps the account on sign-out, so the next one finds nothing', async () => {
    await leaveSomethingUnsent();
    await deactivateThisDevice();
    expect(outbox.list()).toHaveLength(0);
    expect(outboxKeys()).toHaveLength(0);
    expect(useGoalDraftStore.getState().drafts).toEqual({});
    await pairCredential(credentialFor('A'), ROUTE);
    expect(outbox.list()).toHaveLength(0);
  });
});

describe('recordings kept on the phone', () => {
  const meta = (id: string, landed = false) => ({
    id,
    accountId: A,
    startedAt: 1,
    target: { key: 'c1', draft: false, label: 'Chat' },
    sendAfter: false,
    landed,
  });
  const keepRecording = async (id: string, landed = false): Promise<void> => {
    await recordingStore.create(meta(id, landed));
    await recordingStore.append(id, new Int16Array(16000));
  };

  it('are counted in the sign-out question when their words have not landed', async () => {
    await keepRecording('r1');
    await keepRecording('r2', true);
    expect(await signOutQuestion('It is removed.')).toBe(
      'It is removed. 1 recording not yet turned into words will be lost.',
    );
  });

  it('that cannot be counted are said, and the question is still asked', async () => {
    const all = vi
      .spyOn(recordingStore, 'all')
      .mockRejectedValueOnce(new Error('storage unreadable'));
    useUiStore.setState({ errors: [] });
    expect(await signOutQuestion('It is removed.')).toBe(
      'It is removed. The recordings on this device could not be counted.',
    );
    expect(JSON.stringify(useUiStore.getState().errors)).toContain('storage unreadable');
    all.mockRestore();
  });

  it('go with the account on sign-out', async () => {
    await keepRecording('r1');
    await deactivateThisDevice();
    expect(await recordingStore.list(A)).toEqual([]);
  });

  it('go when a different account pairs, and stay when the same one does', async () => {
    await keepRecording('r1');
    await pairCredential(credentialFor('A'), ROUTE);
    expect(await recordingStore.list(A)).toHaveLength(1);
    await pairCredential(credentialFor('B'), ROUTE);
    expect(await recordingStore.list(A)).toEqual([]);
  });

  it('stay when the session is refused', async () => {
    await keepRecording('r1');
    mobileCredentialPlatform.refused('expired', { neverLinked: false });
    expect(await recordingStore.list(A)).toHaveLength(1);
  });
});
