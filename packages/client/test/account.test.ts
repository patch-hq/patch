// The account-level state every surface mirrors: cards, timers, notifications, the keys it holds, linked chats.

import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SHARED_SETTINGS, renewalProofMessage } from '@patch/wire';
import type { ChatJobTick } from '@patch/wire/jobs';
import {
  ApiError,
  accountKeys,
  adoptLinkedDraft,
  api,
  configureClient,
  configureDrafts,
  credentialRenewal,
  draftLinkedChat,
  formatEvery,
  formatWakeCountdown,
  isAskOutstanding,
  linkedChatError,
  pressAskDone,
  pressAskReject,
  refreshJobTicks,
  registerAccountStateEvents,
  soonestTick,
  tickCountdown,
  tickProgress,
  tickSchedule,
  useAccountKeys,
  useCardsStore,
  useChatJobTicks,
  useNewChatDraftStore,
  useNotificationsStore,
  usePreferencesStore,
  useTimersStore,
  type Connection,
  type JobTickState,
} from '../src/index.js';
import { attachments, platformBase, toasts } from './memory.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount<T>(hook: () => T): { current: () => T; unmount: () => void } {
  let value!: T;
  const Probe = (): null => {
    value = hook();
    return null;
  };
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(createElement(Probe));
  });
  return { current: () => value, unmount: () => act(() => root.unmount()) };
}

beforeEach(() => {
  configureClient(platformBase);
  vi.restoreAllMocks();
});

describe('cards and timers', () => {
  it('hold what the server sends, and say a failed action', async () => {
    useCardsStore.getState().apply([{ id: 'k' } as never]);
    expect(useCardsStore.getState().cards).toHaveLength(1);
    useTimersStore.getState().apply([{ id: 't' } as never]);
    expect(useTimersStore.getState().timers).toHaveLength(1);

    const dismiss = vi.spyOn(api, 'dismissCard').mockResolvedValue({ ok: true });
    await useCardsStore.getState().dismiss('k');
    expect(dismiss).toHaveBeenCalledWith('k');
    const act_ = vi.spyOn(api, 'timerAction').mockResolvedValue({ ok: true, message: '' });
    await useTimersStore.getState().act({ action: 'stop', id: 't' } as never);
    expect(act_).toHaveBeenCalledWith({ action: 'stop', id: 't' });
    expect(toasts.errors).toHaveLength(0);

    dismiss.mockRejectedValue(new Error('no'));
    act_.mockRejectedValue(new Error('no'));
    await useCardsStore.getState().dismiss('k');
    await useTimersStore.getState().act({ action: 'stop', id: 't' } as never);
    expect(toasts.errors).toHaveLength(2);
  });
});

describe('notifications', () => {
  beforeEach(() => useNotificationsStore.getState()._reset());

  it('loads items and unread, and takes the server’s answer on markRead', async () => {
    vi.spyOn(api, 'getNotifications').mockResolvedValue({
      items: [{ id: 'a' }],
      unread: 1,
    } as never);
    await useNotificationsStore.getState().load();
    expect(useNotificationsStore.getState()).toMatchObject({ unread: 1, error: null });

    const read = vi
      .spyOn(api, 'markNotificationsRead')
      .mockResolvedValue({ items: [], unread: 0 } as never);
    await useNotificationsStore.getState().markRead({ all: true });
    expect(read).toHaveBeenCalledWith({ all: true });
    expect(useNotificationsStore.getState().unread).toBe(0);
  });

  it('surfaces a failure instead of showing an empty list as truth', async () => {
    vi.spyOn(api, 'getNotifications').mockRejectedValue(new Error('HTTP 500'));
    await useNotificationsStore.getState().load();
    expect(useNotificationsStore.getState().error).toBe('HTTP 500');
    vi.spyOn(api, 'markNotificationsRead').mockRejectedValue(new Error('HTTP 502'));
    await useNotificationsStore.getState().markRead({ ids: ['a'] });
    expect(useNotificationsStore.getState().error).toBe('HTTP 502');
  });
});

describe('account events', () => {
  it('own the four lists the server re-sends whole', () => {
    const handlers = new Map<string, (event: never) => void>();
    registerAccountStateEvents({
      own: (type: string, h: never) => handlers.set(type, h),
      onLink: () => undefined,
    } as never as Connection);
    expect([...handlers.keys()].sort()).toEqual([
      'cards.changed',
      'notifications.changed',
      'settings.changed',
      'timers.changed',
    ]);
    handlers.get('timers.changed')!({ timers: [{ id: 't' }] } as never);
    handlers.get('cards.changed')!({ cards: [{ id: 'k' }] } as never);
    handlers.get('settings.changed')!({
      version: 4,
      settings: { addressWord: 'w' },
      secrets: {},
      hosts: [],
    } as never);
    const load = vi.spyOn(useNotificationsStore.getState(), 'load').mockResolvedValue();
    handlers.get('notifications.changed')!({} as never);
    expect(useTimersStore.getState().timers).toEqual([{ id: 't' }]);
    expect(useCardsStore.getState().cards).toEqual([{ id: 'k' }]);
    expect(usePreferencesStore.getState().shared?.version).toBe(4);
    expect(load).toHaveBeenCalled();
  });
});

