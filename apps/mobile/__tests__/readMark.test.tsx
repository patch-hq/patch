// An open chat in the foreground is marked read on the server once per new agent message.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderRN, actSync } from './testUtils/render';
import { __emitAppStateChange } from './stubs/react-native';
import { newRow, outbox, useChatStore } from '@patch/client';
import { useUiStore } from '../src/stores/uiStore';
import { useMarkOpenChatRead } from '../src/lib/readMark';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';

const marked: string[][] = [];

function Probe({ inFront = true }: { inFront?: boolean }): null {
  useMarkOpenChatRead('c1', inFront);
  return null;
}

const setMarks = (lastMessageSeq: number, readSeq: number): void =>
  actSync(() =>
    useChatStore.getState().applyEvent({
      type: 'chat.state',
      chatId: 'c1',
      folder: '/w',
      lastUpdated: 1,
      lastMessageSeq,
      readSeq,
    } as never),
  );

beforeEach(() => {
  marked.length = 0;
  resetOutbox();
  mockClientApi({
    readChats: (ids: string[]) => {
      marked.push(ids);
      return Promise.resolve({});
    },
  });
  __emitAppStateChange('active');
  useChatStore.getState()._reset();
  useChatStore.getState().adoptRow(newRow('c1', 'h1', '/w'));
});

describe('useMarkOpenChatRead', () => {
  it('marks once per new agent message, and not once read', async () => {
    setMarks(3, 1);
    renderRN(<Probe />);
    await vi.waitFor(() => expect(marked).toEqual([['c1']]));
    setMarks(3, 3);
    setMarks(4, 3);
    await vi.waitFor(() => expect(marked).toEqual([['c1'], ['c1']]));
  });

  it('marks nothing while the chat is behind one of its files, and catches up when it is back', async () => {
    setMarks(3, 1);
    const r = renderRN(<Probe inFront={false} />);
    await vi.waitFor(() => expect(outbox.list()).toEqual([]));
    expect(marked).toEqual([]);
    actSync(() => r.update(<Probe />));
    await vi.waitFor(() => expect(marked).toEqual([['c1']]));
  });

  it('waits for the app to come to the front', async () => {
    __emitAppStateChange('background');
    setMarks(3, 1);
    renderRN(<Probe />);
    expect(outbox.list()).toEqual([]);
    actSync(() => __emitAppStateChange('active'));
    await vi.waitFor(() => expect(marked).toEqual([['c1']]));
  });

  it('shows no error when the server cannot be reached: the mark is held, not failed', () => {
    mockClientApi({ readChats: () => new Promise(() => {}) });
    setMarks(3, 1);
    renderRN(<Probe />);
    expect(outbox.list()).toHaveLength(1);
    expect(useUiStore.getState().errors).toEqual([]);
  });
});
