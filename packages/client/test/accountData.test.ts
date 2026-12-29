import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OWNER_KEY,
  api,
  submitChange,
  createAccountStore,
  isOtherAccount,
  leaveAccount,
  outbox,
  platform,
  recordOwner,
  setOwner,
  signOutWarning,
  unsentWork,
  usePresenceStore,
} from '../src/index.js';
import { CHANGES_IN_FLIGHT } from '@patch/outbox';
import { memory } from './memory.js';

const turn = (text = 'unsent words') => ({ chatId: 'c1', text, files: [], disabledTools: [] });
const DEVICE = ['patch.theme'];

beforeEach(() => {
  memory.clear();
  usePresenceStore.setState({ connection: 'offline' });
});
afterEach(() => {
  for (const e of outbox.turns()) outbox.discard(e.chatId, e.localId);
});

describe('whose data this is', () => {
  it('is another account when the owner differs, is unknown, or the credential names none', () => {
    expect(isOtherAccount('a')).toBe(true);
    setOwner('a');
    expect(isOtherAccount('a')).toBe(false);
    expect(isOtherAccount('b')).toBe(true);
    expect(isOtherAccount(undefined)).toBe(true);
  });

  it('is recorded once for a device that was signed in before it was kept, and never over another', () => {
    recordOwner(undefined);
    expect(memory.has(OWNER_KEY)).toBe(false);
    recordOwner('a');
    expect(memory.get(OWNER_KEY)).toBe('a');
    recordOwner('b');
    expect(memory.get(OWNER_KEY)).toBe('a');
    setOwner(undefined);
    expect(memory.has(OWNER_KEY)).toBe(false);
  });
});

describe('leaving the account', () => {
  it('drops its unsent work, stores and keys, and keeps what describes the device', async () => {
    await outbox.enqueue(turn());
    const store = createAccountStore<{ n: number }>(() => ({ n: 0 }));
    store.setState({ n: 3 });
    memory.set('patch.theme', 'dark');
    memory.set('patch.composerDraft:c1', 'a draft');
    memory.set(OWNER_KEY, 'a');

    leaveAccount([...DEVICE, OWNER_KEY]);

    expect(outbox.list()).toHaveLength(0);
    expect(store.getState().n).toBe(0);
    expect(memory.get('patch.theme')).toBe('dark');
    expect(memory.get(OWNER_KEY)).toBe('a');
    expect(memory.has('patch.composerDraft:c1')).toBe(false);
    expect(platform().storage.keys('outbox/')).toEqual([]);
  });
});

describe('unsent work', () => {
  it('is counted, and a sign-out question says so only when there is some', async () => {
    expect(signOutWarning('It goes.')).toBe('It goes.');
    await outbox.enqueue(turn());
    expect(unsentWork()).toBe(1);
    expect(signOutWarning('It goes.')).toBe('It goes. 1 unsent message or change will be lost.');
    await outbox.enqueue(turn('second'));
    expect(signOutWarning('It goes.')).toBe('It goes. 2 unsent messages or changes will be lost.');
  });

  it('counts the recordings kept on the device that are not yet words', async () => {
    expect(signOutWarning('It goes.', 1)).toBe(
      'It goes. 1 recording not yet turned into words will be lost.',
    );
    expect(signOutWarning('It goes.', 3)).toBe(
      'It goes. 3 recordings not yet turned into words will be lost.',
    );
    await outbox.enqueue(turn());
    expect(signOutWarning('It goes.', 2)).toBe(
      'It goes. 1 unsent message or change and 2 recordings not yet turned into words will be lost.',
    );
  });

  it('counts the minutes of meeting audio the host does not have yet', () => {
    expect(signOutWarning('It goes.', 0, 600)).toBe(
      'It goes. 10 min of meeting audio not yet sent will be lost.',
    );
    expect(signOutWarning('It goes.', 1, 5)).toBe(
      'It goes. 1 recording not yet turned into words and 1 min of meeting audio not yet sent will be lost.',
    );
  });
});

describe('leaving the account while changes wait for a place to be sent', () => {
  it('sends none of them under the next account’s credential', async () => {
    usePresenceStore.setState({ connection: 'connected' });
    const open: (() => void)[] = [];
    const pin = vi.spyOn(api, 'pinChat').mockImplementation(
      () =>
        new Promise<never>((resolve) => {
          open.push(() => resolve({} as never));
        }),
    );
    for (let i = 0; i < CHANGES_IN_FLIGHT + 3; i++) {
      await submitChange('chat.pin', { chatId: `p${i}`, pinned: true });
    }
    await vi.waitFor(() => expect(pin).toHaveBeenCalledTimes(CHANGES_IN_FLIGHT));
    leaveAccount([...DEVICE, OWNER_KEY]);
    for (const finish of open) finish();
    await new Promise((r) => setTimeout(r, 20));
    expect(pin).toHaveBeenCalledTimes(CHANGES_IN_FLIGHT);
    expect(outbox.list()).toEqual([]);
    pin.mockRestore();
  });
});
