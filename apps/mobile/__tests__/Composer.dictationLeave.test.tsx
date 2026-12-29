// A dictation belongs to the app, not to the composer that started it (spec/07
// § Dictation into the composer — When the input is off screen): leaving the
// chat does not end it, its words land in the input they started in, and a
// chat created from the new-chat screen takes them over. Send pressed
// mid-dictation is a send: the turn shows as transcribing at once and goes out
// when its words land, whether or not the composer is still on screen.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { actAsync, byLabel, byTestId, findAllHost, findHost, renderRN } from './testUtils/render';
import {
  useChatStore,
  usePresenceStore,
  getComposerDraft,
  useComposerDraftStore,
  useNewChatDraftStore,
  useUnreadReads,
} from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { readingOf } from '@patch/wire/recording-pieces';
import { seedDictation } from './testUtils/settingsFixtures';
import { __clearAllMmkv } from './stubs/mmkv';
import type { DictationHandle, DictationOutcome } from '../src/lib/dictation';
import type * as dictationModule from '../src/lib/dictation';

const transcribe = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/dictation', async (orig) => ({
  ...(await orig<typeof dictationModule>()),
  transcribeReading: transcribe,
}));

const sent = vi.hoisted(() => vi.fn());
const checked = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/outbox', () => ({
  outbox: { discard: vi.fn() },
  sendMessage: sent,
}));
vi.mock('../src/lib/hookGate', () => ({ checkHeld: checked }));

vi.mock('../src/api/rest', () => ({
  api: { skills: vi.fn().mockResolvedValue({ skills: [] }), uploadAttachment: vi.fn() },
}));

import { Composer } from '../src/components/Composer';
import { MessageFooter } from '../src/components/chat/timeline/MessageFooter';
import { dictationSession, useDictationSessionStore } from '../src/lib/dictationSession';
import { recordings } from '../src/lib/recordings';

interface Fake {
  onPartial: (t: string) => void;
  onError: (m: string) => void;
  finish: ReturnType<typeof vi.fn>;
}

function fakeFactory(outcome: DictationOutcome): {
  factory: typeof dictationModule.startDictation;
  fakes: Fake[];
} {
  const fakes: Fake[] = [];
  const factory = vi.fn(
    (
      _chat: string,
      onPartial: (t: string) => void,
      onError: (m: string) => void,
      _onPreviewError?: unknown,
      options?: { onFrame?: (pcm: Int16Array) => void },
    ): DictationHandle => {
      options?.onFrame?.(new Int16Array(16_000).fill(3));
      const finish = vi.fn(async (_send: boolean) => outcome);
      fakes.push({ onPartial, onError, finish });
      return { finish };
    },
  ) as unknown as typeof dictationModule.startDictation;
  return { factory, fakes };
}

function deferredFactory() {
  let resolve!: (o: DictationOutcome) => void;
  const outcome = new Promise<DictationOutcome>((r) => (resolve = r));
  let hear!: (words: string) => void;
  const factory = vi.fn((_chat: string, onPartial: (t: string) => void): DictationHandle => {
    hear = onPartial;
    return { finish: vi.fn(async () => outcome) };
  }) as unknown as typeof dictationModule.startDictation;
  return { factory, resolve, hear: (words: string) => hear(words) };
}

const rows = () => useChatStore.getState().timelines['c1'] ?? [];

const session = () => useDictationSessionStore.getState().session;
// The pill shows a session no composer on screen is showing.
const onScreen = (key: string) => (useDictationSessionStore.getState().shown[key] ?? 0) > 0;
const startDictating = (r: ReturnType<typeof renderRN>) =>
  actAsync(() => {
    findHost(r.root, byLabel('Dictate into message')).props['onPress']();
  });

