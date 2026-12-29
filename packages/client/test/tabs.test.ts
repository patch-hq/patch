import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chatRemoved,
  MAX_FILE_TABS,
  MAX_WORKSPACES,
  pathMoved,
  restoreTabs,
  useTabsStore,
  type FileRef,
  type Subject,
} from '../src/index.js';
import { memory } from './memory.js';

const chat = (chatId: string): Subject => ({ kind: 'chat', chatId });
const files: Subject = { kind: 'files' };
const file = (path: string, hostId = 'h1', more: Partial<FileRef> = {}): FileRef => ({
  kind: 'file',
  hostId,
  path,
  ...more,
});
const store = () => useTabsStore.getState();
const held = (s: Subject) =>
  store().workspaces.find((w) => w.id === (s.kind === 'chat' ? `chat:${s.chatId}` : s.kind))!;
const paths = (s: Subject) =>
  held(s)
    .tabs.slice(1)
    .map((t) => (t.ref as FileRef).path);
const idOf = (s: Subject, path: string) =>
  held(s).tabs.find((t) => (t.ref as FileRef).path === path)!.id;
const reload = () => {
  useTabsStore.getState().workspaces.length = 0;
  useTabsStore.setState({ workspaces: [] });
  restoreTabs();
};

beforeEach(() => {
  useTabsStore.setState({ workspaces: [] });
  memory.clear();
});

describe('opening', () => {
  it('opens after the active tab and shows it; a file already open is switched to, once', () => {
    store().open(chat('a'), file('/x'));
    store().open(chat('a'), file('/y'));
    store().activate(chat('a'), 'first');
    store().open(chat('a'), file('/z'));
    expect(paths(chat('a'))).toEqual(['/z', '/x', '/y']);
    store().open(chat('a'), file('/x'));
    expect(paths(chat('a'))).toEqual(['/z', '/x', '/y']);
    expect(held(chat('a')).activeId).toBe(idOf(chat('a'), '/x'));
  });

  it('a link carries a line or text to find, until it is taken', () => {
    store().open(chat('a'), file('/x'));
    store().open(chat('a'), file('/x', 'h1', { line: 12 }));
    const id = idOf(chat('a'), '/x');
    expect((held(chat('a')).tabs[1]!.ref as FileRef).line).toBe(12);
    store().clearJump(chat('a'), id);
    expect(held(chat('a')).tabs[1]!.ref).toEqual(file('/x'));
  });

  it('the same path on two hosts is two files', () => {
    store().open(chat('a'), file('/x', 'h1'));
    store().open(chat('a'), file('/x', 'h2'));
    expect(held(chat('a')).tabs).toHaveLength(3);
  });

  it('a chat and the Files tab each keep their own files', () => {
    store().open(chat('a'), file('/x'));
    store().open(files, file('/x'));
    expect(store().workspaces).toHaveLength(2);
  });
});

describe('closing', () => {
  it('gives the slot to the neighbour, and the last file takes the workspace with it', () => {
    for (const p of ['/1', '/2', '/3']) store().open(chat('a'), file(p));
    store().activate(chat('a'), idOf(chat('a'), '/2'));
    store().close(chat('a'), idOf(chat('a'), '/2'));
    expect(held(chat('a')).activeId).toBe(idOf(chat('a'), '/3'));
    store().close(chat('a'), idOf(chat('a'), '/3'));
    expect(held(chat('a')).activeId).toBe(idOf(chat('a'), '/1'));
    store().close(chat('a'), idOf(chat('a'), '/1'));
    expect(store().workspaces).toEqual([]);
  });

  it('never closes the first tab', () => {
    store().open(chat('a'), file('/x'));
    expect(() => store().close(chat('a'), 'first')).toThrow();
  });

  it('a deleted chat takes its tabs, and no other', () => {
    store().open(chat('a'), file('/x'));
    store().open(chat('b'), file('/x'));
    chatRemoved.emit('a');
    expect(store().workspaces.map((w) => w.id)).toEqual(['chat:b']);
  });
});

