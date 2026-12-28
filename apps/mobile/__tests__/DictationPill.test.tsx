// The floating pill for a dictation whose input is not on screen (spec/07 §
// Dictation into the composer — When the input is off screen).

import { readingOf } from '@patch/wire/recording-pieces';
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  actAsync,
  actSync,
  byTestId,
  findHost,
  queryHost,
  renderRN,
  textOf,
} from './testUtils/render';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';
import { recordings } from '../src/lib/recordings';
import { DictationPill } from '../src/components/DictationPill';
import { dictationSession, useDictationSessionStore } from '../src/lib/dictationSession';
import type { DictationOutcome } from '../src/lib/dictation';
import type * as dictationModule from '../src/lib/dictation';
import { registerReveal, registerWordSink } from '../src/lib/dictationWords';
import { dictationTargetRoute } from '../src/lib/dictationTarget';
import { splitLiveWords, useUnreadReads } from '@patch/client';
import { useVoiceStore } from '../src/stores/voiceStore';

const st = () => useDictationSessionStore.getState();
let onPartial: (t: string) => void = () => {};
let finish = vi.fn<(send: boolean) => Promise<DictationOutcome>>();

// A real session, started the way a composer starts it.
function begin(key: string, label: string, draft = false): void {
  finish = vi.fn(async () => ({ kind: 'discarded' }) as DictationOutcome);
  const factory = ((_chat: string, partial: (t: string) => void) => {
    onPartial = partial;
    return { finish };
  }) as unknown as typeof dictationModule.startDictation;
  dictationSession.start({
    target: { key, draft, label },
    chatId: key,
    engine: 'whisper',
    tidy: false,
    editor: false,
    factory,
  });
}

beforeEach(async () => {
  __clearAllMmkv();
  for (const m of await recordings.store.list('a1')) await recordings.store.remove(m.id);
  useDictationSessionStore.setState(useDictationSessionStore.getInitialState(), true);
  useUnreadReads.setState({ reads: {} });
  __resetRouterMock();
});