describe('asking the user', () => {
  it('knows an ask is outstanding only for a declared question', () => {
    expect(isAskOutstanding(undefined)).toBe(false);
    const row = (statusKind: string | null): never =>
      ({
        statusKind,
        statusDeclared: true,
        statusSummary: 'plug it in',
        chatStatus: { state: 'waiting_for_user' },
        pendingPermissions: [],
      }) as never;
    expect(isAskOutstanding(row('question'))).toBe(true);
    expect(isAskOutstanding(row(null))).toBe(false);
  });

  it('asks the server, and says it when that fails', async () => {
    const done = vi.spyOn(api, 'askDone').mockResolvedValue({ ok: true });
    const reject = vi.spyOn(api, 'askReject').mockResolvedValue({ ok: true });
    pressAskDone('c1');
    pressAskReject('c1');
    expect(done).toHaveBeenCalledWith('c1');
    expect(reject).toHaveBeenCalledWith('c1');
    done.mockRejectedValue(new Error('no'));
    reject.mockRejectedValue(new Error('no'));
    pressAskDone('c1');
    pressAskReject('c1');
    await vi.waitFor(() => expect(toasts.errors).toHaveLength(2));
  });
});

describe('the keys the account holds', () => {
  beforeEach(() => usePreferencesStore.getState().forget());

  it('are unknown until the settings have loaded', () => {
    expect(accountKeys()).toBeNull();
    expect(mount(useAccountKeys).current()).toBeNull();
    usePreferencesStore.getState().apply({
      version: 1,
      settings: DEFAULT_SHARED_SETTINGS,
      secrets: { providerKeys: [{ id: 'groq', set: true }] },
      hosts: [],
    } as never);
    expect(accountKeys()).toMatchObject({ groq: true });
    expect(mount(useAccountKeys).current()).toMatchObject({ groq: true });
  });
});

describe('linked chats', () => {
  beforeEach(() => {
    configureDrafts({
      attachments: attachments.useComposerAttachmentStore,
      holds: () => false,
      newChatRoute: (id) => `/new?draft=${id}`,
    });
  });

  const draft = { id: 'd1', updatedAt: 5, text: '', folder: '/f' } as never;

  it('holds the draft before saying where it opens', async () => {
    const applied = vi.spyOn(useNewChatDraftStore.getState(), 'applyUpdated');
    expect(adoptLinkedDraft(draft)).toBe('/new?draft=d1');
    expect(applied).toHaveBeenCalled();

    const cont = vi.spyOn(api, 'continueChat').mockResolvedValue({ draft });
    expect(await draftLinkedChat('c1', 'opus')).toBe('/new?draft=d1');
    expect(cont).toHaveBeenLastCalledWith('c1', { model: 'opus' });
    await draftLinkedChat('c1');
    expect(cont).toHaveBeenLastCalledWith('c1', {});
  });

  it('reads the server’s sentence for a refusal', () => {
    expect(linkedChatError(new ApiError(409, 'busy', { message: 'Wait a moment' }))).toBe(
      'Wait a moment',
    );
    expect(linkedChatError(new ApiError(409, 'busy', {}))).toBe('busy');
    expect(linkedChatError(new Error('plain'))).toBe('plain');
  });
});

describe('credential renewal', () => {
  const saved: string[] = [];
  const keys = {
    loadCredential: () => 'old.jwt.sig',
    saveCredential: (c: string) => void saved.push(c),
    devicePublicKey: () => 'pub',
    sign: (m: string) => `signed:${m}`,
  };

  it('proves the device key and keeps the new credential, reading a 403 as final', async () => {
    const renew = vi.spyOn(api, 'renewCredential').mockResolvedValue({ credential: 'new.jwt.sig' });
    const { renew: renewNow, ensureDeviceKey } = credentialRenewal(keys);
    expect(await renewNow(() => 1_800_000_000_000)).toEqual({ kind: 'renewed' });
    expect(saved).toEqual(['new.jwt.sig']);
    expect(renew).toHaveBeenCalledWith({
      credential: 'old.jwt.sig',
      at: 1_800_000_000,
      signature: `signed:${renewalProofMessage('old.jwt.sig', 1_800_000_000)}`,
    });

    renew.mockRejectedValue(new ApiError(403, 'revoked', { error: 'revoked' }));
    expect(await renewNow()).toEqual({ kind: 'refused', reason: 'revoked' });
    renew.mockRejectedValue(new Error('offline'));
    expect((await renewNow()).kind).toBe('failed');

    const bind = vi
      .spyOn(api, 'registerDeviceKey')
      .mockResolvedValue({ credential: 'bound.jwt.sig' });
    expect(await ensureDeviceKey(() => 1_800_000_000_000)).toBe(true);
    expect(bind).toHaveBeenCalled();
    expect(saved.at(-1)).toBe('bound.jwt.sig');
  });
});

