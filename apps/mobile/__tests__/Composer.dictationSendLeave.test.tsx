// Send pressed mid-dictation is a send (spec/07 § Dictation into the composer):
// the transcript shows the turn as transcribing at once, and it goes out when
// its words land, whether or not the composer is still on screen.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { actAsync, byLabel, byTestId, findAllHost, findHost, renderRN } from './testUtils/render';
import {
  useChatStore,
  usePresenceStore,
  getComposerDraft,
  useComposerDraftStore,
} from '@patch/client';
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
import { MessageFooter } from '../src/components/chat/timeline/MessageFooter';
import { useDictationSessionStore } from '../src/lib/dictationSession';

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

  it('hands the wait to the row: the composer no longer says it is transcribing', async () => {
    const { factory } = deferredFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await dictateAndSend(r);

    expect(rows().filter((e) => e.transcribing)).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('dictation-line'))).toHaveLength(0);
  });

  it('can be discarded from the row while it is read', async () => {
    const { factory, resolve } = deferredFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await dictateAndSend(r);
    const [entry] = rows();
    const footer = renderRN(<MessageFooter chatId="c1" entry={entry!} delivery={null} />);
    await actAsync(() => {
      findHost(footer.root, byTestId('transcribing-discard')).props['onPress']();
    });
    await actAsync(async () => resolve({ kind: 'text', text: 'hello there' }));

    expect(rows()).toHaveLength(0);
    expect(sent).not.toHaveBeenCalled();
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
