import { describe, it, expect, vi } from 'vitest';
import { EditorBridge } from '../src/lib/editorBridge';
import type { PageCommand } from '../src/lib/editorPage';

function setup(line?: number) {
  const sent: PageCommand[] = [];
  const edits: Array<() => string> = [];
  const bridge = new EditorBridge({
    path: '/a/b.md',
    ...(line !== undefined && { line }),
    send: (c) => sent.push(c),
    edit: (source) => edits.push(source),
    onCursor: vi.fn(),
    onChunks: vi.fn(),
    onError: vi.fn(),
  });
  const file = (content: string | null, dirty = false, conflict: string | null = null) =>
    bridge.update({ content, dirty, conflict: conflict === null ? null : { content: conflict } });
  return { bridge, sent, edits, file };
}

describe('opening', () => {
  it('opens once the page is ready and the text is held, at the requested line', () => {
    const { bridge, sent, file } = setup(12);
    file('hello');
    expect(sent).toEqual([]);
    bridge.message({ type: 'ready' });
    expect(sent).toEqual([
      { type: 'open', path: '/a/b.md', doc: 'hello', baseline: null, readOnly: false, line: 12 },
    ]);
  });

  it('waits for the text when the page is ready first, and opens only once', () => {
    const { bridge, sent, file } = setup();
    bridge.message({ type: 'ready' });
    file(null);
    expect(sent).toEqual([]);
    file('x');
    file('x');
    expect(sent.filter((c) => c.type === 'open')).toHaveLength(1);
  });

  it('shows the change view when HEAD arrives, before or after the open', () => {
    const { bridge, sent, file } = setup();
    bridge.setHead('old');
    file('new');
    bridge.message({ type: 'ready' });
    expect(sent.at(-1)).toEqual({ type: 'baseline', text: 'old' });
    bridge.setHead(null);
    expect(sent.at(-1)).toEqual({ type: 'baseline', text: null });
  });
});

describe('typing', () => {
  it('re-arms the save on each change and again when the text arrives', () => {
    const { bridge, edits, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    bridge.message({ type: 'dirty' });
    expect(edits).toHaveLength(1);
    bridge.message({ type: 'text', id: 0, text: 'ab' });
    expect(edits).toHaveLength(2);
    expect(edits[1]!()).toBe('ab');
    expect(bridge.hasUnsent).toBe(false);
  });

  it('asks the page for text it has not sent, and says nothing when it has it all', async () => {
    const { bridge, sent, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    await bridge.flush();
    expect(sent.some((c) => c.type === 'text')).toBe(false);
    bridge.message({ type: 'dirty' });
    const flushed = bridge.flush();
    const ask = sent.find((c) => c.type === 'text') as { id: number };
    bridge.message({ type: 'text', id: ask.id, text: 'typed' });
    await flushed;
    expect(bridge.text).toBe('typed');
  });

  it('does not re-arm the save for text it asked for itself', () => {
    const { bridge, edits, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    bridge.message({ type: 'dirty' });
    void bridge.flush();
    bridge.message({ type: 'text', id: 1, text: 'ab' });
    expect(edits).toHaveLength(1);
  });
});

describe('the disk moving', () => {
  it('replaces the page text when there is no unsaved text', () => {
    const { bridge, sent, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    file('agent wrote this');
    expect(sent.at(-1)).toEqual({ type: 'set', doc: 'agent wrote this' });
  });

  it('leaves the page alone for the echo of its own save', () => {
    const { bridge, sent, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    bridge.message({ type: 'text', id: 0, text: 'ab' });
    const before = sent.length;
    file('ab');
    expect(sent).toHaveLength(before);
  });

  it('leaves the page alone while the user has unsaved text', () => {
    const { bridge, sent, file } = setup();
    file('a');
    bridge.message({ type: 'ready' });
    const before = sent.length;
    file('disk moved', true);
    expect(sent).toHaveLength(before);
  });

  it('shows the disk version as the baseline under a conflict, and HEAD again once it settles', () => {
    const { bridge, sent, file } = setup();
    bridge.setHead('head');
    file('a');
    bridge.message({ type: 'ready' });
    file('a', true, 'on disk');
    expect(sent.at(-1)).toEqual({ type: 'baseline', text: 'on disk' });
    file('on disk', true, null);
    expect(sent.at(-1)).toEqual({ type: 'baseline', text: 'head' });
  });
});

describe('page messages', () => {
  it('relays the cursor, the change count and errors', () => {
    const onCursor = vi.fn();
    const onChunks = vi.fn();
    const onError = vi.fn();
    const bridge = new EditorBridge({
      path: '/x',
      send: () => {},
      edit: () => {},
      onCursor,
      onChunks,
      onError,
    });
    bridge.message({ type: 'cursor', line: 3, col: 4 });
    bridge.message({ type: 'chunks', count: 2 });
    bridge.message({ type: 'error', message: 'boom' });
    expect(onCursor).toHaveBeenCalledWith(expect.objectContaining({ line: 3, col: 4 }));
    expect(onChunks).toHaveBeenCalledWith(2);
    expect(onError).toHaveBeenCalledWith('boom');
  });
});
