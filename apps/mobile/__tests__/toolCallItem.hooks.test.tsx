// A view_file call is an ordinary row until its ack lands, then a file card. The switch must not
// change the number of hooks rendered ("Rendered fewer hooks than expected").

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { act } from 'react-test-renderer';
import { useChatStore, type ChatEventEntry } from '@patch/client';
import { ToolCallItem } from '../src/components/chat/timeline/ToolCallItem';
import { renderRN, update } from './testUtils/render';

beforeEach(() => {
  useChatStore.getState()._reset();
});

describe('ToolCallItem', () => {
  it('survives its result arriving and turning the row into a file card', () => {
    const entry = {
      tool: 'mcp__patch__view_file',
      toolArgs: { path: '/tmp/a.png' },
      callId: 'k1',
    } as unknown as ChatEventEntry;
    const result = {
      toolResult: [
        { type: 'text', text: JSON.stringify({ kind: 'file', url: '/api/f/1', name: 'a.txt' }) },
      ],
    } as unknown as ChatEventEntry;
    let renderer!: ReturnType<typeof renderRN>;
    act(() => {
      renderer = renderRN(<ToolCallItem chatId="c1" entry={entry} />);
    });
    expect(() =>
      act(() => {
        update(renderer, <ToolCallItem chatId="c1" entry={entry} result={result} />);
      }),
    ).not.toThrow();
  });
});
