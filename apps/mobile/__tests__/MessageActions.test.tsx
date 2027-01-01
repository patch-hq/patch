// components/MessageActions.tsx — the long-press copy/select sheet (spec/15
// § Chat detail — Copying message text), exercised on its own. The wiring
// into the transcript is covered in chatDetail.timeline.test.tsx.

import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  renderRN,
  actSync,
  actAsync,
  flush,
  findHost,
  findAllHost,
  byTestId,
  byLabel,
} from './testUtils/render';
import {
  COPIED_TOAST_MS,
  MessageActionsHost,
  MessageLongPress,
  __resetMessageActions,
  copyMessageText,
  formatMessageTime,
  showMessageActions,
} from '../src/components/MessageActions';
import { __lastCopied, __resetClipboard } from './stubs/expo-clipboard';
import { Text } from 'react-native';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { useSideThreadsStore } from '../src/stores/sideThreadsStore';
import { DRAFT_TAB_ID, usePreferencesStore } from '@patch/client';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';

beforeEach(() => {
  __resetClipboard();
  __resetMessageActions();
  __resetRouterMock();
  useSideThreadsStore.setState({ activeTabByChatId: {}, pendingNewTab: {}, draftByChatId: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Read aloud in the message sheet', () => {
  const open = (on: boolean): ReturnType<typeof renderRN> => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalReadAloud: on },
    });
    const r = renderRN(<MessageActionsHost />);
    actSync(() => showMessageActions({ text: 'hello', messageAt: 1, readKey: 'c1:1' }));
    return r;
  };

  it('is offered while the feature is on', () => {
    const r = open(true);
    expect(findAllHost(r.root, byTestId('message-action-read'))).toHaveLength(1);
  });

  it('is absent while the feature is off', () => {
    const r = open(false);
    expect(findAllHost(r.root, byTestId('message-action-copy'))).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('message-action-read'))).toHaveLength(0);
  });
});