beforeEach(async () => {
  for (const m of await recordings.store.list('a1')) await recordings.store.remove(m.id);
  transcribe.mockReset();
  seedDictation('whisper');
  __clearAllMmkv();
  useComposerDraftStore.getState()._reset();
  useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
  useUnreadReads.setState({ reads: {} });
  useNewChatDraftStore.setState({ drafts: {}, order: [] });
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

describe('Composer — a dictation outlives the screen it started on', () => {
  it('publishes the dictation, and leaving does not end it or hide its words', async () => {
    const { factory, fakes } = fakeFactory({ kind: 'text', text: 'hello there' });
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await startDictating(r);
    expect(session()?.target).toMatchObject({ key: 'c1', draft: false });
    expect(onScreen('c1')).toBe(true);

    await actAsync(() => r.unmount());
    expect(fakes[0]!.finish).not.toHaveBeenCalled();
    expect(onScreen('c1')).toBe(false);

    fakes[0]!.onPartial('hello there');
    expect(session()?.partial).toBe('hello there');
  });

  it('Keep after leaving lands the words in the chat draft they started in', async () => {
    useComposerDraftStore.getState().setDraft('c1', 'typed before');
    const { factory } = fakeFactory({ kind: 'text', text: 'hello there' });
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await startDictating(r);
    await actAsync(() => r.unmount());
    await actAsync(async () => {
      dictationSession.stop();
    });
    expect(getComposerDraft('c1')).toBe('typed before hello there');
    expect(session()).toBeNull();
  });

  it('the device is read when the engine fails after leaving, and the words land where the dictation was', async () => {
    transcribe.mockResolvedValue('half a thought');
    const { factory, fakes } = fakeFactory({ kind: 'text', text: '' });
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await startDictating(r);
    await actAsync(() => {
      fakes[0]!.onPartial('half a thought');
    });
    await actAsync(() => r.unmount());
    await actAsync(() => {
      fakes[0]!.onError('the recogniser died');
    });
    expect(getComposerDraft('c1')).toBe('half a thought');
    expect(session()).toBeNull();
  });

  it('a failed read keeps the recording for Try again, which lands the words', async () => {
    const kept = readingOf(new Int16Array(16_000));
    const { factory } = fakeFactory({
      kind: 'failed',
      reading: kept,
      reason: 'timeout',
      cause: new Error('timeout'),
    });
    const transcribe = vi
      .spyOn(await import('../src/lib/dictation'), 'transcribeReading')
      .mockResolvedValue('second try');
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await startDictating(r);
    await actAsync(() => r.unmount());
    await actAsync(async () => {
      dictationSession.stop();
    });
    expect(session()).toBeNull();
    const [entry] = Object.values(useUnreadReads.getState().reads);
    expect(entry!.state.kind).toBe('refused');
    await actAsync(async () => {
      entry!.retry();
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(getComposerDraft('c1')).toBe('second try');
    expect(session()).toBeNull();
  });

  it('Discard after leaving throws it away without landing anything', async () => {
    const { factory, fakes } = fakeFactory({ kind: 'text', text: 'ignored' });
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await startDictating(r);
    await actAsync(() => r.unmount());
    await actAsync(async () => {
      dictationSession.cancel();
    });
    expect(fakes[0]!.finish).toHaveBeenCalledWith(false);
    expect(getComposerDraft('c1')).toBe('');
    expect(session()).toBeNull();
  });

  it('coming back to the chat, words land in the new composer after what was typed since', async () => {
    const { factory } = fakeFactory({ kind: 'text', text: 'late words' });
    const first = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await startDictating(first);
    await actAsync(() => first.unmount());
    useComposerDraftStore.getState().setDraft('c1', 'typed after');
    const back = renderRN(<Composer chatId="c1" folder="work" />);
    await actAsync(async () => {
      dictationSession.stop();
    });
    expect(getComposerDraft('c1')).toBe('typed after late words');
    await actAsync(() => back.unmount());
  });
});

describe('Composer — coming back to a chat mid-dictation', () => {
  // The chat was left while dictating and opened again: a new composer mounts.
  async function leaveAndReturn(outcome: DictationOutcome) {
    const { factory, fakes } = fakeFactory(outcome);
    const first = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await startDictating(first);
    await actAsync(() => first.unmount());
    await actAsync(() => {
      fakes[0]!.onPartial('words said while away');
    });
    expect(onScreen('c1')).toBe(false);
    const back = renderRN(<Composer chatId="c1" folder="work" />);
    return { fakes, back };
  }

  it('the new input takes the dictation over: its live words show there and the pill goes', async () => {
    const { back } = await leaveAndReturn({ kind: 'text', text: 'words said while away' });
    expect(onScreen('c1')).toBe(true);
    const live = findHost(back.root, (i) => i.props['testID'] === 'dictation-live-words');
    expect(textOfLive(live)).toBe('words said while away');
    // The elapsed time counts from when the recording began, not from coming back.
    const startedAt = session()!.startedAt;
    const wave = back.root.findAll(
      (i) => i.props['since'] !== undefined && typeof i.type !== 'string',
    );
    expect(wave[0]!.props['since']).toBe(startedAt);
    await actAsync(() => back.unmount());
    // Leaving again hands it back to the pill, still running.
    expect(onScreen('c1')).toBe(false);
  });

  it('the mic in the new input ends it, and the words land in that input', async () => {
    const { back } = await leaveAndReturn({ kind: 'text', text: 'words said while away' });
    await actAsync(async () => {
      findHost(back.root, byLabel('Dictate into message')).props['onPress']();
    });
    expect(
      findHost(back.root, (i) => i.props['testID'] === 'composer-input' || i.type === 'TextInput')
        .props['value'],
    ).toBe('words said while away');
    expect(getComposerDraft('c1')).toBe('words said while away');
    expect(session()).toBeNull();
  });

  it('Clear in the new input discards it without landing anything', async () => {
    const { fakes, back } = await leaveAndReturn({ kind: 'text', text: 'ignored' });
    await actAsync(async () => {
      findHost(back.root, byLabel('Clear dictation')).props['onPress']();
    });
    expect(fakes[0]!.finish).toHaveBeenCalledWith(false);
    expect(getComposerDraft('c1')).toBe('');
    expect(session()).toBeNull();
  });

  it('a dictation into another chat is not taken over', async () => {
    const { factory } = fakeFactory({ kind: 'text', text: 'for c1' });
    const first = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await startDictating(first);
    await actAsync(() => first.unmount());
    const other = renderRN(<Composer chatId="c2" folder="work" />);
    expect(onScreen('c1')).toBe(false);
    expect(other.root.findAllByProps({ testID: 'dictation-live-words' })).toHaveLength(0);
    await actAsync(() => other.unmount());
  });
});

function textOfLive(node: { props: Record<string, unknown> }): string {
  const c = node.props['children'];
  return Array.isArray(c) ? c.join('') : String(c);
}

describe('Composer — dictation started on the new-chat screen', () => {
  let draftId = '';
  const seedDraft = () => {
    draftId = useNewChatDraftStore.getState().create('work');
  };

  it('with no chat created, the words stay in the unsent new-chat draft', async () => {
    seedDraft();
    useNewChatDraftStore.getState().update(draftId, { text: 'start' });
    const { factory } = fakeFactory({ kind: 'text', text: 'and more' });
    const r = renderRN(
      <Composer
        chatId={draftId}
        folder="work"
        sendTarget={async () => null}
        dictationFactory={factory}
      />,
    );
    await startDictating(r);
    expect(session()?.target).toMatchObject({ key: draftId, draft: true });
    await actAsync(() => r.unmount());
    await actAsync(async () => {
      dictationSession.stop();
    });
    expect(useNewChatDraftStore.getState().get(draftId)?.text).toBe('start and more');
  });

  it('a blank draft being dictated into is not collected when the screen is left', async () => {
    seedDraft();
    const { factory } = fakeFactory({ kind: 'text', text: 'x' });
    const r = renderRN(
      <Composer
        chatId={draftId}
        folder="work"
        sendTarget={async () => null}
        dictationFactory={factory}
      />,
    );
    await startDictating(r);
    await actAsync(() => r.unmount());
    useNewChatDraftStore.getState().pruneBlank();
    expect(useNewChatDraftStore.getState().get(draftId)).toBeDefined();
  });

  it('if a chat is created from it, the words go to that chat’s input', async () => {
    seedDraft();
    const { factory } = fakeFactory({ kind: 'text', text: 'for the new chat' });
    const r = renderRN(
      <Composer
        chatId={draftId}
        folder="work"
        sendTarget={async () => null}
        dictationFactory={factory}
      />,
    );
    await startDictating(r);
    await actAsync(() => r.unmount());
    dictationSession.retarget(draftId, 'chat-9', 'Brand new');
    expect(session()?.target).toEqual({ key: 'chat-9', draft: false, label: 'Brand new' });
    expect(onScreen('chat-9')).toBe(false);
    await actAsync(async () => {
      dictationSession.stop();
    });
    expect(getComposerDraft('chat-9')).toBe('for the new chat');
    expect(useNewChatDraftStore.getState().get(draftId)?.text ?? '').toBe('');
  });

  it('adopting leaves a dictation into some other input alone', async () => {
    const { factory } = fakeFactory({ kind: 'text', text: 'x' });
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await startDictating(r);
    dictationSession.retarget(draftId, 'chat-9', 'Brand new');
    expect(session()?.target.key).toBe('c1');
  });
});

describe('Composer — Send pressed while dictating', () => {
  beforeEach(() => {
    sent.mockReset().mockResolvedValue('m1');
    checked.mockReset().mockResolvedValue(undefined);
  });

  const pressSend = (r: ReturnType<typeof renderRN>) =>
    actAsync(() => {
      findHost(r.root, (i) =>
        String(i.props['accessibilityLabel'] ?? '').startsWith('Send message'),
      ).props['onPress']();
    });
  async function dictateAndSend(r: ReturnType<typeof renderRN>) {
    await startDictating(r);
    await pressSend(r);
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

  it('moves the dictation into the row: its live words and its wait leave the composer', async () => {
    const { factory, hear } = deferredFactory();
    const r = renderRN(<Composer chatId="c1" folder="work" dictationFactory={factory} />);
    await startDictating(r);
    await actAsync(() => hear('yes we'));
    expect(findAllHost(r.root, byTestId('dictation-preview'))).toHaveLength(1);
    await pressSend(r);

    expect(rows()).toMatchObject([{ transcribing: true, content: 'yes we' }]);
    expect(findAllHost(r.root, byTestId('dictation-line'))).toHaveLength(0);
    expect(findAllHost(r.root, byTestId('dictation-preview'))).toHaveLength(0);

    await actAsync(() => hear('yes we have everything'));
    expect(rows()).toMatchObject([{ content: 'yes we have everything' }]);
    expect(getComposerDraft('c1')).toBe('');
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
