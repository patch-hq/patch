// Composer layout (spec/15 § Composer): the text input owns the FULL width of
// its own row and every action button lives on a SECOND row beneath it, with
// send pushed to the right edge.
//
// This is a structural test, not a pixel one: it asserts the parentage and the
// ordering of the two rows, which is exactly what "the buttons moved below the
// text box, send stays right" means in a flexbox tree. A screenshot cannot run
// in the suite; this can.

import React from 'react';
import { seedSettings } from './testUtils/settingsFixtures';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ReactTestInstance } from 'react-test-renderer';
import { findHost, findAllHost, queryHost, byLabel, byTestId, renderRN } from './testUtils/render';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { useVoiceStore } from '../src/stores/voiceStore';
import {
  type ConnectionState,
  type HostLinkState,
  useChatStore,
  usePresenceStore,
  useComposerDraftStore,
} from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { captureSends } from './testUtils/outbox';
import { __clearAllMmkv } from './stubs/mmkv';
import { DICTATION_FADE_BANDS } from '../src/lib/composerHeight';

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

let submitSpy: ReturnType<typeof captureSends>;

beforeEach(() => {
  seedSettings();
  __clearAllMmkv();
  useComposerDraftStore.getState()._reset();
  setPresence('connected', 'online');
  useVoiceStore.setState({
    voiceNoteChatId: null,
    voiceNoteState: 'idle',
    voiceNoteMode: 'tap',
    voiceNoteTranscript: '',
  });
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  submitSpy = captureSends();
});

afterEach(() => {
  submitSpy.mockRestore();
});

/** True when `needle` is `root` or sits somewhere beneath it. */
function contains(root: ReactTestInstance, needle: ReactTestInstance): boolean {
  if (root === needle) return true;
  return root.findAll((i) => i === needle).length > 0;
}

describe('Composer — two-row layout', () => {
  it('renders an input row and a separate actions row, in that order', () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    const inputRow = findHost(r.root, byTestId('composer-input-row'));
    const actionsRow = findHost(r.root, byTestId('composer-actions-row'));

    // Siblings, not nested: the actions row is NOT inside the input row.
    expect(contains(inputRow, actionsRow)).toBe(false);
    expect(contains(actionsRow, inputRow)).toBe(false);

    // The actions row is rendered AFTER the input row — i.e. below it in a
    // column-flow container.
    const rows = findAllHost(
      r.root,
      (i) =>
        i.props['testID'] === 'composer-input-row' || i.props['testID'] === 'composer-actions-row',
    );
    expect(rows.map((i) => i.props['testID'])).toEqual([
      'composer-input-row',
      'composer-actions-row',
    ]);
  });

  it('puts the mic inside the text field, riding its bottom-right corner', () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    const inputRow = findHost(r.root, byTestId('composer-input-row'));
    const actionsRow = findHost(r.root, byTestId('composer-actions-row'));
    const mic = findHost(r.root, byLabel('Dictate into message'));
    expect(contains(inputRow, mic)).toBe(true);
    expect(contains(actionsRow, mic)).toBe(false);
    expect(mic.props['style']).toMatchObject({ position: 'absolute' });
  });

  it('leaves the mic out while experimental features are off', () => {
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS } });
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    expect(queryHost(r.root, byTestId('composer-mic'))).toBeNull();
  });

  it('holds the + and the mic inside the input row, and send on the actions row', () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    const inputRow = findHost(r.root, byTestId('composer-input-row'));
    const actionsRow = findHost(r.root, byTestId('composer-actions-row'));
    expect(contains(inputRow, findHost(r.root, byLabel('Add to message')))).toBe(true);
    expect(contains(inputRow, findHost(r.root, byTestId('composer-mic')))).toBe(true);
    expect(contains(actionsRow, findHost(r.root, byLabel('Send message')))).toBe(true);
    expect(contains(inputRow, findHost(r.root, byLabel('Send message')))).toBe(false);
  });

  it('keeps Send at the RIGHT of the actions row, behind a flexible spacer', () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    const actionsRow = findHost(r.root, byTestId('composer-actions-row'));
    const spacer = findHost(r.root, byTestId('composer-actions-spacer'));
    expect(spacer.props['style']).toMatchObject({ flex: 1 });
    const ordered = actionsRow.findAll(
      (i) =>
        typeof i.type === 'string' &&
        (i.props['testID'] === 'composer-settings-row' ||
          i.props['testID'] === 'composer-actions-spacer' ||
          i.props['accessibilityLabel'] === 'Send message'),
    );
    expect(
      ordered.map(
        (i) => (i.props['testID'] as string) ?? (i.props['accessibilityLabel'] as string),
      ),
    ).toEqual(['composer-settings-row', 'composer-actions-spacer', 'Send message']);
  });

  // The Android nav bar rule (never hide it; pad past the bottom inset exactly
  // ONCE): the chat-detail screen's window is not edge-to-edge, so nothing in
  // this app draws under the system bar and the composer must NOT add a bottom
  // inset of its own. Moving the buttons to the bottom row does not change
  // that — the composer's own padding is still the last thing before the
  // window edge.
  it('adds no safe-area bottom inset of its own', () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    const actionsRow = findHost(r.root, byTestId('composer-actions-row'));
    expect(actionsRow.props['style']).not.toHaveProperty('paddingBottom');
    expect(actionsRow.props['style']).not.toHaveProperty('marginBottom');
  });
});

describe('Composer — dictation fade', () => {
  it('fades from most hidden at the top to least', () => {
    const b = [...DICTATION_FADE_BANDS];
    expect(b).toEqual([...b].sort((x, y) => y - x));
  });
});
