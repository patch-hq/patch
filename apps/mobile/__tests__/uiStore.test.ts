// stores/uiStore.ts — banner errors + transient notices (the wire-decoder and
// several lib modules push failures here so the user sees something rather
// than a silent skip).

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useUiStore } from '../src/stores/uiStore';
import { __clearAllMmkv } from './stubs/mmkv';
import { testTitle } from './helpers/errorTitle';

beforeEach(() => {
  __clearAllMmkv();
  useUiStore.setState({
    errors: [],
    conditions: [],
    diagnosticsOpen: false,
    diagnosticsBlockingClosed: false,
    attentionOnly: false,
    stateFilter: 'all',
    grouping: 'project',
  });
});

describe('uiStore', () => {
  it('a condition error is raised once while it lasts and taken down when it ends', () => {
    const s = useUiStore.getState;
    s().pushError(testTitle('Server out of date'), { condition: 'serverTooOld' });
    s().pushError(testTitle('Something else'));
    s().dismissError(s().errors[0]!.id);
    // Still the same condition: dismissed stays dismissed.
    s().pushError(testTitle('Server out of date'), { condition: 'serverTooOld' });
    expect(s().errors.map((e) => e.message)).toEqual(['Something else']);
    s().endCondition('serverTooOld');
    s().pushError(testTitle('Server out of date'), { condition: 'serverTooOld' });
    expect(s().errors.map((e) => e.message)).toEqual(['Something else', 'Server out of date']);
    s().endCondition('serverTooOld');
    expect(s().errors.map((e) => e.message)).toEqual(['Something else']);
  });

  // A server too old to renew answers every authenticated call 401: "Couldn't
  // load settings — unauthenticated" beside "Server out of date" repeats the
  // symptom as a second problem. The condition owns the failures it causes.
  it('a failure an active condition causes raises no toast of its own', () => {
    const s = useUiStore.getState;
    const unauthenticated = (): Error =>
      Object.assign(new Error('unauthenticated'), { status: 401 });
    // Before the condition is known: the failure shows, and goes once it is.
    s().pushError(testTitle('Couldn’t load projects'), { detail: unauthenticated() });
    s().pushError(testTitle('Couldn’t load chats'), {
      detail: Object.assign(new Error('boom'), { status: 500 }),
    });
    s().pushError(testTitle('Server out of date'), { condition: 'serverTooOld' });
    expect(s().errors.map((e) => e.message)).toEqual(['Couldn’t load chats', 'Server out of date']);
    // While it lasts: no toast for what it causes, and other failures still show.
    s().pushError(testTitle('Couldn’t load settings'), { detail: unauthenticated() });
    s().pushError(testTitle('Save failed'), { detail: new Error('disk full') });
    expect(s().errors.map((e) => e.message)).toEqual([
      'Couldn’t load chats',
      'Server out of date',
      'Save failed',
    ]);
    expect(s().errors.find((e) => e.message === 'Save failed')?.detail).toBe('disk full');
    // Once it ends, the same failure is a problem of its own again.
    s().endCondition('serverTooOld');
    s().pushError(testTitle('Couldn’t load settings'), { detail: unauthenticated() });
    expect(s().errors.map((e) => e.message)).toContain('Couldn’t load settings');
  });

  it('setGrouping persists the standing choice and updates state', async () => {
    useUiStore.getState().setGrouping('status');
    expect(useUiStore.getState().grouping).toBe('status');
    const { store } = await import('../src/lib/credential');
    expect(store().getString('patch.sidebar.grouping')).toBe('status');
  });

  it('pushError appends a new error with an id + timestamp', () => {
    useUiStore.getState().pushError(testTitle('boom'));
    const errors = useUiStore.getState().errors;
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ message: 'boom' });
    expect(typeof errors[0]!.id).toBe('number');
    expect(typeof errors[0]!.at).toBe('number');
  });

  it('pushError appends (does not replace) across multiple calls, with unique ids', () => {
    useUiStore.getState().pushError(testTitle('first'));
    useUiStore.getState().pushError(testTitle('second'));
    const errors = useUiStore.getState().errors;
    expect(errors.map((e) => e.message)).toEqual(['first', 'second']);
    expect(errors[0]!.id).not.toBe(errors[1]!.id);
  });

  it('pushError with a message already showing keeps one toast', () => {
    useUiStore.getState().pushError(testTitle('socket dropped'));
    const before = useUiStore.getState().errors;
    useUiStore.getState().pushError(testTitle('socket dropped'));
    useUiStore.getState().pushError(testTitle('socket dropped'));
    const after = useUiStore.getState().errors;
    expect(after.map((e) => e.message)).toEqual(['socket dropped']);
    expect(after[0]!.id).toBe(before[0]!.id);
  });

  it('pushError keeps two toasts whose detail differs', () => {
    useUiStore.getState().pushError(testTitle('Couldn’t save'), { detail: 'disk full' });
    useUiStore.getState().pushError(testTitle('Couldn’t save'), { detail: 'read-only' });
    expect(useUiStore.getState().errors).toHaveLength(2);
  });

  it('pushNotice and pushOk add info and ok toasts', () => {
    useUiStore.getState().pushNotice('Already sent');
    useUiStore.getState().pushOk('Copied', 'work.txt');
    expect(useUiStore.getState().errors.map((e) => [e.level, e.message, e.detail])).toEqual([
      ['info', 'Already sent', undefined],
      ['ok', 'Copied', 'work.txt'],
    ]);
  });

  it('dismissError removes only the matching error by id', () => {
    useUiStore.getState().pushError(testTitle('first'));
    useUiStore.getState().pushError(testTitle('second'));
    const [first, second] = useUiStore.getState().errors;
    useUiStore.getState().dismissError(first!.id);
    const remaining = useUiStore.getState().errors;
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.id).toBe(second!.id);
  });

  it('dismissError with an unknown id is a no-op', () => {
    useUiStore.getState().pushError(testTitle('first'));
    useUiStore.getState().dismissError(999999);
    expect(useUiStore.getState().errors).toHaveLength(1);
  });

  it('setDiagnosticsOpen toggles the on-demand overlay', () => {
    useUiStore.getState().setDiagnosticsOpen(true);
    expect(useUiStore.getState().diagnosticsOpen).toBe(true);
    useUiStore.getState().setDiagnosticsOpen(false);
    expect(useUiStore.getState().diagnosticsOpen).toBe(false);
  });

  it('closeDiagnosticsBlocking latches for the session — it never flips back on its own', () => {
    expect(useUiStore.getState().diagnosticsBlockingClosed).toBe(false);
    useUiStore.getState().closeDiagnosticsBlocking();
    expect(useUiStore.getState().diagnosticsBlockingClosed).toBe(true);
    useUiStore.getState().setDiagnosticsOpen(true);
    useUiStore.getState().setDiagnosticsOpen(false);
    expect(useUiStore.getState().diagnosticsBlockingClosed).toBe(true);
  });

  // The Chats tab view dropdown (spec/15 § Chats tab) persists its choice —
  // picking Unread/Working/Waiting on you/Failed is a standing choice, the
  // same as batch mode already is.
  describe('setAttentionOnly / setStateFilter persistence', () => {
    it('persists attentionOnly across a fresh module load', async () => {
      useUiStore.getState().setAttentionOnly(true);
      vi.resetModules();
      const fresh = await import('../src/stores/uiStore');
      expect(fresh.useUiStore.getState().attentionOnly).toBe(true);
    });

    it('persists stateFilter across a fresh module load', async () => {
      useUiStore.getState().setStateFilter('failed');
      vi.resetModules();
      const fresh = await import('../src/stores/uiStore');
      expect(fresh.useUiStore.getState().stateFilter).toBe('failed');
    });

    it('a missing or garbled stateFilter reads back as "all"', async () => {
      const { store } = await import('../src/lib/credential');
      store().set('patch.sidebar.stateFilter', 'nonsense');
      vi.resetModules();
      const fresh = await import('../src/stores/uiStore');
      expect(fresh.useUiStore.getState().stateFilter).toBe('all');
    });
  });
});
