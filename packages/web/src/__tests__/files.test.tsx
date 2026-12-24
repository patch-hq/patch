import { act, renderHook } from '@testing-library/react';
import { fileKey, useChatStore, useDirStore, useNavStore } from '@patch/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTreeRows } from '../files/explorer/useTreeRows.js';
import { openChatFile, openFile } from '../files/openFile.js';
import { HOST_PATH } from '../files/PathRef.js';
import { isPreviewable } from '../files/FilePreview.js';
import { useFilesUiStore } from '../files/filesUiStore.js';
import { focusedRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { chat, single } from './layoutFixtures.js';

const layout = () => useLayoutStore.getState();

beforeEach(() => {
  layout().load(single([chat('c1')]));
  useChatStore
    .getState()
    .applyEvent({ type: 'chat.spawned', hostId: 'd1', chatId: 'c1', folder: '/proj/app' });
});

describe('opening files', () => {
  it('opens a file by host and absolute path, at a line, and notes it as recent', () => {
    openFile('d1', '/proj/app/a.ts', { line: 7 });
    expect(focusedRef(layout())).toEqual({
      kind: 'file',
      hostId: 'd1',
      path: '/proj/app/a.ts',
      line: '7',
    });
    expect(useNavStore.getState().recents['d1']?.[0]).toBe('/proj/app/a.ts');
  });

  it("a path an agent names resolves against the chat's folder, on the chat's host", () => {
    openChatFile('c1', 'src/b.ts');
    expect(focusedRef(layout())).toMatchObject({ hostId: 'd1', path: '/proj/app/src/b.ts' });
  });

  it('refuses a chat that has no host rather than guessing one', () => {
    expect(() => openChatFile('nope', 'x.ts')).toThrow(/no host/);
  });
});

describe('host paths in messages', () => {
  it.each([
    ['/a/b/c.ts', '/a/b/c.ts', undefined],
    ['/a/b/c.ts:12', '/a/b/c.ts', '12'],
    ['/home/tom/.config/x.json', '/home/tom/.config/x.json', undefined],
  ])('%s is a file reference', (text, path, line) => {
    const m = HOST_PATH.exec(text)!;
    expect(m[1]).toBe(path);
    expect(m[2]).toBe(line);
  });

  it.each(['/etc', 'src/a.ts', '/a b/c.ts', 'https://x.com/a.ts', '/a/b/'])('%s is not', (text) => {
    expect(HOST_PATH.test(text)).toBe(false);
  });

  it('images and PDFs preview; code does not', () => {
    expect(isPreviewable('/a/b.PNG')).toBe(true);
    expect(isPreviewable('/a/b.pdf')).toBe(true);
    expect(isPreviewable('/a/b.ts')).toBe(false);
  });
});

describe('the tree', () => {
  const OPEN_A = ['/r/a'];
  const NONE: string[] = [];
  beforeEach(() => useDirStore.setState({ list: vi.fn(async () => undefined) }));
  const listing = (path: string, names: [string, 'file' | 'dir'][]) => ({
    path,
    parent: null,
    entries: names.map(([name, type]) => ({ name, type })),
    loaded: true,
    loading: false,
    error: null,
  });

  it('flattens the open folders in the order the host listed them', () => {
    useDirStore.setState({
      lists: {
        [fileKey('d1', '/r')]: listing('/r', [
          ['a', 'dir'],
          ['z.txt', 'file'],
        ]),
        [fileKey('d1', '/r/a')]: listing('/r/a', [['in.ts', 'file']]),
      },
    });
    const { result } = renderHook(() => useTreeRows('d1', '/r', OPEN_A));
    expect(result.current.map((r) => [r.path, r.depth, r.open])).toEqual([
      ['/r/a', 0, true],
      ['/r/a/in.ts', 1, false],
      ['/r/z.txt', 0, false],
    ]);
  });

  it('shows a closed folder without its children', () => {
    useDirStore.setState({
      lists: {
        [fileKey('d1', '/r')]: listing('/r', [['a', 'dir']]),
        [fileKey('d1', '/r/a')]: listing('/r/a', [['in.ts', 'file']]),
      },
    });
    const { result } = renderHook(() => useTreeRows('d1', '/r', NONE));
    expect(result.current.map((r) => r.path)).toEqual(['/r/a']);
  });
});

describe('the sidebar mode', () => {
  it('showFolder switches to Files and moves the root', () => {
    act(() => useFilesUiStore.getState().showFolder('d1', '/proj'));
    expect(useFilesUiStore.getState().mode).toBe('files');
    expect(useNavStore.getState().location['d1']).toBe('/proj');
  });
});