describe('rename and delete', () => {
  it('follow in every workspace, keep the tab and its view, and match the host', async () => {
    store().open(chat('a'), file('/d/x'));
    store().open(chat('b'), file('/d/x', 'h2'));
    const id = idOf(chat('a'), '/d/x');
    store().setView(chat('a'), id, { line: 3, col: 1, top: 40 });
    await pathMoved('h1', '/d', '/e');
    expect(paths(chat('a'))).toEqual(['/e/x']);
    expect(idOf(chat('a'), '/e/x')).toBe(id);
    expect(held(chat('a')).tabs[1]!.view).toEqual({ line: 3, col: 1, top: 40 });
    expect(paths(chat('b'))).toEqual(['/d/x']);
  });

  it('a delete closes the tab, and a file replaced by a rename closes too', async () => {
    store().open(chat('a'), file('/x'));
    store().open(chat('a'), file('/y'));
    await pathMoved('h1', '/x', '/y');
    expect(paths(chat('a'))).toEqual(['/y']);
    expect((held(chat('a')).tabs[1]!.ref as FileRef).path).toBe('/y');
    await pathMoved('h1', '/y', null);
    expect(store().workspaces).toEqual([]);
  });

  it('a rename of something not open writes nothing', async () => {
    store().open(chat('a'), file('/x'));
    memory.clear();
    await pathMoved('h1', '/other', '/else');
    expect(memory.has('patch.tabs.v1')).toBe(false);
  });
});

describe('a draft that was sent', () => {
  const draft: Subject = { kind: 'newChat', draft: 'd1' };

  it('its workspace becomes the chat’s', () => {
    store().open(draft, file('/x'));
    store().resubject(draft, chat('c'));
    expect(store().workspaces.map((w) => w.id)).toEqual(['chat:c']);
    expect(held(chat('c')).subject).toEqual(chat('c'));
    expect(paths(chat('c'))).toEqual(['/x']);
  });

  it('joins a workspace the chat already has, without repeating a file', () => {
    store().open(chat('c'), file('/x'));
    store().open(draft, file('/x'));
    store().open(draft, file('/y'));
    store().resubject(draft, chat('c'));
    expect(store().workspaces).toHaveLength(1);
    expect(paths(chat('c'))).toEqual(['/x', '/y']);
  });

  it('a draft with no files changes nothing', () => {
    store().resubject(draft, chat('c'));
    expect(store().workspaces).toEqual([]);
  });
});

describe('view', () => {
  it('is kept in memory, writes nothing, and is gone after a restart', () => {
    store().open(chat('a'), file('/x'));
    const saved = memory.get('patch.tabs.v1');
    store().setView(chat('a'), idOf(chat('a'), '/x'), { line: 1, col: 2, top: 3 });
    expect(memory.get('patch.tabs.v1')).toBe(saved);
    reload();
    expect(held(chat('a')).tabs[1]!.view).toBeUndefined();
  });

  it('is ignored for a tab that has closed', () => {
    expect(() => store().setView(chat('a'), 'gone', { line: 1, col: 1, top: 1 })).not.toThrow();
  });
});

describe('bounds and restarts', () => {
  it('keeps the most recently used subjects', () => {
    for (let i = 0; i < MAX_WORKSPACES + 5; i++) store().open(chat(`c${i}`), file('/x'));
    expect(store().workspaces).toHaveLength(MAX_WORKSPACES);
    expect(store().workspaces[0]!.id).toBe(`chat:c${MAX_WORKSPACES + 4}`);
  });

  it('one file too many closes the leftmost that is not showing', () => {
    for (let i = 0; i <= MAX_FILE_TABS; i++) store().open(chat('a'), file(`/f${i}`));
    expect(paths(chat('a'))).toHaveLength(MAX_FILE_TABS);
    expect(paths(chat('a'))).not.toContain('/f0');
    expect(paths(chat('a'))).toContain(`/f${MAX_FILE_TABS}`);
  });

  it('comes back after a restart with the active tab, and stores only the files', () => {
    store().open(chat('a'), file('/x', 'h1', { line: 4 }));
    store().open(chat('a'), file('/y'));
    store().open({ kind: 'newChat', draft: 'd' }, file('/z'));
    store().activate(chat('a'), idOf(chat('a'), '/x'));
    expect(memory.get('patch.tabs.v1')).not.toContain('line');
    reload();
    expect(store().workspaces.map((w) => w.id)).toEqual(['chat:a', 'draft:d']);
    expect(paths(chat('a'))).toEqual(['/x', '/y']);
    expect(held(chat('a')).activeId).toBe(idOf(chat('a'), '/x'));
    expect(held(chat('a')).tabs[0]!.id).toBe('first');
  });

  it('an unreadable stored value is logged and dropped', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const bad of ['{nope', '{}', '[[{"kind":"chat"},0,[]]]', '[[{"kind":"files"},5,[]]]']) {
      memory.set('patch.tabs.v1', bad);
      restoreTabs();
      expect(store().workspaces).toEqual([]);
      expect(memory.has('patch.tabs.v1')).toBe(false);
    }
    expect(log).toHaveBeenCalledTimes(4);
    log.mockRestore();
  });
});
