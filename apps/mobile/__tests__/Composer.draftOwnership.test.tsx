// spec/15 § Composer — unsent composer text is OWNED by the chat it was typed
// in (same contract as web, spec/14 § Composer): re-opening that chat restores
// it, another chat never shows it, a successful send drops it, and it survives
// the app being killed because it lives in MMKV.
//
// deliveryTracker.submit is spied out: this is about what the composer keeps,
// not about delivery.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { __emitKeyboardEvent } from './stubs/react-native';
import { findHost, byLabel, byType, renderRN, update, flushMicrotasks } from './testUtils/render';
import {
  type ConnectionState,
  type HostLinkState,
  useChatStore,
  usePresenceStore,
  getComposerDraft,
  setComposerDraft,
  clearComposerDraft,
  useComposerDraftStore,
} from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { captureSends } from './testUtils/outbox';
import { __clearAllMmkv } from './stubs/mmkv';

// Message hooks have their own tests (Composer.hooks.test.tsx); here the check passes.
vi.mock('../src/lib/hookCheck', async (orig) => ({
  ...(await orig<typeof import('../src/lib/hookCheck')>()),
  checkHooks: async () => ({ decision: 'pass' as const, results: [] }),
}));

vi.mock('../src/api/rest', () => ({
  api: {
    skills: vi.fn().mockResolvedValue({ skills: [] }),
    uploadAttachment: vi.fn(),
  },
}));

import { Composer } from '../src/components/Composer';

function setPresence(connection: ConnectionState, daemon: HostLinkState): void {
  usePresenceStore.setState({
    connection,
    hostOnline: daemon === 'online',
    hostsSeeded: daemon !== 'unknown',
    accountId: null,
    surfaceId: null,
  });
}

let submitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  __clearAllMmkv();
  useComposerDraftStore.getState()._reset();
  setPresence('connected', 'online');
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  submitSpy = captureSends();
});

afterEach(() => {
  submitSpy.mockRestore();
});

describe('composerDraft store', () => {
  it('keeps one entry per chat and reads back exactly what was typed', () => {
    setComposerDraft('c1', 'text for one');
    setComposerDraft('c2', 'text for two');
    expect(getComposerDraft('c1')).toBe('text for one');
    expect(getComposerDraft('c2')).toBe('text for two');
  });

  it('a chat with nothing typed reads empty, never another chat s text', () => {
    setComposerDraft('c1', 'text for one');
    expect(getComposerDraft('c_never_typed_in')).toBe('');
  });

  it('emptying the composer drops the entry rather than storing an empty string', () => {
    setComposerDraft('c1', 'typed');
    setComposerDraft('c1', '');
    expect(getComposerDraft('c1')).toBe('');
  });

  it('clearDraft drops only the named chat', () => {
    setComposerDraft('c1', 'one');
    setComposerDraft('c2', 'two');
    clearComposerDraft('c1');
    expect(getComposerDraft('c1')).toBe('');
    expect(getComposerDraft('c2')).toBe('two');
  });
});

