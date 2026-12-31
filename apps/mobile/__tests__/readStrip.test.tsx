// The previews of the files a tool box read (spec/14 § Files read).

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { act } from 'react-test-renderer';
import { useChatStore, type ChatEventEntry } from '@patch/client';
import { ToolCallItem } from '../src/components/chat/timeline/ToolCallItem';
import { ReadStrip } from '../src/components/chat/timeline/ReadStrip';
import { renderRN, textOf } from './testUtils/render';

beforeEach(() => {
  useChatStore.getState()._reset();
});

const tiles = (r: ReturnType<typeof renderRN>) =>
  r.root.findAll((n) => typeof n.type === 'string' && n.props['testID'] === 'read-tile');

describe('ReadStrip', () => {
  it('shows a read call its file, under the closed row', () => {
    const entry = {
      tool: 'Read',
      toolArgs: { file_path: '/w/poll.ts' },
      callId: 'k1',
    } as unknown as ChatEventEntry;
    const result = { toolResult: '1\tconst poll = 1;' } as unknown as ChatEventEntry;
    let r!: ReturnType<typeof renderRN>;
    act(() => {
      r = renderRN(<ToolCallItem chatId="c1" entry={entry} result={result} />);
    });
    expect(tiles(r)).toHaveLength(1);
    expect(JSON.stringify(r.toJSON())).toContain('const poll = 1;');
  });

  it('counts the files that do not fit, and asks to open the box for them', () => {
    let opened = 0;
    const files = Array.from({ length: 5 }, (_, i) => ({
      path: `/${i}`,
      name: `${i}`,
      preview: { kind: 'file' as const },
    }));
    let r!: ReturnType<typeof renderRN>;
    act(() => {
      r = renderRN(<ReadStrip hostId="h1" files={files} onMore={() => (opened += 1)} />);
    });
    expect(tiles(r)).toHaveLength(3);
    const more = r.root.findAll((n) => n.props['accessibilityLabel'] === '3 more files')[0]!;
    act(() => (more.props['onPress'] as () => void)());
    expect(opened).toBe(1);
  });

  it('opens a picture in the viewer, among the pictures of its box', () => {
    const picture = (name: string) => ({
      path: `/${name}`,
      name,
      preview: { kind: 'image' as const, image: { src: `/api/chats/c1/blob/${name}` } },
    });
    const files = [
      picture('a.png'),
      { path: '/b.ts', name: 'b.ts', preview: { kind: 'file' as const } },
      picture('c.png'),
    ];
    const r = renderRN(<ReadStrip hostId="h1" files={files} onMore={() => undefined} />);
    act(() => (tiles(r)[2]!.props['onPress'] as () => void)());
    const said = (id: string) =>
      textOf(r.root.findAll((n) => typeof n.type === 'string' && n.props['testID'] === id)[0]!);
    expect(said('preview-name')).toBe('c.png');
    expect(said('preview-position')).toBe('2 of 2');
  });
});
