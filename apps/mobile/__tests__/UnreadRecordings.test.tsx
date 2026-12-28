// The recordings the phone holds that could not be read yet (spec/07 § Nothing said is lost): drawn from
// `useUnreadReads` alone. One with a Send row is drawn under its message while its chat is on screen, and in the
// bar the rest of the time, never both.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dropUnread, keepUnread, useUnreadReads, type UnreadRead } from '@patch/client';
import { actSync, byTestId, findHost, queryHost, renderRN, textOf } from './testUtils/render';
import { UnreadRecordings } from '../src/components/UnreadRecordings';
import { MessageFooter } from '../src/components/chat/timeline/MessageFooter';
import { useDictationSessionStore } from '../src/lib/dictationSession';

const entry = (over: Partial<UnreadRead>): UnreadRead => ({
  id: 'a',
  label: 'Puppy Care',
  target: 'c1',
  state: { kind: 'waiting' },
  retry: vi.fn(),
  discard: vi.fn(),
  ...over,
});

const onScreen = (...keys: string[]) =>
  useDictationSessionStore.setState({ shown: Object.fromEntries(keys.map((k) => [k, 1])) });

beforeEach(() => {
  for (const id of Object.keys(useUnreadReads.getState().reads)) dropUnread(id);
  useDictationSessionStore.setState({ shown: {} });
});

describe('UnreadRecordings', () => {
  it('draws nothing when every recording is read', () => {
    const r = renderRN(<UnreadRecordings />);
    expect(queryHost(r.root, byTestId('unread-recordings'))).toBeNull();
  });

  it('a recording waiting for a host says so, with Discard and no Retry', () => {
    const discard = vi.fn();
    const r = renderRN(<UnreadRecordings />);
    actSync(() => keepUnread(entry({ discard })));
    expect(textOf(findHost(r.root, byTestId('unread-recording')))).toContain(
      'Waiting for a host to read your recording into Puppy Care',
    );
    expect(queryHost(r.root, byTestId('unread-retry'))).toBeNull();
    actSync(() => findHost(r.root, byTestId('unread-discard')).props['onPress']());
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('a refusal says its sentence, with Retry and Discard', () => {
    const retry = vi.fn();
    const r = renderRN(<UnreadRecordings />);
    actSync(() =>
      keepUnread(
        entry({
          state: {
            kind: 'refused',
            sentence: 'Recording not read',
            detail: 'the transcriber is not answering',
          },
          retry,
        }),
      ),
    );
    const text = textOf(findHost(r.root, byTestId('unread-recording')));
    expect(text).toContain(
      'Your recording into Puppy Care is kept. Recording not read: the transcriber is not answering',
    );
    actSync(() => findHost(r.root, byTestId('unread-retry')).props['onPress']());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('three entries are three rows in one bar that takes its own space, not floating over the screen', () => {
    const r = renderRN(<UnreadRecordings />);
    actSync(() => {
      keepUnread(entry({ id: 'a', label: 'One' }));
      keepUnread(
        entry({ id: 'b', label: 'Two', state: { kind: 'refused', sentence: 'Nope', detail: '' } }),
      );
      keepUnread(entry({ id: 'c', label: 'Three' }));
    });
    const bar = findHost(r.root, byTestId('unread-recordings'));
    const rows = r.root.findAll(
      (n) => typeof n.type === 'string' && n.props['testID'] === 'unread-recording',
    );
    expect(rows).toHaveLength(3);
    const style = (bar.props['style'] ?? {}) as Record<string, unknown>;
    expect(style['position']).toBeUndefined();
    expect(style['top']).toBeUndefined();
  });

  it('a recording with a Send row, while another chat is open, is drawn in the bar', () => {
    onScreen('c2');
    const r = renderRN(<UnreadRecordings />);
    actSync(() =>
      keepUnread(
        entry({
          row: 'transcribing-1',
          state: { kind: 'refused', sentence: 'It was refused', detail: 'why' },
        }),
      ),
    );
    expect(textOf(findHost(r.root, byTestId('unread-recording')))).toContain('It was refused');
  });

  it('a recording with a Send row is not drawn twice in its own chat', () => {
    onScreen('c1');
    const r = renderRN(<UnreadRecordings />);
    actSync(() => keepUnread(entry({ row: 'transcribing-1' })));
    expect(queryHost(r.root, byTestId('unread-recordings'))).toBeNull();
  });
});

describe('the Send row under a message', () => {
  const sendRow = (localId: string) =>
    ({ kind: 'message', role: 'user', content: '', transcribing: true, localId }) as never;

  it('says it is waiting for a host, with Send again and Discard from the entry', () => {
    const retry = vi.fn();
    const discard = vi.fn();
    const r = renderRN(
      <MessageFooter chatId="c1" entry={sendRow('transcribing-1')} delivery={null} />,
    );
    expect(queryHost(r.root, byTestId('transcribing-not-sent'))).toBeNull();
    actSync(() => keepUnread(entry({ row: 'transcribing-1', retry, discard })));
    expect(textOf(findHost(r.root, byTestId('transcribing-not-sent')))).toBe(
      'Waiting for a host to read it',
    );
    actSync(() => findHost(r.root, byTestId('transcribing-retry')).props['onPress']());
    actSync(() => findHost(r.root, byTestId('transcribing-discard')).props['onPress']());
    expect(retry).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('a refusal reads Not sent with its plain sentence', () => {
    const r = renderRN(
      <MessageFooter chatId="c1" entry={sendRow('transcribing-2')} delivery={null} />,
    );
    actSync(() =>
      keepUnread(
        entry({
          row: 'transcribing-2',
          state: {
            kind: 'refused',
            sentence: 'Recording not read',
            detail: 'the transcriber is not answering',
          },
        }),
      ),
    );
    expect(textOf(findHost(r.root, byTestId('transcribing-not-sent')))).toBe(
      'Not sent: the transcriber is not answering',
    );
  });

  it('another message’s row does not show this entry', () => {
    const r = renderRN(
      <MessageFooter chatId="c1" entry={sendRow('transcribing-3')} delivery={null} />,
    );
    actSync(() => keepUnread(entry({ row: 'transcribing-9' })));
    expect(queryHost(r.root, byTestId('transcribing-not-sent'))).toBeNull();
  });
});
