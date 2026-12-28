// The recordings the phone holds that could not be read yet (spec/07 § Nothing said is lost): drawn from
// `useUnreadReads` alone. One with a Send row in its chat's transcript is drawn there, not here.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dropUnread, keepUnread, useUnreadReads, type UnreadRead } from '@patch/client';
import { actSync, byTestId, findHost, queryHost, renderRN, textOf } from './testUtils/render';
import { UnreadRecordings } from '../src/components/UnreadRecordings';

const entry = (over: Partial<UnreadRead>): UnreadRead => ({
  id: 'a',
  label: 'Puppy Care',
  target: 'c1',
  state: { kind: 'waiting' },
  retry: vi.fn(),
  discard: vi.fn(),
  ...over,
});

beforeEach(() => {
  for (const id of Object.keys(useUnreadReads.getState().reads)) dropUnread(id);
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
        entry({ state: { kind: 'refused', sentence: 'The recording could not be read' }, retry }),
      ),
    );
    expect(textOf(findHost(r.root, byTestId('unread-recording')))).toContain(
      'The recording could not be read',
    );
    actSync(() => findHost(r.root, byTestId('unread-retry')).props['onPress']());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('one with a Send row under its message is drawn there, not here', () => {
    const r = renderRN(<UnreadRecordings />);
    actSync(() => keepUnread(entry({ row: 'transcribing-1' })));
    expect(queryHost(r.root, byTestId('unread-recordings'))).toBeNull();
  });
});