describe('MessageLongPress', () => {
  it('a row with nothing to offer is a plain container with no long-press', () => {
    const r = renderRN(
      <MessageLongPress target={{ text: null }} testID="row">
        <Text>img</Text>
      </MessageLongPress>,
    );
    const row = findHost(r.root, byTestId('row'));
    expect(row.type).toBe('View');
    expect(row.props.onLongPress).toBeUndefined();
  });

  it('a row with text opens the sheet on long-press', () => {
    const r = renderRN(
      <>
        <MessageLongPress target={{ text: 'hello' }} testID="row">
          <Text>hello</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row')).props.onLongPress());
    expect(findAllHost(r.root, byTestId('message-actions-sheet'))).toHaveLength(1);
  });
});

describe('MessageActionsHost', () => {
  it('tapping the backdrop closes the sheet without copying', () => {
    const r = renderRN(<MessageActionsHost />);
    actSync(() => showMessageActions({ text: 'x' }));
    actSync(() => findHost(r.root, byLabel('Dismiss')).props.onPress());
    expect(findAllHost(r.root, byTestId('message-actions-sheet'))).toHaveLength(0);
    expect(__lastCopied()).toBeNull();
  });

  it('the select view copies all, toasts in place, and closes', async () => {
    const r = renderRN(<MessageActionsHost />);
    actSync(() => showMessageActions({ text: 'select me' }));
    actSync(() => findHost(r.root, byTestId('message-action-select')).props.onPress());
    await actAsync(async () => {
      findHost(r.root, byTestId('message-select-copy-all')).props.onPress();
      await flush();
    });
    expect(__lastCopied()).toBe('select me');
    expect(findAllHost(r.root, byTestId('message-copied-toast'))).toHaveLength(1);
    actSync(() => findHost(r.root, byLabel('Close')).props.onPress());
    expect(findAllHost(r.root, byTestId('message-select-view'))).toHaveLength(0);
  });

  it('the Copied toast goes away on its own', async () => {
    vi.useFakeTimers();
    const r = renderRN(<MessageActionsHost />);
    actSync(() => showMessageActions({ text: 'x' }));
    await actAsync(async () => {
      findHost(r.root, byTestId('message-action-copy')).props.onPress();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(findAllHost(r.root, byTestId('message-copied-toast'))).toHaveLength(1);
    actSync(() => {
      vi.advanceTimersByTime(COPIED_TOAST_MS);
    });
    expect(findAllHost(r.root, byTestId('message-copied-toast'))).toHaveLength(0);
  });

  it("a second Copied restarts the toast's time instead of inheriting what the first had left", async () => {
    vi.useFakeTimers();
    const r = renderRN(<MessageActionsHost />);
    actSync(() => showMessageActions({ text: 'x' }));
    // The select view's Copy all, pressed twice: no reopening of the sheet between.
    const copy = async (): Promise<void> => {
      await actAsync(async () => {
        await copyMessageText('x');
      });
    };
    await copy();
    actSync(() => {
      vi.advanceTimersByTime(COPIED_TOAST_MS - 500);
    });
    await copy();
    actSync(() => {
      vi.advanceTimersByTime(COPIED_TOAST_MS - 500);
    });
    // 500ms short of the SECOND copy's full time: still showing.
    expect(findAllHost(r.root, byTestId('message-copied-toast'))).toHaveLength(1);
    actSync(() => {
      vi.advanceTimersByTime(500);
    });
    expect(findAllHost(r.root, byTestId('message-copied-toast'))).toHaveLength(0);
  });

  it('showMessageActions alone (no messageAt) shows no time toast', () => {
    const r = renderRN(<MessageActionsHost />);
    actSync(() => showMessageActions({ text: 'x' }));
    expect(findAllHost(r.root, byTestId('message-copied-toast'))).toHaveLength(0);
  });
});

describe('MessageLongPress with messageAt', () => {
  it('long-press toasts the message time immediately, alongside the still-open sheet', () => {
    const at = 1_700_000_000_000;
    const r = renderRN(
      <>
        <MessageLongPress target={{ text: 'hello', messageAt: at }} testID="row">
          <Text>hello</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row')).props.onLongPress());
    // The sheet is still open — this isn't instead of Copy/Select/Open side
    // thread, it's in addition, with no extra tap needed for the time.
    expect(findAllHost(r.root, byTestId('message-actions-sheet'))).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('message-copied-toast'))).toHaveLength(1);
    expect(findHost(r.root, byTestId('message-copied-toast')).children).toEqual([
      formatMessageTime(at),
    ]);
    expect(__lastCopied()).toBeNull();
  });

  it('a row with no messageAt long-presses straight to the sheet, no toast', () => {
    const r = renderRN(
      <>
        <MessageLongPress target={{ text: 'hello' }} testID="row">
          <Text>hello</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row')).props.onLongPress());
    expect(findAllHost(r.root, byTestId('message-actions-sheet'))).toHaveLength(1);
    expect(findAllHost(r.root, byTestId('message-copied-toast'))).toHaveLength(0);
  });

  it("the time toast from one row doesn't bleed into the next row's sheet", () => {
    const r = renderRN(
      <>
        <MessageLongPress target={{ text: 'hello', messageAt: 1_700_000_000_000 }} testID="row-a">
          <Text>hello</Text>
        </MessageLongPress>
        <MessageLongPress target={{ text: 'world' }} testID="row-b">
          <Text>world</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row-a')).props.onLongPress());
    expect(findAllHost(r.root, byTestId('message-copied-toast'))).toHaveLength(1);
    actSync(() => findHost(r.root, byLabel('Dismiss')).props.onPress());
    actSync(() => findHost(r.root, byTestId('row-b')).props.onLongPress());
    expect(findAllHost(r.root, byTestId('message-copied-toast'))).toHaveLength(0);
  });
});

// spec/15 § Side threads screen — TRIGGER: the long-press sheet's "Open side
// thread" item.
describe('MessageLongPress with sideThread (spec/15 § Side threads screen)', () => {
  it('a row with no sideThread origin has no "Open side thread" item', () => {
    const r = renderRN(
      <>
        <MessageLongPress target={{ text: 'hello' }} testID="row">
          <Text>hello</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row')).props.onLongPress());
    expect(findAllHost(r.root, byTestId('message-action-side-thread'))).toHaveLength(0);
  });

  it('tapping "Open side thread" arms a draft off that message and navigates to the threads screen', () => {
    const r = renderRN(
      <>
        <MessageLongPress
          target={{ text: 'the original message', sideThread: { chatId: 'c1', seq: 4 } }}
          testID="row"
        >
          <Text>the original message</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row')).props.onLongPress());
    actSync(() => findHost(r.root, byTestId('message-action-side-thread')).props.onPress());

    expect(useSideThreadsStore.getState().draftByChatId['c1']).toEqual({
      seq: 4,
      quotedMessage: 'the original message',
    });
    expect(useSideThreadsStore.getState().activeTabByChatId['c1']).toBe(DRAFT_TAB_ID);
    expect(routerMock.push).toHaveBeenCalledWith('/chats/c1/threads');
    // The sheet closes, same as every other action.
    expect(findAllHost(r.root, byTestId('message-actions-sheet'))).toHaveLength(0);
  });
});

describe('MessageLongPress with retry', () => {
  it('a row without retry has no Retry item', () => {
    const r = renderRN(
      <>
        <MessageLongPress target={{ text: 'hello' }} testID="row">
          <Text>hello</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row')).props.onLongPress());
    expect(findAllHost(r.root, byTestId('message-action-retry'))).toHaveLength(0);
  });

  it('tapping Retry runs it and closes the sheet', () => {
    const retry = vi.fn();
    const r = renderRN(
      <>
        <MessageLongPress target={{ text: 'hello', retry }} testID="row">
          <Text>hello</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row')).props.onLongPress());
    actSync(() => findHost(r.root, byTestId('message-action-retry')).props.onPress());
    expect(retry).toHaveBeenCalledTimes(1);
    expect(findAllHost(r.root, byTestId('message-actions-sheet'))).toHaveLength(0);
  });
});

describe('MessageLongPress with edit', () => {
  it('a row without edit has no Edit item', () => {
    const r = renderRN(
      <>
        <MessageLongPress target={{ text: 'hello' }} testID="row">
          <Text>hello</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row')).props.onLongPress());
    expect(findAllHost(r.root, byTestId('message-action-edit'))).toHaveLength(0);
  });

  it('Edit opens an editor prefilled with the text; Save passes the new text', () => {
    const edit = vi.fn();
    const r = renderRN(
      <>
        <MessageLongPress target={{ text: 'hello', edit }} testID="row">
          <Text>hello</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row')).props.onLongPress());
    actSync(() => findHost(r.root, byTestId('message-action-edit')).props.onPress());
    const input = findHost(r.root, byTestId('message-edit-input'));
    expect(input.props.value).toBe('hello');
    actSync(() => input.props.onChangeText('hello there'));
    actSync(() => findHost(r.root, byTestId('message-edit-save')).props.onPress());
    expect(edit).toHaveBeenCalledWith('hello there');
    expect(findAllHost(r.root, byTestId('message-edit-view'))).toHaveLength(0);
  });

  it('Cancel closes the editor without saving', () => {
    const edit = vi.fn();
    const r = renderRN(
      <>
        <MessageLongPress target={{ text: 'hello', edit }} testID="row">
          <Text>hello</Text>
        </MessageLongPress>
        <MessageActionsHost />
      </>,
    );
    actSync(() => findHost(r.root, byTestId('row')).props.onLongPress());
    actSync(() => findHost(r.root, byTestId('message-action-edit')).props.onPress());
    actSync(() => findHost(r.root, byTestId('message-edit-cancel')).props.onPress());
    expect(edit).not.toHaveBeenCalled();
  });
});

describe('editSource', () => {
  it('only a settled text-only user message is editable', async () => {
    const { useChatStore } = await import('@patch/client');
    const { editSource } = await import('../src/lib/turnForks');
    useChatStore.setState({
      timelines: {
        c1: [
          { seq: 1, kind: 'message', role: 'user', content: 'ask', at: 0 },
          { seq: 2, kind: 'message', role: 'assistant', content: 'answer', at: 0 },
          {
            seq: 3,
            kind: 'message',
            role: 'user',
            content: 'pic',
            attachments: [{ id: 'a' }],
            at: 0,
          },
        ] as never,
      },
    });
    expect(editSource('c1', { role: 'user', seq: 1 })).toEqual({ content: 'ask', seq: 1 });
    expect(editSource('c1', { role: 'assistant', seq: 2 })).toBeNull();
    expect(editSource('c1', { role: 'user', seq: 3 })).toBeNull();
  });
});