describe('DictationPill', () => {
  it('shows only while the input is not on screen', () => {
    const r = renderRN(<DictationPill />);
    expect(queryHost(r.root, byTestId('dictation-pill'))).toBeNull();
    const release = dictationSession.composerShown('c1');
    actSync(() => begin('c1', 'Puppy Care'));
    expect(queryHost(r.root, byTestId('dictation-pill'))).toBeNull();
    actSync(release);
    expect(textOf(findHost(r.root, byTestId('dictation-pill')))).toContain('Listening…');
    expect(textOf(findHost(r.root, byTestId('dictation-pill')))).toContain('Into Puppy Care');
    actSync(() => void dictationSession.composerShown('c1'));
    expect(queryHost(r.root, byTestId('dictation-pill'))).toBeNull();
  });

  it('shows the live words, then Transcribing, then the failure, which leaves the pill to the unread list', async () => {
    const r = renderRN(<DictationPill />);
    actSync(() => begin('c1', 'Chat'));
    actSync(() => onPartial('make the heading bigger please'));
    expect(textOf(findHost(r.root, byTestId('dictation-pill-text')))).toBe(
      'make the heading bigger please',
    );
    expect(queryHost(r.root, byTestId('dictation-pill-keep'))).toBeNull();
    expect(queryHost(r.root, byTestId('dictation-pill-discard'))).toBeNull();
    let fail!: (o: DictationOutcome) => void;
    finish.mockImplementationOnce(() => new Promise((res) => (fail = res)));
    actSync(() => void dictationSession.stop());
    actSync(() => undefined);
    expect(st().session?.phase).toBe('transcribing');
    await actAsync(async () =>
      fail({
        kind: 'failed',
        reading: readingOf(new Int16Array(16_000)),
        reason: 'timeout',
        cause: new Error('timeout'),
      }),
    );
    // The recording is kept and said by the one owner (`useUnreadReads`), not by the pill.
    expect(queryHost(r.root, byTestId('dictation-pill'))).toBeNull();
    expect(Object.values(useUnreadReads.getState().reads).map((r) => r.state.kind)).toEqual([
      'refused',
    ]);
  });

  it('its Send ends the dictation and sends once the words have landed, without opening the chat', async () => {
    const take = vi.fn();
    const submit = vi.fn();
    const unregister = registerWordSink('c1', { take, submit });
    const r = renderRN(<DictationPill />);
    actSync(() => begin('c1', 'Chat'));
    finish.mockResolvedValueOnce({ kind: 'text', text: 'ship it' });
    await actAsync(async () =>
      findHost(r.root, byTestId('dictation-pill-send')).props['onPress'](),
    );
    expect(finish).toHaveBeenCalledWith(true);
    expect(take).toHaveBeenCalledWith('ship it', 'caret');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(routerMock.push).not.toHaveBeenCalled();
    unregister();
  });

  it('has no Send for a new-chat draft, which is opened to send', () => {
    const r = renderRN(<DictationPill />);
    actSync(() => begin('d1', 'New chat', true));
    expect(queryHost(r.root, byTestId('dictation-pill-send'))).toBeNull();
  });

  it('its ✕ discards the dictation, without opening the chat', () => {
    const r = renderRN(<DictationPill />);
    actSync(() => begin('c1', 'Chat'));
    findHost(r.root, byTestId('dictation-pill-cancel')).props['onPress']();
    expect(finish).toHaveBeenCalledWith(false);
    expect(st().session).toBeNull();
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('can be dragged out of the way, and a tap is not a drag', () => {
    const r = renderRN(<DictationPill />);
    actSync(() => begin('c1', 'Chat'));
    const drag = () => findHost(r.root, byTestId('dictation-pill-drag'));
    const ev = (pageX: number, pageY: number) => ({ nativeEvent: { pageX, pageY } });
    actSync(() => drag().props['onStartShouldSetResponderCapture'](ev(100, 500)));
    expect(drag().props['onMoveShouldSetResponderCapture'](ev(102, 501))).toBe(false);
    expect(drag().props['onMoveShouldSetResponderCapture'](ev(100, 400))).toBe(true);
    actSync(() => drag().props['onResponderMove'](ev(130, 300)));
    actSync(() => drag().props['onResponderRelease']());
    expect(drag().props['style'].transform).toEqual([{ translateX: 30 }, { translateY: -200 }]);
  });

  it('tapping it goes back to the chat the dictation started in', () => {
    const r = renderRN(<DictationPill />);
    actSync(() => begin('c1', 'Chat'));
    findHost(r.root, byTestId('dictation-pill')).props['onPress']();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1');
  });

  it('tapping it goes back to the new-chat draft it started in', () => {
    const r = renderRN(<DictationPill />);
    actSync(() => begin('d 1', 'New chat', true));
    findHost(r.root, byTestId('dictation-pill')).props['onPress']();
    expect(routerMock.push).toHaveBeenCalledWith('/new-chat?draftId=d%201');
  });

  it('an input still on the showing screen but scrolled away is focused in place, not navigated to', async () => {
    const reveal = vi.fn();
    registerReveal('c1', reveal);
    const r = renderRN(<DictationPill />);
    await actAsync(async () => begin('c1', 'Chat'));
    findHost(r.root, byTestId('dictation-pill')).props['onPress']();
    expect(reveal).toHaveBeenCalled();
    expect(routerMock.push).not.toHaveBeenCalled();
  });
});

describe('dictation pill helpers', () => {
  it('the newest three words are the dimmer ones', () => {
    expect(splitLiveWords('one two three four five')).toEqual({
      settled: 'one two',
      fresh: 'three four five',
    });
    expect(splitLiveWords('one two')).toEqual({ settled: '', fresh: 'one two' });
  });
  it('routes a chat and a draft', () => {
    expect(dictationTargetRoute({ key: 'c1', draft: false, label: '' })).toBe('/chats/c1');
    expect(dictationTargetRoute({ key: 'd1', draft: true, label: '' })).toBe(
      '/new-chat?draftId=d1',
    );
  });

  it('stands aside for the voice-note overlay while that note is being sent, and comes back when the overlay goes', () => {
    const r = renderRN(<DictationPill />);
    actSync(() =>
      useDictationSessionStore.setState({
        session: {
          id: 9,
          target: { key: 'c1', draft: false, label: 'Puppy Care' },
          phase: 'transcribing',
          partial: '',
          notice: null,
          error: null,
          reading: null,
          startedAt: 0,
          sendAfter: false,
          row: null,
          editor: false,
          handle: null,
          recording: {
            id: 'n1',
            log: null,
            note: { localId: 'l', chatId: 'c1', prefix: '', format: 'pcm', bytes: 4 },
          },
        },
      }),
    );
    expect(textOf(findHost(r.root, byTestId('dictation-pill')))).toContain('Into Puppy Care');
    actSync(() => useVoiceStore.getState().startVoiceNote('c1', 'tap'));
    actSync(() => useVoiceStore.getState().setVoiceNoteState('sending'));
    expect(queryHost(r.root, byTestId('dictation-pill'))).toBeNull();
    actSync(() => useVoiceStore.getState().endVoiceNote());
    expect(queryHost(r.root, byTestId('dictation-pill'))).not.toBeNull();
  });
});
