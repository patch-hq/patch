// Send pressed mid-dictation is a send (spec/07 § Dictation into the composer):
// the transcript shows the turn as transcribing at once, and it goes out when
// its words land, whether or not the composer is still on screen.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { actAsync, byLabel, findHost, renderRN } from './testUtils/render';
import { usePresenceStore } from '../src/stores/presenceStore';
import { useChatStore } from '../src/stores/chatStore';
import { useUiStore } from '../src/stores/uiStore';
import { seedDictation } from './testUtils/settingsFixtures';
import { __clearAllMmkv } from './stubs/mmkv';
import type { DictationHandle, DictationOutcome } from '../src/lib/dictation';
import type * as dictationModule from '../src/lib/dictation';

vi.mock('../src/api/rest', () => ({
  api: { skills: vi.fn().mockResolvedValue({ skills: [] }), uploadAttachment: vi.fn() },
}));
const sent = vi.hoisted(() => vi.fn());
const checked = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/outbox', () => ({
  outbox: { discard: vi.fn() },
  sendMessage: sent,
}));
vi.mock('../src/lib/hookGate', () => ({ checkHeld: checked }));

import { Composer } from '../src/components/Composer';
import { getComposerDraft, useComposerDraftStore } from '../src/lib/composerDraft';
import { useDictationSessionStore } from '../src/stores/dictationSessionStore';

function deferredFactory() {
  let resolve!: (o: DictationOutcome) => void;
  const outcome = new Promise<DictationOutcome>((r) => (resolve = r));
  const factory = vi.fn(
    (): DictationHandle => ({ finish: vi.fn(async () => outcome) }),
  ) as unknown as typeof dictationModule.startDictation;
  return { factory, resolve };
}

const rows = () => useChatStore.getState().timelines['c1'] ?? [];

beforeEach(() => {
  seedDictation('whisper');
  __clearAllMmkv();
  sent.mockReset().mockResolvedValue('m1');
  checked.mockReset().mockResolvedValue(undefined);
  useComposerDraftStore.getState()._reset();
  useDictationSessionStore.getState()._reset();
  usePresenceStore.setState({
    connection: 'connected',
    daemon: 'online',
    accountId: null,
    surfaceId: null,
  });
  useChatStore.getState()._reset();
  useUiStore.setState({ errors: [] });
});

describe('Composer — Send pressed while dictating', () => {
  async function dictateAndSend(r: ReturnType<typeof renderRN>) {
    await actAsync(() => {
      findHost(r.root, byLabel('Dictate into message')).props['onPress']();
    });
    await actAsync(() => {
      findHost(r.root, (i) =>
        String(i.props['accessibilityLabel'] ?? '').startsWith('Send message'),
      ).props['onPress']();
    });
  }

  it('shows the turn as transcribing, and sends it after the composer has gone', async () => {
    const { factory, resolve } = deferredFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await dictateAndSend(r);
    expect(rows().filter((e) => e.transcribing)).toHaveLength(1);

    await actAsync(() => r.unmount());
    await actAsync(async () => resolve({ kind: 'text', text: 'hello there' }));

    expect(rows().filter((e) => e.transcribing)).toHaveLength(0);
    expect(sent).toHaveBeenCalledWith('c1', 'hello there', [], { held: true });
    expect(getComposerDraft('c1')).toBe('');
  });

  it('takes the transcribing row away and sends nothing when no words come', async () => {
    const { factory, resolve } = deferredFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await dictateAndSend(r);
    await actAsync(() => r.unmount());
    await actAsync(async () => resolve({ kind: 'no-speech' }));

    expect(rows().filter((e) => e.transcribing)).toHaveLength(0);
    expect(sent).not.toHaveBeenCalled();
  });
});
