// Dictated words leave the caret after them, as typing would — the input is
// given a controlled selection one commit after the text lands.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { actAsync, byLabel, byType, findHost, renderRN } from './testUtils/render';
import { useChatStore, usePresenceStore, useComposerDraftStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { seedDictation } from './testUtils/settingsFixtures';
import { __clearAllMmkv } from './stubs/mmkv';
import type { DictationHandle, DictationOutcome } from '../src/lib/dictation';
import type * as dictationModule from '../src/lib/dictation';

const transcribe = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/dictation', async (orig) => ({
  ...(await orig<typeof dictationModule>()),
  transcribeReading: transcribe,
}));

vi.mock('../src/api/rest', () => ({
  api: { skills: vi.fn().mockResolvedValue({ skills: [] }), uploadAttachment: vi.fn() },
}));

import { Composer } from '../src/components/Composer';
import { useDictationSessionStore } from '../src/lib/dictationSession';
import { landDictatedWords } from '../src/lib/dictationWords';

function factoryFor(outcome: DictationOutcome): typeof dictationModule.startDictation {
  return vi.fn(
    (
      _chat: string,
      _onPartial: unknown,
      _onError: unknown,
      _onPreviewError: unknown,
      options: { onFrame?: (pcm: Int16Array) => void },
    ): DictationHandle => {
      // What the microphone gave: a partial or failed ending is read from it.
      options.onFrame?.(new Int16Array(16_000).fill(3));
      return { finish: vi.fn(async () => outcome) };
    },
  ) as unknown as typeof dictationModule.startDictation;
}

beforeEach(() => {
  seedDictation('whisper');
  __clearAllMmkv();
  useComposerDraftStore.getState()._reset();
  useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    accountId: null,
    surfaceId: null,
  });
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
});

const input = (r: ReturnType<typeof renderRN>) => findHost(r.root, byType('TextInput'));

async function dictate(r: ReturnType<typeof renderRN>): Promise<void> {
  await actAsync(() => {
    findHost(r.root, byLabel('Dictate into message')).props['onPress']();
  });
  await actAsync(() => {
    findHost(r.root, byLabel('Dictate into message')).props['onPress']();
  });
}

describe('Composer — caret after dictation', () => {
  it('sits at the end of dictated words in an empty draft', async () => {
    const r = renderRN(
      <Composer
        chatId="c1"
        folder="work"
        dictationFactory={factoryFor({ kind: 'text', text: 'hello there' })}
      />,
    );
    await dictate(r);
    expect(input(r).props['value']).toBe('hello there');
    expect(input(r).props['selection']).toEqual({ start: 11, end: 11 });
  });

  it('sits at the end after words appended to existing text', async () => {
    useComposerDraftStore.getState().setDraft('c1', 'typed');
    const r = renderRN(
      <Composer
        chatId="c1"
        folder="work"
        dictationFactory={factoryFor({ kind: 'text', text: 'more' })}
      />,
    );
    await dictate(r);
    expect(input(r).props['value']).toBe('typed more');
    expect(input(r).props['selection']).toEqual({ start: 10, end: 10 });
  });

  it('follows the words read from the device after a partial ending', async () => {
    transcribe.mockResolvedValue('half heard');
    const r = renderRN(
      <Composer
        chatId="c1"
        folder="work"
        dictationFactory={factoryFor({ kind: 'partial', text: 'half heard', reason: 'died' })}
      />,
    );
    await dictate(r);
    expect(input(r).props['value']).toBe('half heard');
    expect(input(r).props['selection']).toEqual({ start: 10, end: 10 });
  });

  it('follows words delivered through the word sink', async () => {
    const r = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(() => {
      landDictatedWords('c1', false, 'from the pill');
    });
    expect(input(r).props['value']).toBe('from the pill');
    expect(input(r).props['selection']).toEqual({ start: 13, end: 13 });
  });

  it('hands control back once the user types or moves the cursor', async () => {
    const r = renderRN(
      <Composer
        chatId="c1"
        folder="work"
        dictationFactory={factoryFor({ kind: 'text', text: 'abc' })}
      />,
    );
    await dictate(r);
    await actAsync(() => {
      input(r).props['onSelectionChange']({ nativeEvent: { selection: { start: 1, end: 1 } } });
    });
    expect(input(r).props['selection']).toBeUndefined();
  });
});
