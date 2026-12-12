// The floating pill for a dictation whose input is not on screen (spec/07 §
// Dictation into the composer — When the input is off screen).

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
import { DictationPill, splitLiveWords } from '../src/components/DictationPill';
import { useDictationSessionStore } from '../src/stores/dictationSessionStore';
import { registerReveal } from '../src/lib/dictationWords';
import { dictationTargetRoute } from '../src/lib/dictationTarget';

const calls: string[] = [];
const controls = {
  stop: () => calls.push('stop'),
  cancel: () => calls.push('cancel'),
  retry: () => calls.push('retry'),
};
const st = () => useDictationSessionStore.getState();

beforeEach(() => {
  calls.length = 0;
  st()._reset();
  __resetRouterMock();
});

describe('DictationPill', () => {
  it('shows only while the input is not on screen', () => {
    const r = renderRN(<DictationPill />);
    expect(queryHost(r.root, byTestId('dictation-pill'))).toBeNull();
    const token = st().begin({ key: 'c1', draft: false, label: 'Puppy Care' }, controls);
    expect(queryHost(r.root, byTestId('dictation-pill'))).toBeNull();
    actSync(() => st().setVisible(token, false));
    expect(textOf(findHost(r.root, byTestId('dictation-pill')))).toContain('Listening…');
    expect(textOf(findHost(r.root, byTestId('dictation-pill')))).toContain('Into Puppy Care');
    actSync(() => st().setVisible(token, true));
    expect(queryHost(r.root, byTestId('dictation-pill'))).toBeNull();
  });

  it('shows the live words, then Transcribing, then the failure, with only a cancel button', () => {
    const r = renderRN(<DictationPill />);
    const token = st().begin({ key: 'c1', draft: false, label: 'Chat' }, controls);
    actSync(() => {
      st().setVisible(token, false);
      st().setPartial(token, 'make the heading bigger please');
    });
    expect(textOf(findHost(r.root, byTestId('dictation-pill-text')))).toBe(
      'make the heading bigger please',
    );
    expect(queryHost(r.root, byTestId('dictation-pill-keep'))).toBeNull();
    expect(queryHost(r.root, byTestId('dictation-pill-discard'))).toBeNull();
    actSync(() => st().setPhase(token, 'transcribing'));
    actSync(() => st().setPhase(token, 'error', 'timeout'));
    expect(textOf(findHost(r.root, byTestId('dictation-pill-text')))).toBe('timeout');
    expect(queryHost(r.root, byTestId('dictation-pill-retry'))).toBeNull();
    expect(queryHost(r.root, byTestId('dictation-pill-cancel'))).not.toBeNull();
    expect(calls).toEqual([]);
  });

  it('its ✕ discards the dictation, without opening the chat', () => {
    const r = renderRN(<DictationPill />);
    const token = st().begin({ key: 'c1', draft: false, label: 'Chat' }, controls);
    actSync(() => st().setVisible(token, false));
    findHost(r.root, byTestId('dictation-pill-cancel')).props['onPress']();
    expect(calls).toEqual(['cancel']);
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('can be dragged out of the way, and a tap is not a drag', () => {
    const r = renderRN(<DictationPill />);
    const token = st().begin({ key: 'c1', draft: false, label: 'Chat' }, controls);
    actSync(() => st().setVisible(token, false));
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
    const token = st().begin({ key: 'c1', draft: false, label: 'Chat' }, controls);
    actSync(() => st().setVisible(token, false));
    findHost(r.root, byTestId('dictation-pill')).props['onPress']();
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1');
  });

  it('tapping it goes back to the new-chat draft it started in', () => {
    const r = renderRN(<DictationPill />);
    const token = st().begin({ key: 'd 1', draft: true, label: 'New chat' }, controls);
    actSync(() => st().setVisible(token, false));
    findHost(r.root, byTestId('dictation-pill')).props['onPress']();
    expect(routerMock.push).toHaveBeenCalledWith('/new-chat?draftId=d%201');
  });

  it('an input still on the showing screen but scrolled away is focused in place, not navigated to', async () => {
    const reveal = vi.fn();
    registerReveal('c1', reveal);
    const r = renderRN(<DictationPill />);
    const token = st().begin({ key: 'c1', draft: false, label: 'Chat' }, controls);
    await actAsync(async () => st().setVisible(token, false));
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
});
