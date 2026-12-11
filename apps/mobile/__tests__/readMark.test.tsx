// An open chat in the foreground is marked read on the server once per new agent message.

import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderRN, actSync } from './testUtils/render';
import { __emitAppStateChange } from './stubs/react-native';
import { useChatStore } from '../src/stores/chatStore';
import { useMarkOpenChatRead } from '../src/lib/readMark';

const marked = vi.hoisted(() => [] as string[][]);
vi.mock('../src/api/rest', () => ({
  api: {
    markChatsRead: (ids: string[]) => {
      marked.push(ids);
      return Promise.resolve({});
    },
  },
}));

function Probe(): null {
  useMarkOpenChatRead('c1');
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
  __emitAppStateChange('active');
  useChatStore.getState()._reset();
});

describe('useMarkOpenChatRead', () => {
  it('marks once per new agent message, and not once read', () => {
    setMarks(3, 1);
    renderRN(<Probe />);
    expect(marked).toEqual([['c1']]);
    setMarks(3, 3);
    setMarks(4, 3);
    expect(marked).toEqual([['c1'], ['c1']]);
  });

  it('waits for the app to come to the front', () => {
    __emitAppStateChange('background');
    setMarks(3, 1);
    renderRN(<Probe />);
    expect(marked).toEqual([]);
    actSync(() => __emitAppStateChange('active'));
    expect(marked).toEqual([['c1']]);
  });
});