describe('scheduled job ticks', () => {
  const job = (over: Partial<ChatJobTick> = {}): ChatJobTick => ({
    jobId: 'j1',
    name: 'Resume',
    trigger: 'cron',
    schedule: '*/5 * * * *',
    nextFireAt: 1_000_000 + 134_000,
    periodMs: 300_000,
    ...over,
  });

  it('words a wake, a cadence and a countdown', () => {
    expect(formatWakeCountdown(0)).toBe('now');
    expect(formatWakeCountdown(3_700_000)).toBe('in 1h 1m');
    expect(formatWakeCountdown(65_000)).toBe('in 1m 5s');
    expect(formatWakeCountdown(60_000)).toBe('in 1m');
    expect(formatWakeCountdown(5_000)).toBe('in 5s');
    expect(formatEvery(3_600_000)).toBe('1h');
    expect(formatEvery(5_400_000)).toBe('1h 30m');
    expect(formatEvery(90_000)).toBe('1m 30s');
    expect(formatEvery(300_000)).toBe('5m');
    expect(formatEvery(45_000)).toBe('45s');
    expect(tickCountdown(134_000, 0)).toBe('2m 14s');
    expect(tickCountdown(0, 5)).toBe('now');
    expect(tickSchedule(job())).toBe('every 5m');
    expect(tickSchedule(job({ schedule: '0 */2 * * *' }))).toBe('every 2h');
    expect(tickSchedule(job({ schedule: '0 9 * * 1' }))).toBe('0 9 * * 1');
    expect(tickSchedule(job({ trigger: 'recurrence', schedule: 'daily' }))).toBeTypeOf('string');
  });

  it('computes progress, clamped, and picks the soonest', () => {
    expect(tickProgress(job({ nextFireAt: 150_000, periodMs: 300_000 }), 0)).toBe(0.5);
    expect(tickProgress(job({ nextFireAt: 100, periodMs: 300_000 }), 10_000)).toBe(1);
    expect(tickProgress(job({ periodMs: null }), 0)).toBeNull();
    expect(tickProgress(job({ nextFireAt: null }), 0)).toBeNull();
    expect(tickProgress(job({ periodMs: 0 }), 0)).toBeNull();
    expect(
      soonestTick([job({ jobId: 'a', nextFireAt: 9 }), job({ jobId: 'b', nextFireAt: 3 })])?.jobId,
    ).toBe('b');
    expect(soonestTick([job({ nextFireAt: null })])).toBeNull();
  });

  describe('the shared poll', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('fetches while something watches, shares one entry, and stops when the last watcher leaves', async () => {
      const ticks = vi.spyOn(api, 'chatJobTicks').mockResolvedValue({ jobs: [job()] });
      const first = mount(() => useChatJobTicks('c1'));
      const second = mount(() => useChatJobTicks('c1'));
      await act(async () => {});
      expect(ticks).toHaveBeenCalledTimes(1);
      expect(first.current().jobs).toHaveLength(1);
      expect(second.current().loaded).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(ticks).toHaveBeenCalledTimes(2);
      first.unmount();
      second.unmount();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(ticks).toHaveBeenCalledTimes(2);
      refreshJobTicks('c1');
      expect(ticks).toHaveBeenCalledTimes(2);
    });

    it('says why the jobs could not be had', async () => {
      const states: JobTickState[] = [];
      const ticks = vi.spyOn(api, 'chatJobTicks').mockRejectedValue(new Error('boom'));
      const view = mount(() => useChatJobTicks('c2'));
      await act(async () => {});
      states.push(view.current());
      ticks.mockResolvedValue({} as never);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      states.push(view.current());
      expect(states[0]).toMatchObject({ error: 'boom', loaded: true });
      expect(states[1]?.error).toMatch(/no jobs list/);
      view.unmount();
    });
  });
});

describe('settings load', () => {
  it('starts on every greeting, and overlapping reads share one request', async () => {
    let greeted!: () => void;
    registerAccountStateEvents({
      own: () => undefined,
      onLink: (hooks: { authenticated: () => void }) => (greeted = hooks.authenticated),
    } as never as Connection);
    const read = vi
      .spyOn(api, 'settings')
      .mockResolvedValue({ preferences: { addressWord: 'w' } } as never);
    greeted();
    greeted();
    await usePreferencesStore.getState().load();
    expect(read).toHaveBeenCalledTimes(1);
    greeted();
    await usePreferencesStore.getState().load();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
