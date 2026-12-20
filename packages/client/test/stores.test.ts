import { beforeEach, describe, expect, it } from 'vitest';
import {
  isDictatedSend,
  markDictatedSend,
  useMigrationStore,
  useModelSwitchStore,
  useSignInStore,
} from '../src/index.js';

describe('dictated sends', () => {
  it('remembers the sends dictation made by themselves', () => {
    markDictatedSend('a');
    expect(isDictatedSend('a')).toBe(true);
    expect(isDictatedSend('b')).toBe(false);
  });
});

describe('migration store', () => {
  it('holds the status it is given and clears it', () => {
    const status = {
      phase: 'chats',
      chatsDone: 1,
      chatsTotal: 2,
      bytesDone: 3,
      bytesTotal: 4,
      tick: 0,
    };
    useMigrationStore.getState().set(status as never);
    expect(useMigrationStore.getState().status).toBe(status);
    useMigrationStore.getState().set(null);
    expect(useMigrationStore.getState().status).toBeNull();
  });
});

describe('model switch store', () => {
  beforeEach(() => useModelSwitchStore.setState({ marks: {} }));

  it('marks a switch and keeps the model the chat started on across later picks', () => {
    const { choose } = useModelSwitchStore.getState();
    choose('c', 'opus', 'sonnet', 3);
    choose('c', 'sonnet', 'haiku', 3);
    expect(useModelSwitchStore.getState().marks['c']).toEqual({
      from: 'opus',
      to: 'haiku',
      userCount: 3,
    });
  });

  it('cancels the mark when the original model is chosen again', () => {
    const { choose } = useModelSwitchStore.getState();
    choose('c', 'opus', 'sonnet', 3);
    choose('c', 'sonnet', 'opus', 3);
    expect(useModelSwitchStore.getState().marks).toEqual({});
  });

  it('clears one chat, and leaves the store alone for a chat with no mark', () => {
    const { choose, clear } = useModelSwitchStore.getState();
    choose('c', 'opus', 'sonnet', 1);
    const before = useModelSwitchStore.getState();
    clear('other');
    expect(useModelSwitchStore.getState()).toBe(before);
    clear('c');
    expect(useModelSwitchStore.getState().marks).toEqual({});
  });
});

describe('sign-in store', () => {
  const row = (id: string) => ({ id, label: id, expiresAt: 1 });
  beforeEach(() => useSignInStore.getState().reset());

  it('adds a request once, whatever the number of times it is announced', () => {
    useSignInStore.getState().add(row('a'));
    useSignInStore.getState().add({ ...row('a'), label: 'newer' });
    expect(useSignInStore.getState().requests).toEqual([{ ...row('a'), label: 'newer' }]);
  });

  it('replaces the list with what the server says is pending', () => {
    useSignInStore.getState().add(row('a'));
    useSignInStore.getState().replace([row('b')], useSignInStore.getState().seq);
    expect(useSignInStore.getState().requests).toEqual([row('b')]);
    useSignInStore.getState().replace([], useSignInStore.getState().seq);
    expect(useSignInStore.getState().requests).toEqual([]);
  });

  it('keeps a request that arrived live after the list was cut, and drops one that was already there', () => {
    useSignInStore.getState().add(row('old'));
    const since = useSignInStore.getState().seq;
    useSignInStore.getState().add(row('late'));
    useSignInStore.getState().replace([row('listed')], since);
    expect(useSignInStore.getState().requests.map((r) => r.id)).toEqual(['listed', 'late']);
  });

  it('removes a resolved request', () => {
    useSignInStore.getState().replace([row('a'), row('b')], 0);
    useSignInStore.getState().remove('a');
    expect(useSignInStore.getState().requests).toEqual([row('b')]);
  });
});
