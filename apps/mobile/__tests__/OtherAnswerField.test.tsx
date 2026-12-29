// The question card's free-text box dictates like the composer: its own session key, its own words.

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderRN, actSync, findHost, byTestId } from './testUtils/render';

const begin = vi.hoisted(() => vi.fn());
const release = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/beginDictation', () => ({ beginDictation: begin }));
vi.mock('@patch/client', async (orig) => ({
  ...(await orig<typeof import('@patch/client')>()),
  useExperimental: () => true,
}));
vi.mock('../src/lib/dictationSession', async (orig) => {
  const real = await orig<typeof import('../src/lib/dictationSession')>();
  return { ...real, dictationSession: { ...real.dictationSession, release } };
});

import { OtherAnswerField } from '../src/components/question/OtherAnswerField';
import { wordSinkFor } from '../src/lib/dictationWords';

const KEY = 'question:req-1:Which one?';
const field = (value: string, onChangeText = vi.fn(), onSubmit = vi.fn()) => (
  <OtherAnswerField
    dictationKey={KEY}
    chatId="c1"
    question="Which one?"
    value={value}
    onChangeText={onChangeText}
    onSubmit={onSubmit}
  />
);

beforeEach(() => {
  begin.mockClear();
  release.mockClear();
});

describe('OtherAnswerField dictation', () => {
  it('the mic starts a session addressed to this box, not the composer', () => {
    const r = renderRN(field(''));
    findHost(r.root, byTestId('question-other-mic')).props.onPress();
    expect(begin).toHaveBeenCalledTimes(1);
    const arg = begin.mock.calls[0]![0];
    expect(arg.target).toEqual({ key: KEY, draft: false, label: 'Question' });
    expect(arg.chatId).toBe('c1');
  });

  it('dictated words are appended to what was typed', () => {
    const onChangeText = vi.fn();
    renderRN(field('first part', onChangeText));
    wordSinkFor(KEY)!.take('and the rest', 'caret');
    expect(onChangeText).toHaveBeenCalledWith('first part and the rest');
  });

  it('words land at the caret', () => {
    const onChangeText = vi.fn();
    const r = renderRN(field('use please', onChangeText));
    actSync(() =>
      findHost(r.root, byTestId('question-other-input')).props.onSelectionChange({
        nativeEvent: { selection: { start: 3, end: 3 } },
      }),
    );
    wordSinkFor(KEY)!.take('a beta channel', 'caret');
    expect(onChangeText).toHaveBeenCalledWith('use a beta channel please');
  });

  it('a Send pressed mid-dictation sends the landed words, and nothing when none were heard', () => {
    const onSubmit = vi.fn();
    renderRN(field('', vi.fn(), onSubmit));
    wordSinkFor(KEY)!.submit!();
    expect(onSubmit).not.toHaveBeenCalled();
    wordSinkFor(KEY)!.take('a beta channel', 'caret');
    wordSinkFor(KEY)!.submit!();
    expect(onSubmit).toHaveBeenCalledWith('a beta channel');
  });

  it('leaving the box takes its sink away and releases the microphone', () => {
    const r = renderRN(field(''));
    actSync(() => r.unmount());
    expect(wordSinkFor(KEY)).toBeUndefined();
    expect(release).toHaveBeenCalledWith(KEY);
  });
});