describe('Composer — per-chat draft ownership', () => {
  it('seeds the input from the chat s stored draft', () => {
    setComposerDraft('c1', 'left here earlier');
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('left here earlier');
  });

  it('writes what is typed back to that chat s entry, and only that one', () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    findHost(r.root, byType('TextInput')).props['onChangeText']('unsent for c1');
    update(r, <Composer chatId="c1" folder="work" />);

    expect(getComposerDraft('c1')).toBe('unsent for c1');
    expect(getComposerDraft('c2')).toBe('');
  });

  it('re-opening the chat restores its text; the other chat shows its own', () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    findHost(r.root, byType('TextInput')).props['onChangeText']('unsent for c1');
    update(r, <Composer chatId="c1" folder="work" />);

    // Switch to c2 in the SAME instance — the worst case, where the component
    // is reused rather than remounted, and the one a `key` would have hidden.
    update(r, <Composer chatId="c2" folder="work" />);
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');

    findHost(r.root, byType('TextInput')).props['onChangeText']('unsent for c2');
    update(r, <Composer chatId="c2" folder="work" />);

    update(r, <Composer chatId="c1" folder="work" />);
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('unsent for c1');
    // Switching away must not have overwritten c2's own text with c1's.
    expect(getComposerDraft('c2')).toBe('unsent for c2');
  });

  it('a fresh mount of the chat restores its text (survives the app being killed)', () => {
    const first = renderRN(<Composer chatId="c1" folder="work" />);
    findHost(first.root, byType('TextInput')).props['onChangeText']('still here later');
    update(first, <Composer chatId="c1" folder="work" />);

    const second = renderRN(<Composer chatId="c1" folder="work" />);
    expect(findHost(second.root, byType('TextInput')).props['value']).toBe('still here later');
  });

  it('a successful send clears the entry', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    const input = findHost(r.root, byType('TextInput'));
    input.props['onChangeText']('send me');
    update(r, <Composer chatId="c1" folder="work" />);

    findHost(r.root, byLabel('Send message')).props['onPress']();
    await flushMicrotasks();
    update(r, <Composer chatId="c1" folder="work" />);

    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(getComposerDraft('c1')).toBe('');
    expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
  });

  describe('server-owned live sync (spec/14 § Composer, spec/15 § Composer)', () => {
    // An update marked with the time of the write it answers is the server saying a newer edit won over what is typed here.
    it('re-opening the chat shows a draft that arrived from another surface while it was closed', () => {
      const r = renderRN(<Composer chatId="c1" folder="work" />);
      update(r, <Composer chatId="c2" folder="work" />);
      useComposerDraftStore.getState().applyDraftUpdated('c1', 'typed elsewhere', Date.now());
      update(r, <Composer chatId="c1" folder="work" />);
      expect(findHost(r.root, byType('TextInput')).props['value']).toBe('typed elsewhere');
    });

    it('a focused composer is not clobbered by an incoming update — applied only on blur', () => {
      const r = renderRN(<Composer chatId="c1" folder="work" />);
      const input = findHost(r.root, byType('TextInput'));
      input.props['onChangeText']('still typing');
      update(r, <Composer chatId="c1" folder="work" />);
      input.props['onFocus']();

      useComposerDraftStore
        .getState()
        .applyDraftUpdated('c1', 'from another surface', Date.now(), undefined, Date.now());
      update(r, <Composer chatId="c1" folder="work" />);
      expect(findHost(r.root, byType('TextInput')).props['value']).toBe('still typing');

      findHost(r.root, byType('TextInput')).props['onBlur']();
      update(r, <Composer chatId="c1" folder="work" />);
      expect(findHost(r.root, byType('TextInput')).props['value']).toBe('from another surface');
    });

    it('a clear from another surface, held while focused, empties the composer on blur', () => {
      const r = renderRN(<Composer chatId="c1" folder="work" />);
      const input = findHost(r.root, byType('TextInput'));
      input.props['onChangeText']('about to vanish');
      update(r, <Composer chatId="c1" folder="work" />);
      input.props['onFocus']();

      useComposerDraftStore.getState().applyDraftCleared('c1', Date.now(), undefined, Date.now());
      update(r, <Composer chatId="c1" folder="work" />);
      expect(findHost(r.root, byType('TextInput')).props['value']).toBe('about to vanish');

      findHost(r.root, byType('TextInput')).props['onBlur']();
      update(r, <Composer chatId="c1" folder="work" />);
      expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
    });

    it('hiding the keyboard drops focus, so a clear held for another surface applies', () => {
      const r = renderRN(<Composer chatId="c1" folder="work" />);
      const input = findHost(r.root, byType('TextInput'));
      input.props['onChangeText']('sent from the other device');
      update(r, <Composer chatId="c1" folder="work" />);
      input.props['onFocus']();
      update(r, <Composer chatId="c1" folder="work" />);

      useComposerDraftStore.getState().applyDraftCleared('c1', Date.now(), undefined, Date.now());
      update(r, <Composer chatId="c1" folder="work" />);
      expect(findHost(r.root, byType('TextInput')).props['value']).toBe(
        'sent from the other device',
      );

      // Android back: the keyboard goes, the TextInput keeps focus unless told otherwise.
      __emitKeyboardEvent('keyboardDidHide');
      update(r, <Composer chatId="c1" folder="work" />);
      expect(useComposerDraftStore.getState().isFocused('c1')).toBe(false);
      expect(findHost(r.root, byType('TextInput')).props['value']).toBe('');
    });
  });
});
